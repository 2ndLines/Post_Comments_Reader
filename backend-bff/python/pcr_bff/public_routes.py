"""Read endpoints for regional bootstrap, recommended posts, and StoreKit products."""

import json
import math
import os
import re
from collections.abc import Mapping
from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path
from time import time_ns
from typing import cast

from fastapi import FastAPI, Request, Response
from fastapi.responses import JSONResponse

from .security import GatewayError, SecurityGate, extract_sanitized_trace_id
from .settings import REGIONS, RuntimeSettings

_GLOBAL_REGION = "Global-Region"
_SAMPLE_ID = "sample_bifl_espresso_01"
_SEED_FILE = Path(__file__).with_name("recommended_feed_seed.json")
_POST_ID_PUNCTUATION = str.maketrans({"_": "!", "-": '"'})


@dataclass(frozen=True)
class _FeedRecord:
    post_id: str
    region: str
    status: str
    sort_order: int
    is_sample: bool
    published_at_ms: int | None
    expires_at_ms: int | None
    updated_at_ms: int
    card: dict[str, object]
    canonical: dict[str, object]

    def is_active(self, now_ms: int) -> bool:
        return (
            self.status == "PUBLISHED"
            and (self.published_at_ms is None or self.published_at_ms <= now_ms)
            and (self.expires_at_ms is None or now_ms < self.expires_at_ms)
        )


def _load_seed_records() -> dict[str, _FeedRecord]:
    # Exported from the TypeScript catalog, preserving canonical text and its digest.
    entries = json.loads(_SEED_FILE.read_text(encoding="utf-8"))
    records: dict[str, _FeedRecord] = {}
    for index, entry in enumerate(entries):
        card = entry["card"]
        post_id = card["post_id"]
        records[post_id] = _FeedRecord(
            post_id=post_id,
            region=_GLOBAL_REGION,
            status="PUBLISHED",
            sort_order=0 if card["is_sample"] else (index + 1) * 10,
            is_sample=card["is_sample"],
            published_at_ms=None,
            expires_at_ms=None,
            updated_at_ms=0,
            card=card,
            canonical=entry["canonical"],
        )
    return records


def _parse_record(entry: object) -> _FeedRecord | None:
    if not isinstance(entry, dict):
        return None
    post_id = entry.get("post_id")
    region = entry.get("region")
    status = entry.get("status")
    card = entry.get("card")
    canonical = entry.get("canonical")
    if not (
        isinstance(post_id, str)
        and region in REGIONS
        and status in ("DRAFT", "PUBLISHED", "ARCHIVED")
        and isinstance(card, dict)
        and isinstance(card.get("detected_source_lang"), str)
        and isinstance(canonical, dict)
    ):
        return None

    def number(key: str) -> int | None:
        value = entry.get(key)
        return value if isinstance(value, int) else None

    return _FeedRecord(
        post_id=post_id,
        region=region,
        status=status,
        sort_order=number("sort_order") or 0,
        is_sample=entry.get("is_sample") is True,
        published_at_ms=number("publish_at_ms"),
        expires_at_ms=number("expire_at_ms"),
        updated_at_ms=number("updated_at_ms") or 0,
        card=card,
        canonical=canonical,
    )


def _read_records(file_path: Path) -> dict[str, _FeedRecord]:
    try:
        file_content = json.loads(file_path.read_text(encoding="utf-8"))
    except (OSError, ValueError, RecursionError):
        return {}
    if not isinstance(file_content, dict) or not isinstance(file_content.get("records"), list):
        return {}
    records: dict[str, _FeedRecord] = {}
    for entry in file_content["records"]:
        record = _parse_record(entry)
        if record is not None:
            records[record.post_id] = record
    return records


def _feed_order(record: _FeedRecord) -> tuple[bool, int, int, str, str]:
    # Match Node's default collation for the allowed ASCII post identifiers.
    post_id = record.post_id
    return (
        not record.is_sample,
        record.sort_order,
        -record.updated_at_ms,
        post_id.lower().translate(_POST_ID_PUNCTUATION),
        post_id.swapcase(),
    )


def _decimal_prefix(value: str, default: int) -> int:
    match = re.match(r"[+-]?[0-9]+", value.lstrip())
    if match is None:
        return default
    number = float(match[0])
    return int(number) if math.isfinite(number) else default


def _first_query(request: Request, name: str) -> str | None:
    values = request.query_params.getlist(name)
    return values[0] if values else None


def _etag(value: str) -> str:
    return f'"feed_{sha256(value.encode()).hexdigest()[:16]}"'


def _feed_response(request: Request, items: dict[str, object], etag: str) -> Response:
    headers = {"ETag": etag, "Cache-Control": "private, max-age=30"}
    if request.headers.get("If-None-Match") == etag:
        return Response(status_code=304, headers=headers)
    return JSONResponse(items, headers=headers)


def _regional_auth_config(region: str) -> dict[str, object]:
    providers = ["apple", "google", "x", "email_code"]
    channel = "email"
    if region == "CN-Region":
        providers = ["apple", "wechat", "phone_code"]
        channel = "phone"
    return {
        "region_code": region,
        "auth_providers": providers,
        f"{channel}_code_resend_cooldown_sec": 120,
        f"{channel}_code_ttl_sec": 300,
        "allow_region_switch": False,
    }


def storekit_product_tiers(env: Mapping[str, str] | None = None) -> dict[str, str]:
    source = os.environ if env is None else env
    plus = source.get("PCR_STOREKIT_PRODUCT_PLUS", "").strip() or "com.pcr.global.plus.monthly"
    pro = source.get("PCR_STOREKIT_PRODUCT_PRO", "").strip() or "com.pcr.global.pro.monthly"
    return {plus: "PLUS", pro: "PRO"}


