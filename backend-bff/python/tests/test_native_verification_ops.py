import json
from pathlib import Path

from fastapi.testclient import TestClient

from pcr_bff.app import create_app
from pcr_bff.settings import RuntimeSettings


def test_verification_config_masks_keys_and_preserves_them_on_edit(tmp_path: Path) -> None:
    path = "/v2/ops/verification/providers"
    settings = RuntimeSettings(data_dir=tmp_path, enable_ops_routes=True)
    with TestClient(create_app(settings)) as client:
        response = client.put(
            path,
            json={
                "resend": {
                    "api_key": "fixture-secret-long",
                    "from_address": "fixture@example.invalid",
                },
                "regions": {"Global-Region": {"email_primary": "resend"}},
            },
        )
        assert response.status_code == 200
        assert "fixture-secret-long" not in response.text
        mask = response.json()["credentials"]["resend"]["api_key_masked"]
        updated = client.put(path, json={"resend": {"api_key": mask}, "allow_global_sms": True})
        assert updated.status_code == 200
    with TestClient(create_app(settings)) as restarted:
        recovered = restarted.get(path)
        assert recovered.json()["credentials"]["allow_global_sms"] is True
        assert recovered.json()["providers"][0]["email_primary"] == "resend"
        assert (
            restarted.put(path, json={"resend": {"api_url": "http://fixture.invalid"}}).status_code
            == 400
        )
    data = json.loads((tmp_path / "verification_delivery.json").read_bytes())
    assert data["resend"]["api_key"] == "fixture-secret-long"
    assert (tmp_path / "verification_delivery.json").stat().st_mode & 0o777 == 0o600
