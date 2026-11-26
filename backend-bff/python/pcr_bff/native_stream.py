from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncGenerator, AsyncIterator, Awaitable, Callable
from dataclasses import dataclass, field
from hashlib import sha256
from pathlib import Path
from secrets import token_hex

from pcr_bff.native_audio import NativeAudioCache, PrivateAudioGone, now_epoch_ms
from pcr_bff.native_audio_archive import PublicAudioArchiver
from pcr_bff.native_macos_tts import MacOsSayTtsProvider
from pcr_bff.native_plan import (
    Draft,
    HttpOrchestrator,
    OrchestrateRequest,
    OrchestratorError,
    PlanCompleted,
    PostAborted,
    SessionMeta,
)
from pcr_bff.native_stream_events import (
    PlannedUtterance,
    StreamEvent,
    billing_receipt_key,
    handover_event,
    opening_events,
    utterance_ready_event,
)
from pcr_bff.native_tts import AudioChunk, TtsProvider, TtsUnavailableError, sanitize_tts_input_text
from pcr_bff.native_tts_cloud import public_cache_voice_identity
from pcr_bff.native_voice import assign_comment_voices, assign_fast_voice
from pcr_bff.quota import BillingReceiptRecord, QuotaLedger
from pcr_bff.security import GatewayError, Principal

_DEFAULT_PUBLIC = {"www.reddit.com", "news.ycombinator.com", "public.samples.internal"}
_CONFIG = Path(__file__).resolve().parents[3] / "contracts" / "runtime_params.default.json"
_FAST_CHAPTERS = {"ch_00", "ch_01"}
type ProviderResolver = Callable[[Principal, str], Awaitable[TtsProvider]]


@dataclass(frozen=True, slots=True)
class StreamParams:
    ttl_ms: int
    voice_pool: int
    max_pause_ms: int
    pause_turn_ms: int
    target_loudness_lufs: float
    max_true_peak_dbtp: float

    @classmethod
    def defaults(cls) -> StreamParams:
        params = json.loads(_CONFIG.read_bytes())["synthesis"]
        return cls(
            params["t_priv_ttl_min"] * 60_000,
            params["k_voice"],
            params["t_sil_max_ms"],
            params["pause_turn_ms"],
            params["target_loudness_lufs"],
            params["max_true_peak_dbtp"],
        )


class _PlanBuffer:
    def __init__(
        self, source: AsyncIterator[SessionMeta | Draft | PostAborted | PlanCompleted]
    ) -> None:
        self.meta: SessionMeta | None = None
        self.abort: PostAborted | None = None
        self.drafts: list[Draft] = []
        self.error = False
        self.done = False
        self._changed = asyncio.Event()
        self.task = asyncio.create_task(self._collect(source))

    async def _collect(
        self, source: AsyncIterator[SessionMeta | Draft | PostAborted | PlanCompleted]
    ) -> None:
        try:
            async for item in source:
                if isinstance(item, SessionMeta):
                    self.meta = item
                elif isinstance(item, Draft):
                    self.drafts.append(item)
                elif isinstance(item, PostAborted):
                    self.abort = item
                self._changed.set()
        except OrchestratorError:
            self.error = True
        finally:
            self.done = True
            self._changed.set()

    async def wait_for_draft(self, index: int) -> Draft | None:
        while not self.done and self.abort is None and index >= len(self.drafts):
            self._changed.clear()
            await self._changed.wait()
        return self.drafts[index] if index < len(self.drafts) else None


@dataclass(slots=True)
class StreamSession:
    task_id: str
    principal: Principal
    request: OrchestrateRequest
    meta: SessionMeta
    expires_at_epoch_ms: int
    domain: str
    plan: _PlanBuffer
    origin: str
    start_unit_id: str | None
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    events: list[tuple[int, StreamEvent]] = field(default_factory=list)
    planned: list[PlannedUtterance] = field(default_factory=list)
    public_keys: list[str] = field(default_factory=list)
    utterance_ids: list[str] = field(default_factory=list)
    consumed: int = 0
    planned_draft_count: int = 0
    chapter_id: str | None = None
    chapter_index: int = 0
    billed_ms: int = 0
    terminal: bool = False
    jumped: bool = False
    handover_seq: int | None = None
    handover_includes_current: bool = False
    provider: TtsProvider | None = None


