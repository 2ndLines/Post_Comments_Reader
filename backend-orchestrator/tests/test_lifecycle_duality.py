from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from orchestrator.app import create_app


def test_prompt_version_delete_protections_and_restart_persistence(tmp_path: Path) -> None:
    data_dir = tmp_path / "prompts-duality"
    client = TestClient(create_app(data_dir=data_dir))

    # Invalid target -> 400
    bad_target = client.delete("/internal/v2/prompts/unknown/v_director_seed_01")
    assert bad_target.status_code == 400
    assert bad_target.json()["code"] == "INVALID_PROMPT_TARGET"

    # Non-existent version -> 404
    missing = client.delete("/internal/v2/prompts/director/v_does_not_exist")
    assert missing.status_code == 404
    assert missing.json()["code"] == "PROMPT_VERSION_NOT_FOUND"

    # Active seed version cannot be deleted -> 400
    del_active_seed = client.delete("/internal/v2/prompts/director/v_director_seed_01")
    assert del_active_seed.status_code == 400
    assert "当前正在启用的提示词版本不可删除" in del_active_seed.json()["detail"]

    # Create and activate custom director version, plus one inactive version
    res_active = client.post(
        "/internal/v2/prompts",
        json={
            "target": "director",
            "action": "create",
            "version_id": "v_dir_custom_active",
            "label": "v2.0 活跃定制版",
            "system_prompt_body": "定制编导提示词 A",
            "activate": True,
        },
    )
    assert res_active.status_code == 200

    res_inactive = client.post(
        "/internal/v2/prompts",
        json={
            "target": "director",
            "action": "create",
            "version_id": "v_dir_custom_inactive",
            "label": "v2.1 待删草稿版",
            "system_prompt_body": "定制编导提示词 B",
            "activate": False,
        },
    )
    assert res_inactive.status_code == 200

    # Inactive seed version still cannot be deleted -> 400
    del_inactive_seed = client.delete("/internal/v2/prompts/director/v_director_seed_01")
    assert del_inactive_seed.status_code == 400
    assert "系统内置初始提示词版本不可删除" in del_inactive_seed.json()["detail"]

    # Active custom version cannot be deleted -> 400
    del_active_custom = client.delete("/internal/v2/prompts/director/v_dir_custom_active")
    assert del_active_custom.status_code == 400
    assert "当前正在启用的提示词版本不可删除" in del_active_custom.json()["detail"]

    # Inactive custom director version can be deleted -> 200 with updated PromptsStoreState
    del_ok = client.delete("/internal/v2/prompts/director/v_dir_custom_inactive")
    assert del_ok.status_code == 200
    dir_ids = [v["version_id"] for v in del_ok.json()["director"]["versions"]]
    assert "v_dir_custom_inactive" not in dir_ids
    assert "v_dir_custom_active" in dir_ids
    assert "v_director_seed_01" in dir_ids

    # Translator track create -> delete -> verify
    res_trans = client.post(
        "/internal/v2/prompts",
        json={
            "target": "translator",
            "action": "create",
            "version_id": "v_trans_temp",
            "label": "v2.0 临时译员版",
            "system_prompt_body": "临时译员提示词",
            "activate": False,
        },
    )
    assert res_trans.status_code == 200
    del_trans = client.delete("/internal/v2/prompts/translator/v_trans_temp")
    assert del_trans.status_code == 200
    trans_ids = [v["version_id"] for v in del_trans.json()["translator"]["versions"]]
    assert trans_ids == ["v_translator_seed_01"]

    # Restart app and verify deletions persisted on disk
    reboot_client = TestClient(create_app(data_dir=data_dir))
    reloaded = reboot_client.get("/internal/v2/prompts").json()
    assert [v["version_id"] for v in reloaded["director"]["versions"]] == [
        "v_director_seed_01",
        "v_dir_custom_active",
    ]
    assert [v["version_id"] for v in reloaded["translator"]["versions"]] == [
        "v_translator_seed_01",
    ]


