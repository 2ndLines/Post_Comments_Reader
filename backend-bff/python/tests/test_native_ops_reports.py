import json
import re
from collections.abc import Sequence
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from stat import S_IMODE

import httpx
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

from pcr_bff.native_ops_reports import register_ops_reports
from pcr_bff.security import GatewayError

_RUNS = "/v2/ops/reports/runs"


def _app(data_dir: Path) -> TestClient:
    app = FastAPI()

    @app.exception_handler(GatewayError)
    async def gateway_error(_request: Request, exc: GatewayError) -> JSONResponse:
        return JSONResponse(
            {"error_code": exc.error_code, "message": exc.message, "trace_id": exc.trace_id},
            status_code=exc.status,
        )

    register_ops_reports(app, data_dir)
    return TestClient(app)


def _report(**updates: object) -> dict[str, object]:
    return {
        "run_kind": "CONCURRENCY_LOAD",
        "title": "  Fixture run  ",
        "gate_status": "PASS",
    } | updates


def _ids(runs: Sequence[dict[str, object]]) -> list[str]:
    result: list[str] = []
    for run in runs:
        run_id = run["run_id"]
        assert isinstance(run_id, str)
        result.append(run_id)
    return result


def test_report_defaults_filter_and_restart(tmp_path: Path) -> None:
    with _app(tmp_path) as client:
        response = client.post(
            _RUNS,
            json=_report(
                created_at_ms=123,
                metrics={"llm_cost_cny": 0.0032, "tts_cost_cny": 0.014, "p95_latency_ms": 2.675},
                vendor_summary={"llm_vendor_id": None},
                raw_text="fixture private prose",
            ),
        )
        assert response.status_code == 201
        report = response.json()["run"]
        assert re.fullmatch(r"run_123_[0-9a-f]{6}", report["run_id"])
        assert report["title"] == "Fixture run"
        assert report["actor_account_id"] == "usr_test_bench"
        assert report["vendor_summary"] == {
            "llm_vendor_id": "",
            "tts_vendor_id": "",
            "prompt_version_id": "",
        }
        assert report["metrics"]["success_rate_pct"] == 100
        assert report["metrics"]["p95_latency_ms"] == 2.67
        assert report["metrics"]["total_net_cost_cny"] == 0.0172
        assert report["metrics"]["estimated_single_post_cost_cny"] == 0.0172

        newer = client.post(
            _RUNS,
            json=_report(
                run_id="run_newer",
                created_at_ms=456,
                actor_account_id="fixture-account-b",
            ),
        )
        assert newer.status_code == 201
        other = client.post(
            _RUNS,
            json=_report(
                run_id="run_other",
                created_at_ms=789,
                run_kind="QUALITY_PIPELINE",
            ),
        )
        assert other.status_code == 201

    path = tmp_path / "test-reports" / "runs.json"
    assert S_IMODE(path.stat().st_mode) == 0o600
    assert "fixture private prose" not in path.read_text()
    assert json.loads(path.read_text())["version"] == 1
    with _app(tmp_path) as restarted:
        runs = restarted.get(_RUNS).json()["runs"]
        assert _ids(runs) == ["run_other", "run_newer", report["run_id"]]
        filtered = restarted.get(_RUNS, params={"kind": "CONCURRENCY_LOAD", "limit": 1})
        assert _ids(filtered.json()["runs"]) == ["run_newer"]
        by_actor = restarted.get(_RUNS, params={"actor_account_id": "fixture-account-b"})
        assert _ids(by_actor.json()["runs"]) == ["run_newer"]
        invalid = restarted.get(_RUNS, params={"kind": "not-a-kind"})
        assert invalid.status_code == 400
        assert invalid.json()["error_code"] == "INVALID_REPORT_KIND_FILTER"


def test_report_rejects_secret_markers_before_discarding_extra_fields(tmp_path: Path) -> None:
    with _app(tmp_path) as client:
        secret = "fixture-sensitive-value"
        payload = _report(raw_text={"nested": [{"access_token": secret}]})
        response = client.post(_RUNS, json=payload)
        assert response.status_code == 400
        assert response.json()["error_code"] == "INVALID_REPORT_RUN_PAYLOAD"
        assert secret not in response.text
        response = client.post(_RUNS, json=_report(summary_note="fixture sk-demo1234"))
        assert response.status_code == 400
        assert "demo1234" not in response.text
        assert client.get(_RUNS).json() == {"runs": []}