@dataclass(slots=True)
class _AccountLease:
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    holders: int = 0


def _start_unit(request: OrchestrateRequest) -> str | None:
    return next((u.unit_id for u in request.units if u.unit_id == request.start_unit_id), None)


def read_public_domains(data_dir: Path | None) -> set[str]:
    if data_dir is None:
        return _DEFAULT_PUBLIC.copy()
    default = _DEFAULT_PUBLIC | {"v2ex.com"}
    try:
        policy: object = json.loads((data_dir / "routing_policy.json").read_bytes())
    except FileNotFoundError:
        return default
    except (OSError, ValueError, RecursionError):
        return set()
    values = policy.get("public_domain_whitelist") if isinstance(policy, dict) else None
    if not isinstance(values, list):
        return default
    return {
        domain.strip().lower() for domain in values if isinstance(domain, str) and domain.strip()
    }


def _quota_error(reject_code: str | None, trace_id: str) -> GatewayError:
    if reject_code == "DAILY_FUP_EXCEEDED":
        return GatewayError(429, reject_code, "Daily Fair Use Policy limit exceeded.", trace_id)
    return GatewayError(402, "QUOTA_EXHAUSTED", "Monthly synthesis quota exhausted.", trace_id)


def _synthesis_text(session: StreamSession, item: PlannedUtterance) -> str:
    draft = item.draft
    if draft.utterance_kind != "SAME_LANG_VERBATIM":
        return draft.synthesized_text
    source = next((u for u in session.request.units if u.unit_id == draft.unit_id), None)
    if source is None or source.text_sha256 != draft.text_sha256:
        raise TtsUnavailableError("Orchestrator source reference mismatch")
    if sha256(source.clean_text.encode()).hexdigest() != source.text_sha256:
        raise TtsUnavailableError("Canonical source digest mismatch")
    return draft.synthesized_text


def _public_key(session: StreamSession, item: PlannedUtterance, text: str, voice: str) -> str:
    region = session.principal.home_region
    profile = "CN-Region:watermark_v26" if region == "CN-Region" else "Global-Region:disclosure"
    canonical = "|".join(
        (text, session.meta.effective_target_lang, voice, item.draft.emotion, profile)
    )
    return "pub_aud_v24_" + sha256(canonical.encode()).hexdigest()