def _monthly_quota_sec() -> Mapping[str, int]:
    contract_file = Path(__file__).resolve().parents[3] / "contracts/runtime_params.default.json"
    try:
        contract = json.loads(contract_file.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {"PLUS": 36_000, "PRO": 144_000}
    commercial = contract["commercial"]
    return {
        "PLUS": commercial["q_plus_standard_sec"],
        "PRO": commercial["q_pro_standard_sec"],
    }


class _PublicFeed:
    def __init__(self, data_dir: Path | None) -> None:
        self._seed = _load_seed_records()
        self._fallback = self._seed[_SAMPLE_ID]
        self._path = data_dir / "recommended_feed.json" if data_dir is not None else None

    def _records(self) -> dict[str, _FeedRecord]:
        if self._path is None:
            return self._seed
        # The legacy and Python gateways can share atomic snapshots during migration.
        return _read_records(self._path) or self._seed

    def canonical(self, post_id: str, now_ms: int) -> dict[str, object] | None:
        record = self._records().get(post_id)
        if record is not None:
            return record.canonical if record.is_active(now_ms) else None
        return self._fallback.canonical if post_id == _SAMPLE_ID else None

    def recommended(self, request: Request, now_ms: int) -> Response:
        if self._path is None:
            return JSONResponse(
                {
                    "items": [record.card for record in self._seed.values()],
                    "next_cursor": None,
                    "has_more": False,
                }
            )
        requested_region = _first_query(request, "region")
        region = requested_region if requested_region in REGIONS else _GLOBAL_REGION
        lang = (_first_query(request, "lang") or "").strip().lower()
        limit = min(50, max(1, _decimal_prefix(_first_query(request, "limit") or "", 20)))
        offset = max(0, _decimal_prefix(_first_query(request, "cursor") or "", 0))
        records = sorted(
            (
                record
                for record in self._records().values()
                if record.region == region
                and record.is_active(now_ms)
                and cast(str, record.card["detected_source_lang"]).lower().startswith(lang)
            ),
            key=_feed_order,
        )
        if not records:
            return _feed_response(
                request,
                {
                    "items": [self._fallback.card],
                    "next_cursor": None,
                    "has_more": False,
                    "fallback_used": True,
                },
                _etag(f"fallback|{_SAMPLE_ID}"),
            )
        end = offset + limit
        has_more = end < len(records)
        fingerprint = "|".join(
            f"{record.post_id}:{record.sort_order}:{record.updated_at_ms}" for record in records
        )
        return _feed_response(
            request,
            {
                "items": [record.card for record in records[offset:end]],
                "next_cursor": str(end) if has_more else None,
                "has_more": has_more,
                "fallback_used": False,
            },
            _etag(f"{region}|{lang}|{offset}|{limit}|{fingerprint}"),
        )


def register_public_routes(
    app: FastAPI,
    settings: RuntimeSettings,
    security: SecurityGate,
    *,
    monthly_quota_sec: Mapping[str, int] | None = None,
) -> None:
    feed = _PublicFeed(settings.data_dir)
    quota_sec = _monthly_quota_sec() if monthly_quota_sec is None else monthly_quota_sec
    product_tiers = storekit_product_tiers()

    @app.get("/v2/onboarding/samples")
    @app.head("/v2/onboarding/samples", include_in_schema=False)
    def onboarding_samples() -> dict[str, object]:
        return {
            "samples": [
                {
                    "post_id": _SAMPLE_ID,
                    "title": "商用半自动咖啡机七年维护实测复盘",
                    "manifest_url": f"{settings.edge_origin_url}/pub-samples/espresso_v26.json",
                }
            ]
        }

    @app.get("/v2/bootstrap/auth-config")
    @app.head("/v2/bootstrap/auth-config", include_in_schema=False)
    def auth_config(request: Request) -> dict[str, object]:
        region = settings.deploy_region
        if settings.dynamic_region_routing:
            requested_region = _first_query(request, "region")
            if requested_region is None:
                requested_region = request.headers.get("X-Region-Code")
            if requested_region in REGIONS:
                region = requested_region
        return _regional_auth_config(region)

    @app.get("/v2/feed/recommended")
    @app.head("/v2/feed/recommended", include_in_schema=False)
    def recommended_feed(request: Request) -> Response:
        security.authorize_bearer(request.headers)
        return feed.recommended(request, time_ns() // 1_000_000)

    @app.get("/v2/feed/posts/{post_id}/canonical")
    @app.head("/v2/feed/posts/{post_id}/canonical", include_in_schema=False)
    def canonical_feed_post(request: Request, post_id: str) -> Response:
        security.authorize_bearer(request.headers)
        canonical = feed.canonical(post_id, time_ns() // 1_000_000)
        if canonical is None:
            raise GatewayError(
                404,
                "FEED_POST_NOT_FOUND",
                "Requested feed post was not found.",
                extract_sanitized_trace_id(request.headers.get("X-Trace-ID")),
            )
        return JSONResponse(canonical)

    @app.get("/v2/billing/catalog")
    @app.head("/v2/billing/catalog", include_in_schema=False)
    def billing_catalog(request: Request) -> dict[str, object]:
        security.authorize_bearer(request.headers)
        products = sorted(product_tiers.items(), key=lambda item: item[1])
        return {
            "items": [
                {
                    "tier": tier,
                    "product_id": product_id,
                    "monthly_quota_sec": quota_sec[tier],
                    "pricing_status": "CONFIGURED_IN_APP_STORE_CONNECT",
                }
                for product_id, tier in products
            ]
        }