def test_report_upsert_and_delete_are_actor_scoped_where_requested(tmp_path: Path) -> None:
    with _app(tmp_path) as client:
        for title in ("Initial", "Updated"):
            response = client.post(_RUNS, json=_report(run_id="run_a", title=title))
            assert response.status_code == 201
        for run_id in ("run_b", "run_c"):
            response = client.post(_RUNS, json=_report(run_id=run_id, actor_account_id="actor-b"))
            assert response.status_code == 201

        runs = client.get(_RUNS).json()["runs"]
        assert sorted(_ids(runs)) == ["run_a", "run_b", "run_c"]
        assert next(run["title"] for run in runs if run["run_id"] == "run_a") == "Updated"
        assert client.delete(f"{_RUNS}/run_b").json() == {"deleted": True, "run_id": "run_b"}
        missing = client.delete(f"{_RUNS}/run_b")
        assert missing.status_code == 404
        assert missing.json()["error_code"] == "REPORT_RUN_NOT_FOUND"
        cleared = client.delete(_RUNS, params={"actor_account_id": " actor-b "})
        assert cleared.json() == {"cleared": True, "cleared_count": 1}
        assert _ids(client.get(_RUNS).json()["runs"]) == ["run_a"]
        assert client.delete(_RUNS).json() == {"cleared": True, "cleared_count": 1}


def test_report_concurrent_writes_keep_each_run(tmp_path: Path) -> None:
    with _app(tmp_path) as client:

        def create(index: int) -> int:
            response: httpx.Response = client.post(_RUNS, json=_report(run_id=f"run_{index}"))
            return response.status_code

        with ThreadPoolExecutor(max_workers=4) as executor:
            assert list(executor.map(create, range(8))) == [201] * 8
        run_ids = _ids(client.get(_RUNS).json()["runs"])
        assert set(run_ids) == {f"run_{index}" for index in range(8)}


def test_report_reads_legacy_snapshot_with_cap_and_checks_stored_fields(tmp_path: Path) -> None:
    path = tmp_path / "test-reports" / "runs.json"
    path.parent.mkdir()
    legacy = _report(
        actor_account_id="legacy-account",
        region_code="Global-Region",
        subscription_tier="PRO",
        post_id="legacy-post",
        vendor_summary={"llm_vendor_id": "", "tts_vendor_id": "", "prompt_version_id": ""},
        summary_note="",
        gate_checks=[],
        metrics={
            "total_requests": 1,
            "success_rate_pct": 100,
            "p50_latency_ms": 0,
            "p95_latency_ms": 0,
            "p99_latency_ms": 0,
            "rps": 0,
            "cache_hit_rate_pct": 0,
            "singleflight_saved_requests": 0,
            "sanity_pass_rate_pct": 100,
            "quality_score": 0,
            "acoustic_score": 0,
            "llm_cost_cny": 0,
            "tts_cost_cny": 0,
            "total_net_cost_cny": 0,
            "cache_saved_cost_cny": 0,
            "usd_to_cny_rate": 7.2,
            "estimated_single_post_cost_cny": 0,
        },
    )
    records = [legacy | {"run_id": f"legacy_{i}", "created_at_ms": i} for i in range(1, 202)]
    records.append(records[-1] | {"run_id": "legacy_invalid", "summary_note": "sk-fixture987"})
    path.write_text(json.dumps({"version": 1, "runs": records}))

    with _app(tmp_path) as client:
        response = client.get(_RUNS, params={"kind": "ALL", "limit": 999})
        assert response.status_code == 200
        assert _ids(response.json()["runs"]) == [f"legacy_{i}" for i in range(201, 1, -1)]
        accepted = client.post(_RUNS, json=_report(run_id="run_latest", created_at_ms=222))
        assert accepted.status_code == 201
    rewritten = path.read_text()
    assert "fixture987" not in rewritten
    read_ids = _ids(json.loads(rewritten)["runs"])
    assert len(read_ids) == 200 and read_ids[0] == "run_latest"