class NativeStreamService:
    def __init__(
        self,
        ledger: QuotaLedger,
        cache: NativeAudioCache,
        provider: ProviderResolver,
        params: StreamParams,
        *,
        clock: Callable[[], int] = now_epoch_ms,
        cache_namespace: str = "preview",
        archiver: PublicAudioArchiver | None = None,
    ) -> None:
        self.ledger = ledger
        self.cache = cache
        self.provider = provider
        self.params = params
        self.clock = clock
        self.cache_namespace = cache_namespace
        self.archiver = archiver
        self._sessions: dict[str, StreamSession] = {}
        self._private_receipts: dict[str, BillingReceiptRecord] = {}
        self._public_inflight: dict[str, asyncio.Task[AudioChunk]] = {}
        self._leases: dict[str, _AccountLease] = {}

    def access_session(
        self, task_id: str, principal: Principal, trace_id: str
    ) -> StreamSession | None:
        session = self._sessions.get(task_id)
        if session is None:
            return None
        if self.clock() >= session.expires_at_epoch_ms:
            self._remove(task_id)
            return None
        if session.principal.account_scope_hash != principal.account_scope_hash:
            raise GatewayError(
                403,
                "PRIVATE_CACHE_FORBIDDEN",
                "Cross-account access to private session is strictly prohibited.",
                trace_id,
            )
        return session

    def _remove(self, task_id: str) -> int:
        session = self._sessions.pop(task_id, None)
        if session is not None:
            session.terminal = True
            session.plan.task.cancel()
            if session.domain == "PRIVATE":
                self._forget_private_receipt(session)
        return self.cache.shred_private(task_id)

    def _forget_private_receipt(self, session: StreamSession) -> None:
        key = self._receipt_key(
            session.principal, session.request, session.meta.effective_target_lang
        )
        receipt = self._private_receipts.get(key)
        if receipt and receipt.ephemeral_task_id == session.task_id:
            del self._private_receipts[key]

    def complete(self, task_id: str, principal: Principal, trace_id: str) -> int:
        try:
            self.access_session(task_id, principal, trace_id)
        except GatewayError as exc:
            raise GatewayError(
                exc.status, exc.error_code, "Cross-account session access prohibited.", trace_id
            ) from exc
        return self._remove(task_id)

    def purge_expired(self) -> None:
        now_ms = self.clock()
        for task_id, session in tuple(self._sessions.items()):
            if now_ms >= session.expires_at_epoch_ms:
                self._remove(task_id)
        self.cache.purge_expired()

    def erase_account(self, owner_scope_hash: str) -> tuple[int, int]:
        matches = [
            task_id
            for task_id, session in self._sessions.items()
            if session.principal.account_scope_hash == owner_scope_hash
        ]
        return len(matches), sum(self._remove(task_id) for task_id in matches)

    async def close(self) -> None:
        tasks: list[asyncio.Task[object]] = [
            session.plan.task for session in self._sessions.values()
        ]
        for task_id in tuple(self._sessions):
            self._remove(task_id)
        tasks.extend(self._public_inflight.values())
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        if self.archiver is not None:
            await self.archiver.close()

    async def open_session(
        self,
        orchestrator: HttpOrchestrator,
        principal: Principal,
        request: OrchestrateRequest,
        origin: str,
        domain: str,
        trace_id: str,
    ) -> StreamSession:
        allowed = self.ledger.precheck_and_increment_daily(
            principal.user_id, principal.subscription_tier
        )
        if not allowed.allowed:
            raise _quota_error(allowed.reject_code, trace_id)
        task_id = f"tsk_{token_hex(12)}"
        plan = _PlanBuffer(orchestrator.stream(task_id, principal.home_region, request))
        try:
            await plan.wait_for_draft(0)
            meta = plan.meta
            if plan.abort is not None:
                raise GatewayError(
                    403,
                    plan.abort.reason,
                    "Main post blocked by regional compliance policy.",
                    trace_id,
                )
            if meta is None or plan.error:
                raise GatewayError(
                    502,
                    "ORCHESTRATOR_UNAVAILABLE",
                    "Orchestration service is unavailable.",
                    trace_id,
                )
        except BaseException:
            plan.task.cancel()
            await asyncio.gather(plan.task, return_exceptions=True)
            raise

        expires_ms = self.clock() + self.params.ttl_ms
        start_unit = _start_unit(request)
        session = StreamSession(
            task_id, principal, request, meta, expires_ms, domain, plan, origin, start_unit
        )
        if domain == "PRIVATE":
            self.cache.open_private_session(
                task_id, principal.account_scope_hash, principal.home_region, expires_ms
            )
        self._sessions[task_id] = session
        session.events.extend(
            (0, event)
            for event in opening_events(
                task_id,
                principal.home_region,
                domain,
                request,
                meta,
            )
        )
        return session

    @staticmethod
    def resolve_domain(request: OrchestrateRequest, domains: set[str] | None = None) -> str:
        whitelist = _DEFAULT_PUBLIC if domains is None else domains
        if (
            request.client_cache_domain == "PRIVATE"
            or request.source_domain.lower() not in whitelist
        ):
            return "PRIVATE"
        return "PUBLIC"

    def relisten(
        self, principal: Principal, request: OrchestrateRequest, domain: str
    ) -> list[StreamEvent] | None:
        languages = dict.fromkeys(
            (request.language_prefs.target_lang, *request.language_prefs.passthrough_langs)
        )
        for lang in languages:
            key = self._receipt_key(principal, request, lang)
            receipt = (
                self._private_receipts.get(key)
                if domain == "PRIVATE"
                else self.ledger.get_billing_receipt(key)
            )
            if (
                receipt is None
                or receipt.cache_domain != domain
                or not self._receipt_alive(receipt)
            ):
                continue
            quota_ms = self.ledger.get_remaining_quota_ms(
                principal.user_id, principal.subscription_tier
            )
            events = _seek_relisten(receipt.cached_events, _start_unit(request))
            return [_free_checkpoint(event, quota_ms) for event in events]
        return None

    def _receipt_key(self, principal: Principal, request: OrchestrateRequest, lang: str) -> str:
        key = billing_receipt_key(principal.user_id, request, lang)
        if self.cache_namespace != "preview":
            return sha256(f"python-{self.cache_namespace}|{key}".encode()).hexdigest()
        return key

    def _receipt_alive(self, receipt: BillingReceiptRecord) -> bool:
        if receipt.cache_domain == "PRIVATE":
            return self.cache.has_private(receipt.ephemeral_task_id, receipt.utterance_ids)
        return bool(receipt.public_cache_keys) and all(
            self.cache.get_public(key) is not None for key in receipt.public_cache_keys
        )

    async def _next_item(self, session: StreamSession) -> PlannedUtterance | None:
        if session.consumed < len(session.planned):
            return session.planned[session.consumed]
        index = session.planned_draft_count
        draft = await session.plan.wait_for_draft(index)
        if draft is None:
            return None
        if draft.chapter_id in _FAST_CHAPTERS:
            item = assign_fast_voice(
                draft, session.request.post_id, self.params.voice_pool, len(session.planned) + 1
            )
            session.planned.append(item)
            session.planned_draft_count += 1
        else:
            await asyncio.shield(session.plan.task)
            previous_slot = session.planned[-1].voice_slot if session.planned else None
            session.planned.extend(
                assign_comment_voices(
                    session.plan.drafts[index:],
                    session.request,
                    self.params.voice_pool,
                    len(session.planned) + 1,
                    previous_slot,
                    session.meta.effective_target_lang,
                    self.params.pause_turn_ms,
                )
            )
            session.planned_draft_count = len(session.plan.drafts)
        return session.planned[session.consumed]

    async def _resolve_provider(self, session: StreamSession) -> TtsProvider:
        provider = session.provider
        if provider is None:
            provider = await self.provider(session.principal, session.meta.effective_target_lang)
            session.provider = provider
        return provider

    async def _generate(
        self, session: StreamSession, item: PlannedUtterance, text: str
    ) -> AudioChunk:
        provider = await self._resolve_provider(session)
        return await provider.synthesize(
            ephemeral_task_id=session.task_id,
            text=text,
            target_lang=session.meta.effective_target_lang,
            voice_slot=item.voice_slot,
            emotion=item.draft.emotion,
        )

    async def _cache_public(
        self, session: StreamSession, item: PlannedUtterance, text: str, key: str
    ) -> AudioChunk:
        chunk = await self._generate(session, item, text)
        await asyncio.to_thread(self.cache.put_public, key, chunk)
        await asyncio.to_thread(self.cache.record_public_lookup, hit=False)
        if self.archiver is not None:
            self.archiver.enqueue(key, chunk)
        return chunk

    def _release_public(self, key: str, task: asyncio.Task[AudioChunk]) -> None:
        if self._public_inflight.get(key) is task:
            self._public_inflight.pop(key, None)
        if not task.cancelled():
            task.exception()

    async def _audio(
        self, session: StreamSession, item: PlannedUtterance
    ) -> tuple[AudioChunk, str]:
        max_chars = 300 if item.draft.utterance_kind == "HOST_TRANSITION" else 1200
        cleaned = sanitize_tts_input_text(_synthesis_text(session, item), max_chars)
        if session.domain == "PRIVATE":
            chunk = await self._generate(session, item, cleaned)
            path = self.cache.put_private(session.task_id, item.utterance_id, chunk)
            return chunk, session.origin + path

        voice = await self._cache_voice(session, item.voice_slot)
        key = _public_key(session, item, cleaned, voice)
        key, cached = await self._public_slice(session, item, cleaned, key)
        session.public_keys.append(key)
        return cached, f"{session.origin}/v2/streams/audio/public/{key}"

    async def _public_slice(
        self, session: StreamSession, item: PlannedUtterance, cleaned: str, key: str
    ) -> tuple[str, AudioChunk]:
        if self.archiver is not None:
            archive = await asyncio.to_thread(self.cache.get_archived_public, key)
            if archive is not None:
                await asyncio.to_thread(self.cache.record_public_lookup, hit=True)
                return archive
        cached = await asyncio.to_thread(self.cache.get_public, key)
        if cached is not None:
            if self.archiver is not None:
                self.archiver.enqueue(key, cached)
            await asyncio.to_thread(self.cache.record_public_lookup, hit=True)
            return key, cached
        task = self._public_inflight.get(key)
        if task is not None:
            cached = await asyncio.shield(task)
            await asyncio.to_thread(self.cache.record_public_lookup, hit=True)
            return key, cached
        task = asyncio.create_task(self._cache_public(session, item, cleaned, key))
        self._public_inflight[key] = task
        task.add_done_callback(lambda done: self._release_public(key, done))
        cached = await asyncio.shield(task)
        return key, cached

    async def _cache_voice(self, session: StreamSession, voice_slot: str) -> str:
        if self.cache_namespace == "preview":
            return voice_slot
        target_lang = session.meta.effective_target_lang
        provider = await self._resolve_provider(session)
        if isinstance(provider, MacOsSayTtsProvider):
            voice = await provider.resolve_voice_name(target_lang, voice_slot)
            return f"macos-native-say:{voice}"
        identity = public_cache_voice_identity(provider, voice_slot, target_lang)
        if identity is None:
            raise TtsUnavailableError("Public cache provider identity is unavailable")
        return identity

    def _record_audio(
        self, session: StreamSession, item: PlannedUtterance, chunk: AudioChunk, url: str
    ) -> int:
        # Persist accounting before yielding. Disconnects can replay audio without billing twice.
        remaining_ms = self.ledger.deduct_synthesized_duration_ms(
            session.principal.user_id, chunk.duration_ms
        )
        session.billed_ms += chunk.duration_ms
        session.utterance_ids.append(item.utterance_id)
        if session.chapter_id != item.draft.chapter_id:
            session.chapter_id = item.draft.chapter_id
            session.events.append(
                (
                    item.seq,
                    {
                        "event": "chapter_open",
                        "chapter_id": session.chapter_id,
                        "chapter_index": session.chapter_index,
                        "title": item.draft.chapter_title[:120],
                        "earcon_cue": "TOPIC_SWITCH" if session.chapter_index else "MAIN_POST_OPEN",
                    },
                )
            )
            session.chapter_index += 1
        session.events.append(
            (item.seq, utterance_ready_event(item, url, chunk, self.params.max_pause_ms))
        )
        session.events.append(
            (
                item.seq,
                {
                    "event": "metering_checkpoint",
                    "billed_standard_duration_ms": session.billed_ms,
                    "remaining_quota_ms": remaining_ms,
                },
            )
        )
        return remaining_ms

    async def _handover(self, session: StreamSession, seq: int) -> None:
        await asyncio.shield(session.plan.task)
        previous = {
            item.draft.unit_id for item in session.planned[: session.consumed] if not item.bridge
        }
        current = session.planned[session.consumed - 1].draft if session.consumed else None
        if session.handover_includes_current and current is not None:
            previous.discard(current.unit_id)
        drafts = [draft for draft in session.plan.drafts if draft.unit_id not in previous]
        session.events.append((seq, handover_event(seq, drafts)))
        session.terminal = True

    @staticmethod
    def _fail(session: StreamSession, seq: int) -> None:
        session.events.append(
            (
                seq,
                {
                    "event": "chapter_open",
                    "chapter_id": f"ch_fallback_{session.chapter_index}",
                    "chapter_index": session.chapter_index,
                    "title": "SERVER_TTS_UNAVAILABLE_FALLBACK",
                    "earcon_cue": "OFFLINE_FALLBACK",
                },
            )
        )
        session.terminal = True

    def _finish(self, session: StreamSession) -> None:
        session.terminal = True
        if session.jumped or not session.utterance_ids or session.plan.error:
            return
        principal = session.principal
        lang = session.meta.effective_target_lang
        receipt = BillingReceiptRecord(
            self._receipt_key(principal, session.request, lang),
            principal.user_id,
            session.domain,
            session.task_id,
            tuple(session.public_keys),
            tuple(session.utterance_ids),
            tuple(event for _, event in session.events),
            self.clock(),
        )
        if receipt.cache_domain == "PRIVATE":
            self._private_receipts[receipt.billing_receipt_key] = receipt
        else:
            self.ledger.save_billing_receipt(receipt)

    async def _step(self, session: StreamSession) -> None:
        if session.handover_seq is None:
            item = await self._next_item(session)
            if session.terminal:
                return
            if item is None:
                if session.plan.error or session.plan.abort:
                    self._fail(session, len(session.planned) + 1)
                else:
                    self._finish(session)
                return
            if _skip_jump_item(session, item):
                session.consumed += 1
                return
            await self._chargeable_item(session, item)
        if session.handover_seq is not None and not session.terminal:
            await self._handover(session, session.handover_seq)

    async def _chargeable_item(self, session: StreamSession, item: PlannedUtterance) -> None:
        owner = session.principal.account_scope_hash
        lease = self._leases.setdefault(owner, _AccountLease())
        lease.holders += 1
        try:
            async with lease.lock:
                if not session.terminal:
                    await self._check_balance_and_render(session, item)
        finally:
            lease.holders -= 1
            if lease.holders == 0:
                del self._leases[owner]

    async def _check_balance_and_render(
        self, session: StreamSession, item: PlannedUtterance
    ) -> None:
        session.consumed += 1
        quota_ms = self.ledger.get_remaining_quota_ms(
            session.principal.user_id, session.principal.subscription_tier
        )
        if quota_ms == 0:
            session.handover_seq = max(0, item.seq - 1)
            session.handover_includes_current = True
            return
        await self._render_item(session, item)

    async def _render_item(self, session: StreamSession, item: PlannedUtterance) -> None:
        try:
            chunk, url = await self._audio(session, item)
        except asyncio.CancelledError:
            session.consumed -= 1
            raise
        except (TtsUnavailableError, OSError, PrivateAudioGone):
            if session.terminal:
                return
            self._fail(session, item.seq)
            return
        if session.terminal or self.ledger.is_account_erased(session.principal.user_id):
            session.terminal = True
            return
        if self._record_audio(session, item, chunk, url) == 0:
            session.handover_seq = item.seq

    async def events(self, session: StreamSession, ack: int | None) -> AsyncGenerator[StreamEvent]:
        async with session.lock:
            index = len(session.events)
            for seq, event in session.events[:index]:
                if _should_replay(seq, event, ack):
                    yield event
            while not session.terminal:
                await self._step(session)
                while index < len(session.events):
                    yield session.events[index][1]
                    index += 1