def test_benchmark_case_delete_and_restart_persistence(tmp_path: Path) -> None:
    data_dir = tmp_path / "benchmarks-duality"
    client = TestClient(create_app(data_dir=data_dir))

    # Non-existent benchmark -> 404 (and must not collide with /{target}/{version_id})
    missing = client.delete("/internal/v2/prompts/benchmarks/bench_missing")
    assert missing.status_code == 404
    assert missing.json()["code"] == "BENCHMARK_CASE_NOT_FOUND"

    # Save two benchmark cases
    for cid, title in (("bench_a", "基准用例 A"), ("bench_b", "基准用例 B")):
        saved = client.post(
            "/internal/v2/prompts/benchmarks",
            json={
                "case_id": cid,
                "title": title,
                "post_id": f"post_{cid}",
                "reference_script": [
                    {
                        "line_seq": 1,
                        "utterance_id": f"utt_{cid}_1",
                        "chapter_id": "ch_1",
                        "chapter_title": "开场导读",
                        "utterance_kind": "HOST_TRANSITION",
                        "author_id": "host",
                        "voice_slot": "HOST_PRIMARY",
                        "emotion": "NEUTRAL",
                        "pause_before_ms": 200,
                        "display_text": "欢迎收听本期实测讨论。",
                        "editable_text": True,
                    }
                ],
                "human_score": 5,
                "notes": "测试基准用例",
            },
        )
        assert saved.status_code == 200

    # Delete bench_a -> 200 with remaining count 1
    deleted = client.delete("/internal/v2/prompts/benchmarks/bench_a")
    assert deleted.status_code == 200
    assert deleted.json() == {
        "deleted": True,
        "case_id": "bench_a",
        "total_benchmarks": 1,
    }

    # Deleting bench_a again -> 404
    deleted_again = client.delete("/internal/v2/prompts/benchmarks/bench_a")
    assert deleted_again.status_code == 404

    # Restart app and verify persistence
    reboot_client = TestClient(create_app(data_dir=data_dir))
    cases = reboot_client.get("/internal/v2/prompts").json()["benchmark_cases"]
    assert [c["case_id"] for c in cases] == ["bench_b"]


def test_director_session_delete_and_restart_persistence(tmp_path: Path) -> None:
    data_dir = tmp_path / "sessions-duality"
    client = TestClient(create_app(data_dir=data_dir))

    # Non-existent session -> 404
    missing = client.delete("/internal/v2/director/sessions/sess_missing")
    assert missing.status_code == 404
    assert missing.json()["code"] == "SESSION_NOT_FOUND"

    # Create two sessions
    for sid in ("sess_alpha", "sess_beta"):
        created = client.post(
            "/internal/v2/director/sessions",
            json={
                "session_id": sid,
                "post_id": f"post_{sid}",
                "source_domain": "example.com",
                "initial_units": [
                    {
                        "unit_id": f"u_{sid}",
                        "unit_kind": "POST_BODY",
                        "author_id": "op_user",
                        "raw_text": "实测记录正文内容",
                    }
                ],
            },
        )
        assert created.status_code == 200

    # Delete sess_alpha -> 200
    deleted = client.delete("/internal/v2/director/sessions/sess_alpha")
    assert deleted.status_code == 200
    assert deleted.json() == {"deleted": True, "session_id": "sess_alpha"}

    # Fetching or deleting sess_alpha again -> 404
    assert client.get("/internal/v2/director/sessions/sess_alpha").status_code == 404
    assert client.delete("/internal/v2/director/sessions/sess_alpha").status_code == 404

    # Restart app and verify sess_alpha is gone while sess_beta persists
    reboot_client = TestClient(create_app(data_dir=data_dir))
    sessions = reboot_client.get("/internal/v2/director/sessions").json()["sessions"]
    assert [s["session_id"] for s in sessions] == ["sess_beta"]
