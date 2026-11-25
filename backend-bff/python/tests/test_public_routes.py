import base64
import hmac
import json
from hashlib import sha256
from pathlib import Path

import pytest
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

from pcr_bff.public_routes import register_public_routes
from pcr_bff.security import GatewayError, SecurityGate
from pcr_bff.settings import RuntimeSettings

SAMPLE_ID = "sample_bifl_espresso_01"
TEST_KEY = "fixture-public-routes-key"
NOW_MS = 1_800_000_000_000


def _authorization() -> dict[str, str]:
    claims = {
        "sub": "fixture-public-routes-account",
        "home_region": "Global-Region",
        "tier": "FREE",
        "exp_sec": NOW_MS // 1000 + 60,
    }
    payload = base64.urlsafe_b64encode(json.dumps(claims).encode()).rstrip(b"=")
    signature = hmac.new(TEST_KEY.encode(), payload, sha256).hexdigest()
    return {"Authorization": f"Bearer {payload.decode()}.{signature}"}


AUTH = _authorization()


def make_client(data_dir: Path | None = None, *, dynamic: bool = True) -> TestClient:
    app = FastAPI()

    @app.exception_handler(GatewayError)
    async def gateway_error(_request: Request, exc: GatewayError) -> JSONResponse:
        return JSONResponse(
            {"error_code": exc.error_code, "message": exc.message, "trace_id": exc.trace_id},
            status_code=exc.status,
        )

    settings = RuntimeSettings(
        dynamic_region_routing=dynamic,
        edge_origin_url="https://edge.example.test",
        data_dir=data_dir,
    )
    security = SecurityGate(
        settings.deploy_region,
        settings.dynamic_region_routing,
        auth_secrets={settings.deploy_region: TEST_KEY},
        now_epoch_ms=lambda: NOW_MS,
    )
    register_public_routes(app, settings, security)
    return TestClient(app)


def test_onboarding_and_regional_bootstrap() -> None:
    client = make_client()
    assert client.get("/v2/onboarding/samples").json() == {
        "samples": [
            {
                "post_id": SAMPLE_ID,
                "title": "商用半自动咖啡机七年维护实测复盘",
                "manifest_url": "https://edge.example.test/pub-samples/espresso_v26.json",
            }
        ]
    }
    global_config = {
        "region_code": "Global-Region",
        "auth_providers": ["apple", "google", "x", "email_code"],
        "email_code_resend_cooldown_sec": 120,
        "email_code_ttl_sec": 300,
        "allow_region_switch": False,
    }
    cn_header = {"X-Region-Code": "CN-Region"}
    assert client.get("/v2/bootstrap/auth-config", headers=cn_header).json() == {
        "region_code": "CN-Region",
        "auth_providers": ["apple", "wechat", "phone_code"],
        "phone_code_resend_cooldown_sec": 120,
        "phone_code_ttl_sec": 300,
        "allow_region_switch": False,
    }
    assert client.get("/v2/bootstrap/auth-config?region=invalid", headers=cn_header).json() == (
        global_config
    )
    fixed_client = make_client(dynamic=False)
    assert fixed_client.get("/v2/bootstrap/auth-config?region=CN-Region").json() == global_config


@pytest.mark.parametrize(
    "path",
    (
        "/v2/feed/recommended",
        f"/v2/feed/posts/{SAMPLE_ID}/canonical",
        "/v2/billing/catalog",
    ),
)
def test_feed_and_billing_require_bearer(path: str) -> None:
    response = make_client().get(path)
    assert response.status_code == 401
    assert response.json()["error_code"] == "INVALID_AUTH_TOKEN"