def _skip_jump_item(session: StreamSession, item: PlannedUtterance) -> bool:
    if session.start_unit_id is None:
        return False
    if session.start_unit_id == item.draft.unit_id:
        session.start_unit_id = None
        return False
    session.jumped = True
    return True


def _free_checkpoint(event: StreamEvent, quota_ms: int) -> StreamEvent:
    if event["event"] != "metering_checkpoint":
        return event
    return {
        "event": "metering_checkpoint",
        "billed_standard_duration_ms": 0,
        "remaining_quota_ms": quota_ms,
    }


def _should_replay(seq: int, event: StreamEvent, ack: int | None) -> bool:
    return ack is None or seq > ack or (seq == ack and event["event"] == "quota_exhausted_handover")


def _seek_relisten(events: tuple[StreamEvent, ...], start_unit: str | None) -> list[StreamEvent]:
    if start_unit is None:
        return list(events)
    initial: list[StreamEvent] = []
    chapter: StreamEvent | None = None
    for index, event in enumerate(events):
        if event["event"] in {"session_meta", "video_chapter_directive"}:
            initial.append(event)
        if event["event"] == "chapter_open":
            chapter = event
        if event["event"] == "utterance_ready" and event.get("unit_id") == start_unit:
            return [*initial, *([chapter] if chapter else []), *events[index:]]
    return initial
