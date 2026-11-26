"""Exercise the native Python BFF and Orchestrator on isolated real HTTP ports."""

from __future__ import annotations

import argparse
import hmac
import json
import re
import subprocess
import tempfile
import time
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit
from uuid import uuid4

import httpx

ROOT = Path(__file__).resolve().parents[1]
REGION = "Global-Region"
STREAM_PATH = "/v2/streams/orchestrate"
PASSWORD = "isolated-acceptance-fixture"
type JsonObject = dict[str, Any]


def require(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionError(message)


@contextmanager
def serve(command: list[str], env: dict[str, str], log_path: Path) -> Iterator[str]:
    with log_path.open("w", encoding="utf-8") as log_file:
        process = subprocess.Popen(
            command,
            cwd=ROOT,
            env={**env, "PYTHONDONTWRITEBYTECODE": "1", "PYTHONUNBUFFERED": "1"},
            stdin=subprocess.DEVNULL,
            stdout=log_file,
            stderr=subprocess.STDOUT,
        )
        try:
            deadline_sec = time.monotonic() + 12
            while time.monotonic() < deadline_sec:
                logs = log_path.read_text(encoding="utf-8", errors="replace")
                match = re.search(r"Uvicorn running on http://127\.0\.0\.1:(\d+)", logs)
                if match:
                    yield f"http://127.0.0.1:{match[1]}"
                    return
                if process.poll() is not None:
                    reason = (
                        " (loopback bind denied)"
                        if "operation not permitted" in logs.lower()
                        else ""
                    )
                    raise RuntimeError(f"{log_path.stem} did not start{reason}")
                time.sleep(0.05)
            raise RuntimeError(f"{log_path.stem} did not become ready")
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
            process.wait()


@dataclass(frozen=True)
class Account:
    access_token: str
    hmac_signing_key: str

    def bearer(self) -> dict[str, str]:
        return {
            "Authorization": f"Bearer {self.access_token}",
            "X-Region-Code": REGION,
            "X-Trace-ID": "trace_python_acceptance",
        }

    def signed(self, method: str, path: str, body: bytes) -> dict[str, str]:
        timestamp_sec = str(int(time.time()))
        nonce = uuid4().hex
        prefix = f"{method}\n{path}\n{REGION}\n{timestamp_sec}\n{nonce}\n".encode()
        return self.bearer() | {
            "X-Device-Attest": "synthetic-acceptance-device",
            "X-Timestamp": timestamp_sec,
            "X-Nonce": nonce,
            "X-Payload-HMAC": hmac.digest(
                self.hmac_signing_key.encode(), prefix + body, "sha256"
            ).hex(),
            "Content-Type": "application/json",
        }


def authenticate(client: httpx.Client, name: str, *, register: bool) -> Account:
    fields = {"email": f"{name}@acceptance.invalid", "password": PASSWORD}
    if register:
        fields |= {"home_region": REGION, "subscription_tier": "FREE"}
    path = "/v2/auth/register" if register else "/v2/auth/login"
    response = client.post(path, json=fields)
    require(
        response.status_code == (201 if register else 200),
        f"Authentication failed: {response.status_code}",
    )
    session = response.json()["session"]
    require(
        session["home_region"] == REGION, "Authentication returned a different region"
    )
    return Account(session["access_token"], session["hmac_signing_key"])


def verify_codes(client: httpx.Client) -> None:
    for route, contact in (
        ("email-code", {"email": "verified-fixture@acceptance.invalid"}),
        ("phone-code", {"phone": "+12025550121"}),
    ):
        fields = contact | {"home_region": REGION}
        send_path = f"/v2/auth/{route}/send"
        verify_path = f"/v2/auth/{route}/verify"
        issued = client.post(send_path, json=fields)
        require(issued.status_code == 200, f"{route} fixture could not be issued")
        require(
            client.post(send_path, json=fields).status_code == 429,
            "Resend lost cooldown",
        )
        submitted = fields | {"code": issued.json()["dev_preview_code"]}
        verified = client.post(verify_path, json=submitted)
        require(verified.status_code == 200, f"{route} fixture could not authenticate")
        session = verified.json()["session"]
        account = Account(session["access_token"], session["hmac_signing_key"])
        require(
            client.get("/v2/account/me", headers=account.bearer()).status_code == 200,
            "Code sign-in did not issue a usable session",
        )
        require(
            client.post(verify_path, json=submitted).status_code != 200,
            "Verification code could be consumed twice",
        )
    print(
        "[ok] Email and phone code sign-in, resend cooldown and single-use consumption"
    )


def seed_ops_data(client: httpx.Client) -> None:
    delivery = client.put(
        "/v2/ops/verification/providers",
        json={
            "allow_global_sms": True,
            "regions": {
                "Global-Region": {
                    "email_primary": "dev_mock",
                    "sms_primary": "dev_mock",
                }
            },
        },
    )
    require(delivery.status_code == 200, "Verification provider configuration failed")
    config_path = "/v2/ops/routing/config"
    require(
        client.get(config_path).status_code == 200,
        "Routing configuration was unavailable",
    )
    updated = client.put(config_path, json={"max_run_budget_cny": 9})
    require(updated.status_code == 200, "Routing update failed")
    require(
        client.post("/v2/ops/routing/simulate", json={}).status_code == 200,
        "Routing simulation failed",
    )
    run = client.post(
        "/v2/ops/reports/runs",
        json={
            "run_id": "run_acceptance",
            "title": "Acceptance fixture",
            "run_kind": "CONCURRENCY_LOAD",
            "gate_status": "PASS",
        },
    )
    require(run.status_code == 201, "Report write failed")


def unit(unit_id: str, kind: str, text: str, upvotes: int) -> dict[str, object]:
    return {
        "unit_id": unit_id,
        "unit_kind": kind,
        "author_id": f"fixture-author-{unit_id}",
        "is_anonymous": False,
        "parent_id": None,
        "lineage_degraded": False,
        "media_only_type": "NONE",
        "upvotes": upvotes,
        "published_offset_hours": 0,
        "clean_text": text,
        "text_sha256": sha256(text.encode()).hexdigest(),
    }


def payload(post_id: str, domain: str) -> JsonObject:
    details = (
        "The burr alignment improved when I recalibrated the grinder.",
        "Lower water temperature reduced the bitterness without losing sweetness.",
        "My early batches tasted better after I measured water hardness.",
        "The manufacturer instructions suggest cleaning the chamber every week.",
        "I compared three similar filters with the same roast and serving size.",
        "Preheating the mug retained more aroma during the tasting session.",
        "Grinding slowly made the motor easier to hear in the morning.",
        "Leaving a small gap around the lid helped the parts dry overnight.",
    )
    return {
        "post_id": post_id,
        "source_domain": "news.ycombinator.com",
        "client_cache_domain": domain,
        "language_prefs": {
            "target_lang": "en-US",
            "passthrough_langs": ["en-US"],
            "per_post_override": "AUTO",
        },
        "director_prefs": {
            "mode": "ROUNDTABLE",
            "density_tier": "STANDARD",
            "op_must_read": True,
            "pitfall_boost": True,
            "filter_low_info": False,
        },
        "video_chapter": {
            "has_video": False,
            "video_chapter_mode": "NONE",
            "detected_audio_lang": None,
        },
        "units": [
            unit(
                "main",
                "POST_BODY",
                "Notes from a week of comparing home coffee grinders.",
                100,
            ),
            *(
                unit(f"reply-{index}", "COMMENT", " ".join((text,) * 4), 20 - index)
                for index, text in enumerate(details)
            ),
        ],
    }


def signed_post(
    client: httpx.Client, account: Account, request: dict[str, object]
) -> httpx.Response:
    body = json.dumps(request).encode()
    return client.post(
        STREAM_PATH, content=body, headers=account.signed("POST", STREAM_PATH, body)
    )


def read_events(response: httpx.Response) -> Iterator[JsonObject]:
    require(response.status_code == 200, f"Stream failed: HTTP {response.status_code}")
    require(
        response.headers.get("content-type", "").startswith("text/event-stream"),
        "Missing SSE type",
    )
    require(
        response.headers.get("x-accel-buffering") == "no",
        "Missing SSE buffering header",
    )
    kind = None
    for line in response.iter_lines():
        if line.startswith("event: "):
            kind = line[7:]
        elif line.startswith("data: "):
            event = json.loads(line[6:])
            require(kind == event.get("event"), "SSE type and JSON event disagree")
            yield event
            kind = None


def ready(events: list[JsonObject]) -> list[JsonObject]:
    return [event for event in events if event["event"] == "utterance_ready"]


def relative_audio(event: JsonObject) -> str:
    url_value: object = event["audio_descriptor"]["stream_url"]
    if not isinstance(url_value, str):
        raise TypeError("Expected an audio stream URL")
    stream_url = urlsplit(url_value)
    return stream_url.path + (f"?{stream_url.query}" if stream_url.query else "")


def assert_audio(
    client: httpx.Client, account: Account, event: JsonObject, domain: str
) -> None:
    path = relative_audio(event)
    response = client.get(path, headers=account.bearer())
    require(
        response.status_code == 200,
        f"{domain} audio failed: HTTP {response.status_code}",
    )
    require(
        response.headers.get("X-Cache-Domain") == domain,
        "Audio crossed the cache domain",
    )
    digest = sha256(response.content).hexdigest()
    require(
        digest == event["audio_descriptor"]["audio_sha256"], "Audio SHA-256 mismatch"
    )
    require(
        response.headers.get("X-Audio-SHA256") == digest,
        "Audio response digest mismatch",
    )
    require(response.content[:4] == b"RIFF", "Deterministic audio lacks its WAV header")


def current_quota_ms(client: httpx.Client, account: Account) -> int:
    response = client.get("/v2/account/me", headers=account.bearer())
    require(
        response.status_code == 200,
        f"Account quota failed: HTTP {response.status_code}",
    )
    return int(response.json()["account"]["remaining_quota_ms"])


def disconnect_and_resume(
    client: httpx.Client, alice: Account, bob: Account
) -> JsonObject:
    request = payload("private-acceptance", "PRIVATE")
    initial_ms = current_quota_ms(client, alice)
    body = json.dumps(request).encode()
    with client.stream(
        "POST",
        STREAM_PATH,
        content=body,
        headers=alice.signed("POST", STREAM_PATH, body),
    ) as response:
        events = read_events(response)
        meta = next(events)
        require(meta["event"] == "session_meta", "SSE metadata did not lead the stream")
        require(
            meta["effective_cache_domain"] == "PRIVATE", "Wrong private session domain"
        )
        first = next(event for event in events if event["event"] == "utterance_ready")

    require(
        "synthesized_text" not in first,
        "Private source text was included in the SSE frame",
    )
    require(
        first.get("unit_id") == "main",
        "Main-post fast track did not provide the first audio",
    )
    require(
        first["text_sha256"] == request["units"][0]["text_sha256"],
        "Verbatim digest changed",
    )
    assert_audio(client, alice, first, "PRIVATE")
    denied_audio = client.get(relative_audio(first), headers=bob.bearer())
    require(denied_audio.status_code == 403, "Second account could fetch private audio")
    pending_ms = current_quota_ms(client, alice)

    cursor = {
        "ephemeral_task_id": meta["ephemeral_task_id"],
        "last_ack_utterance_seq": first["utterance_seq"],
    }
    resumed_request = request | {"resume_cursor": cursor}
    denied_resume = signed_post(client, bob, resumed_request)
    require(
        denied_resume.status_code == 403, "Second account could resume private session"
    )
    resumed = list(read_events(signed_post(client, alice, resumed_request)))
    sequences = [event["utterance_seq"] for event in ready(resumed)]
    require(
        len(sequences) >= 2
        and sorted(set(sequences)) == sequences
        and all(seq > first["utterance_seq"] for seq in sequences),
        "Resume replayed acknowledged audio or stopped before later units",
    )
    billed_ms = resumed[-1]["billed_standard_duration_ms"]
    final_ms = current_quota_ms(client, alice)
    require(
        initial_ms - billed_ms == final_ms < pending_ms < initial_ms,
        "Resume billing drifted",
    )
    print(
        "[ok] Signed PRIVATE HTTP/SSE, digest and isolation "
        f"with early disconnect/resume ({len(sequences)} frames)"
    )
    return first


def public_competition(
    origin: str, alice: Account, bob: Account
) -> tuple[JsonObject, list[JsonObject]]:
    request = payload("public-acceptance", "PUBLIC")

    def listen(account: Account) -> list[JsonObject]:
        with httpx.Client(base_url=origin, timeout=20, trust_env=False) as client:
            return list(read_events(signed_post(client, account, request)))

    with ThreadPoolExecutor(max_workers=2) as pool:
        first, second = list(pool.map(listen, (alice, bob)))
    require(
        first[0]["effective_cache_domain"] == "PUBLIC",
        "Public request resolved to PRIVATE",
    )
    require(
        first[0]["ephemeral_task_id"] != second[0]["ephemeral_task_id"],
        "Task IDs were reused",
    )
    require(len(ready(first)) > 1, "Public session returned only one audio slice")
    require(
        [relative_audio(item) for item in ready(first)]
        == [relative_audio(item) for item in ready(second)],
        "Public cache keys differed across concurrent accounts",
    )
    print("[ok] Concurrent accounts returned the same PUBLIC audio cache keys")
    return request, first


def verify_erasure(
    client: httpx.Client, alice: Account, bob: Account, private_alice: JsonObject
) -> None:
    response = signed_post(client, bob, payload("erasure-acceptance", "PRIVATE"))
    private_bob = ready(list(read_events(response)))[0]
    assert_audio(client, bob, private_bob, "PRIVATE")
    path = "/v2/account/erasure"
    result = client.request("DELETE", path, headers=bob.signed("DELETE", path, b""))
    require(
        result.status_code == 200, f"Account erasure failed: HTTP {result.status_code}"
    )
    erased = result.json()
    require(
        erased["user_erased"]
        and erased["wiped_sessions"] >= 1
        and erased["wiped_private_slices"] >= 1,
        "Erasure reported missing wipes",
    )
    require(
        client.get(relative_audio(private_bob), headers=bob.bearer()).status_code
        == 404,
        "Erased account still had private audio",
    )
    assert_audio(client, alice, private_alice, "PRIVATE")
    print("[ok] Erasure revoked the erased account only and removed its PRIVATE audio")


def verify_restart(
    origin: str,
    bob: Account,
    alice_private: JsonObject,
    public_request: JsonObject,
    public_events: list[JsonObject],
    quota_ms: int,
) -> None:
    with httpx.Client(base_url=origin, timeout=15, trust_env=False) as client:
        delivery = client.get("/v2/ops/verification/providers")
        require(
            delivery.status_code == 200,
            "Verification provider configuration was unavailable",
        )
        require(
            delivery.json()["credentials"]["allow_global_sms"] is True,
            "Verification provider configuration did not survive restart",
        )
        routing = client.get("/v2/ops/routing/config").json()
        require(
            routing["max_run_budget_cny"] == 9,
            "Routing configuration did not survive restart",
        )
        report_path = "/v2/ops/reports/runs"
        runs = client.get(report_path).json()["runs"]
        require(
            [item["run_id"] for item in runs] == ["run_acceptance"],
            "Report data did not survive restart",
        )
        require(
            client.delete(f"{report_path}/run_acceptance").status_code == 200,
            "Persisted report could not be deleted",
        )
        print("[ok] Workbench routing and reports recovered after restart")
        alice = authenticate(client, "alice", register=False)
        require(current_quota_ms(client, alice) == quota_ms, "Quota changed on restart")
        repeated = list(read_events(signed_post(client, alice, public_request)))
        require(
            repeated[0]["ephemeral_task_id"] == public_events[0]["ephemeral_task_id"],
            "Persistent receipt wasn't reused",
        )
        require(
            repeated[-1]["billed_standard_duration_ms"] == 0,
            "Public relisten incurred a charge",
        )
        require(current_quota_ms(client, alice) == quota_ms, "Relisten changed quota")
        assert_audio(client, alice, ready(repeated)[0], "PUBLIC")
        require(
            client.get(
                relative_audio(alice_private), headers=alice.bearer()
            ).status_code
            == 404,
            "Private audio survived restart",
        )
        require(
            client.get("/v2/account/me", headers=bob.bearer()).status_code == 401,
            "Erased account survived restart",
        )
        require(
            client.post(
                "/v2/auth/login",
                json={"email": "bob@acceptance.invalid", "password": PASSWORD},
            ).status_code
            == 401,
            "Erased account could sign in after restart",
        )
    print("[ok] Restart restored account and PUBLIC receipt with Orchestrator stopped")


def verify(bff_python: Path, orchestrator_python: Path) -> None:
    with tempfile.TemporaryDirectory(prefix="python-bff-acceptance-") as temp:
        state_dir = Path(temp)
        orchestrator_env = {
            "PYTHONPATH": str(ROOT / "backend-orchestrator/src"),
            "PCR_ORCHESTRATOR_DATA_DIR": str(state_dir / "orchestrator"),
            "PCR_LEGACY_SECRETS_PATH": "",
        }
        orchestrator_command = [
            str(orchestrator_python),
            "-m",
            "uvicorn",
            "orchestrator.app:app",
            "--host",
            "127.0.0.1",
            "--port",
            "0",
            "--no-access-log",
        ]
        bff_command = [str(bff_python), "-m", "pcr_bff"]
        bff_env = {
            "PYTHONPATH": str(ROOT / "backend-bff/python"),
            "PCR_BFF_PORT": "0",
            "PCR_BFF_DATA_DIR": str(state_dir / "bff"),
            "PCR_BFF_AUTH_SECRET_GLOBAL": f"fixture-{uuid4().hex}",
            "PCR_BFF_HMAC_SECRET_GLOBAL": f"fixture-{uuid4().hex}",
            "PCR_DEPLOY_REGION": REGION,
            "PCR_ENABLE_OPS_ROUTES": "1",
            "PCR_ALLOW_GLOBAL_SMS": "1",
            "PCR_DEV_EXPOSE_EMAIL_CODE": "1",
            "NODE_ENV": "development",
        }
        with serve(
            orchestrator_command, orchestrator_env, state_dir / "orchestrator.log"
        ) as planner:
            bff_env["PCR_ORCHESTRATOR_URL"] = planner
            with (
                serve(bff_command, bff_env, state_dir / "bff.log") as origin,
                httpx.Client(base_url=origin, timeout=20, trust_env=False) as client,
            ):
                require(
                    client.get("/v2/ops/orchestrator/healthz").status_code == 200,
                    "Native Workbench proxy did not reach Orchestrator",
                )
                seed_ops_data(client)
                verify_codes(client)
                alice = authenticate(client, "alice", register=True)
                bob = authenticate(client, "bob", register=True)
                private_first = disconnect_and_resume(client, alice, bob)
                public_request, public_events = public_competition(origin, alice, bob)
                verify_erasure(client, alice, bob, private_first)
                quota_ms = current_quota_ms(client, alice)

        with serve(bff_command, bff_env, state_dir / "bff-restarted.log") as origin:
            verify_restart(
                origin, bob, private_first, public_request, public_events, quota_ms
            )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--bff-python", type=Path, default=ROOT / "backend-bff/python/.venv/bin/python"
    )
    parser.add_argument(
        "--orchestrator-python",
        type=Path,
        default=ROOT / "backend-orchestrator/.venv/bin/python",
    )
    arguments = parser.parse_args()
    verify(arguments.bff_python.absolute(), arguments.orchestrator_python.absolute())
