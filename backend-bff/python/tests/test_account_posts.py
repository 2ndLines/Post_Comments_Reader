import base64
import hashlib
import hmac
import json
from pathlib import Path

import pytest
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

from pcr_bff.account_posts import register_account_post_routes
from pcr_bff.security import GatewayError, SecurityGate
from pcr_bff.settings import RuntimeSettings

NOW_MS = 1_800_000_000_000
REGION = "Global-Region"
KEY = "synthetic-account-post-key"
LIST_URL = "/v2/account/posts"


def _headers(account_id: str) -> dict[str, str]:
    claims = {
        "sub": account_id,
        "home_region": REGION,
        "tier": "FREE",
        "exp_sec": NOW_MS // 1000 + 60,
    }
    payload = base64.urlsafe_b64encode(json.dumps(claims).encode()).rstrip(b"=")
    signature = hmac.digest(KEY.encode(), payload, "sha256").hex()
    return {
        "Authorization": f"Bearer {payload.decode()}.{signature}",
        "X-Trace-ID": "fixture-trace",
    }


def _client(data_dir: Path | None) -> TestClient:
    app = FastAPI()

    @app.exception_handler(GatewayError)
    async def error_handler(_request: Request, error: GatewayError) -> JSONResponse:
        return JSONResponse(
            {"error_code": error.error_code, "message": error.message, "trace_id": error.trace_id},
            status_code=error.status,
        )

    gate = SecurityGate(REGION, auth_secrets={REGION: KEY}, now_epoch_ms=lambda: NOW_MS)
    register_account_post_routes(app, RuntimeSettings(data_dir=data_dir), gate)
    return TestClient(app)


def _post(post_id: str, updated_at_ms: int = NOW_MS) -> dict[str, object]:
    return {
        "post_id": post_id,
        "source_url": "https://example.test/post",
        "source_domain": "example.test",
        "title": "Synthetic title",
        "cache_domain": "PRIVATE",
        "status": "LINK_ADDED",
        "created_at_ms": updated_at_ms,
        "updated_at_ms": updated_at_ms,
        "script_lines": [],
        "audio_slices": [],
    }


def _write(data_dir: Path, workspaces: dict[str, list[dict[str, object]]]) -> Path:
    path = data_dir / "user_workspaces.json"
    path.write_text(json.dumps({"version": 2, "retention_hours": 1, "workspaces": workspaces}))
    return path


@pytest.fixture(autouse=True)
def workspace_clock(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("pcr_bff.account_posts.time_ns", lambda: NOW_MS * 1_000_000)


def test_requires_bearer_and_keeps_accounts_isolated(tmp_path: Path) -> None:
    _write(
        tmp_path, {"fixture-owner": [_post("post_private")], "fixture-other": [_post("post_other")]}
    )
    with _client(tmp_path) as client:
        assert client.get(LIST_URL).status_code == 401
        headers = _headers("fixture-other")
        listed = client.get(LIST_URL, headers=headers)
        assert [item["post_id"] for item in listed.json()["items"]] == ["post_other"]
        absent = client.get(f"{LIST_URL}/post_private/canonical", headers=headers)
        assert absent.status_code == 404
        assert absent.json() == {
            "error_code": "ACCOUNT_POST_NOT_FOUND",
            "message": "Requested account post was not found.",
            "trace_id": "fixture-trace",
        }


def test_reads_unexpired_sorted_snapshot_without_writing(tmp_path: Path) -> None:
    path = _write(
        tmp_path,
        {
            "fixture-owner": [
                _post("post_old", NOW_MS - 1),
                _post("post_new"),
                _post("post_expired", NOW_MS - 3_600_000),
            ]
        },
    )
    before = path.read_bytes()
    headers = _headers("fixture-owner")
    with _client(tmp_path) as client:
        listed = client.get(LIST_URL, headers=headers)
        assert [item["post_id"] for item in listed.json()["items"]] == ["post_new", "post_old"]
        fallback = client.get(f"{LIST_URL}/post_new/canonical", headers=headers).json()
        assert fallback["client_cache_domain"] == "PRIVATE"
        assert fallback["units"][0]["clean_text"] == "Synthetic title"
        assert (
            fallback["units"][0]["text_sha256"]
            == hashlib.sha256(b"u_body||author_op||Synthetic title").hexdigest()
        )
        assert client.get(f"{LIST_URL}/post_expired/canonical", headers=headers).status_code == 404
    assert path.read_bytes() == before


def test_projects_parsed_units_and_card_metadata(tmp_path: Path) -> None:
    post = _post("post_parsed")
    post["parsed_units"] = [
        {
            "unit_id": "u_main",
            "unit_kind": "POST_BODY",
            "author_label": "OP",
            "is_op": True,
            "parent_id": None,
            "depth": 0,
            "published_offset_hours": 1,
            "raw_text": "raw",
            "clean_text": " 示例正文 ",
            "has_image": True,
        }
    ]
    _write(tmp_path, {"fixture-owner": [post]})
    headers = _headers("fixture-owner")
    with _client(tmp_path) as client:
        card = client.get(LIST_URL, headers=headers).json()["items"][0]
        assert (card["excerpt"], card["media_kind"], card["estimated_duration_sec"]) == (
            "示例正文",
            "IMAGE",
            15,
        )
        canonical = client.get(f"{LIST_URL}/post_parsed/canonical", headers=headers).json()
        assert canonical["detected_source_lang"] == "zh-CN"
        assert canonical["units"][0]["published_offset_hours"] == 1
        assert (
            canonical["units"][0]["text_sha256"]
            == hashlib.sha256("u_main||OP||示例正文".encode()).hexdigest()
        )


def test_missing_workspace_matches_in_memory_defaults() -> None:
    headers = _headers("fixture-owner")
    with _client(None) as client:
        assert client.get(LIST_URL, headers=headers).json() == {"items": []}
        assert client.get(f"{LIST_URL}/post_unknown/canonical", headers=headers).status_code == 404


def test_script_fallback_and_rendered_duration(tmp_path: Path) -> None:
    post = _post("post_script")
    post["script_lines"] = [
        {"line_seq": 1, "voice_slot": "HOST_PRIMARY", "display_text": " First line "},
        {"line_seq": 2, "voice_slot": "GUEST_A", "display_text": " Second line "},
    ]
    post["audio_slices"] = [{"duration_ms": 750}, {"duration_ms": 750}]
    _write(tmp_path, {"fixture-owner": [post]})
    headers = _headers("fixture-owner")
    with _client(tmp_path) as client:
        card = client.get(LIST_URL, headers=headers).json()["items"][0]
        assert (card["excerpt"], card["estimated_duration_sec"]) == ("First line", 2)
        canonical = client.get(f"{LIST_URL}/post_script/canonical", headers=headers).json()
        assert [
            (line["unit_id"], line["unit_kind"], line["author_id"], line["clean_text"])
            for line in canonical["units"]
        ] == [
            ("u_line_1", "POST_BODY", "HOST_PRIMARY", "First line"),
            ("u_line_2", "COMMENT", "GUEST_A", "Second line"),
        ]