def test_head_resolves_get_routes_without_returning_a_body(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    feed = client.get("/v2/feed/recommended", headers=AUTH)
    head = client.head("/v2/feed/recommended", headers=AUTH)
    assert head.status_code == 200
    assert head.content == b""
    assert head.headers["etag"] == feed.headers["etag"]
    assert client.head("/v2/billing/catalog").status_code == 401
    assert client.head("/v2/onboarding/samples").status_code == 200


def test_billing_catalog_preserves_environment_products(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PCR_STOREKIT_PRODUCT_PLUS", "  com.example.plus  ")
    monkeypatch.setenv("PCR_STOREKIT_PRODUCT_PRO", " ")
    assert make_client().get("/v2/billing/catalog", headers=AUTH).json() == {
        "items": [
            {
                "tier": "PLUS",
                "product_id": "com.example.plus",
                "monthly_quota_sec": 36_000,
                "pricing_status": "CONFIGURED_IN_APP_STORE_CONNECT",
            },
            {
                "tier": "PRO",
                "product_id": "com.pcr.global.pro.monthly",
                "monthly_quota_sec": 144_000,
                "pricing_status": "CONFIGURED_IN_APP_STORE_CONNECT",
            },
        ]
    }


def test_in_memory_feed_and_canonical_text() -> None:
    client = make_client()
    feed = client.get("/v2/feed/recommended?limit=1&region=CN-Region", headers=AUTH)
    assert feed.status_code == 200
    assert "etag" not in feed.headers
    assert list(feed.json()) == ["items", "next_cursor", "has_more"]
    assert len(feed.json()["items"]) == 3
    assert feed.json()["items"][0]["post_id"] == SAMPLE_ID
    response = client.get(f"/v2/feed/posts/{SAMPLE_ID}/canonical", headers=AUTH)
    canonical = response.json()
    assert canonical["client_cache_domain"] == "PUBLIC"
    assert canonical["units"][0]["clean_text"] == (
        "这台双锅炉咖啡机用了整整七年，唯一换过三次的是冲煮头硅胶密封圈，"
        "每两年除垢一次直到现在压力依然稳定在九巴。"
    )
    for unit in canonical["units"]:
        source = f"{unit['unit_id']}||{unit['author_id']}||{unit['clean_text']}"
        assert unit["text_sha256"] == sha256(source.encode()).hexdigest()


def test_persistent_feed_conditions_and_error_parity(tmp_path: Path) -> None:
    source = make_client()
    cards = source.get("/v2/feed/recommended", headers=AUTH).json()["items"]
    records = []
    for index, card in enumerate(cards):
        post_id = card["post_id"]
        canonical = source.get(f"/v2/feed/posts/{post_id}/canonical", headers=AUTH).json()
        records.append(
            {
                "post_id": post_id,
                "region": "Global-Region",
                "status": "PUBLISHED",
                "sort_order": index * 10,
                "is_sample": card["is_sample"],
                "publish_at_ms": None,
                "expire_at_ms": None,
                "updated_at_ms": 1234,
                "card": card,
                "canonical": canonical,
            }
        )
    records[2]["expire_at_ms"] = 1
    (tmp_path / "recommended_feed.json").write_text(
        json.dumps({"version": 1, "records": records}), encoding="utf-8"
    )
    client = make_client(tmp_path)
    page = client.get("/v2/feed/recommended?limit=1", headers=AUTH)
    assert page.json() == {
        "items": cards[:1],
        "next_cursor": "1",
        "has_more": True,
        "fallback_used": False,
    }
    feed_parts = [f"{rec['post_id']}:{rec['sort_order']}:1234" for rec in records[:2]]
    expected_hash = sha256("|".join(["Global-Region", "", "0", "1", *feed_parts]).encode())
    assert page.headers["etag"] == f'"feed_{expected_hash.hexdigest()[:16]}"'
    assert page.headers["cache-control"] == "private, max-age=30"
    restarted = make_client(tmp_path)
    cached = restarted.get(
        "/v2/feed/recommended?limit=1", headers={**AUTH, "If-None-Match": page.headers["etag"]}
    )
    assert cached.status_code == 304
    assert cached.content == b""
    assert cached.headers["etag"] == page.headers["etag"]
    second = restarted.get("/v2/feed/recommended?limit=1&cursor=1", headers=AUTH)
    assert second.json()["items"] == cards[1:2]
    filtered = client.get("/v2/feed/recommended?lang=EN", headers=AUTH)
    assert filtered.json()["items"] == cards[1:2]
    fallback = client.get("/v2/feed/recommended?region=CN-Region", headers=AUTH)
    assert fallback.json()["fallback_used"] is True
    assert fallback.json()["items"] == cards[:1]
    missing = client.get(
        f"/v2/feed/posts/{cards[2]['post_id']}/canonical",
        headers={**AUTH, "X-Trace-ID": "public-trace-01"},
    )
    assert missing.status_code == 404
    assert missing.json() == {
        "error_code": "FEED_POST_NOT_FOUND",
        "message": "Requested feed post was not found.",
        "trace_id": "public-trace-01",
    }
