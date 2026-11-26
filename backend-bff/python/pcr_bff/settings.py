from __future__ import annotations

import os
from collections.abc import Mapping
from dataclasses import dataclass
from ipaddress import ip_address
from pathlib import Path
from urllib.parse import urlsplit

REGIONS = ("CN-Region", "Global-Region")


def _loopback_origin(value: str) -> bool:
    url = urlsplit(value)
    if url.scheme != "http" or url.hostname is None or url.port is None:
        return False
    if url.username is not None or url.password is not None:
        return False
    if url.path not in ("", "/") or url.query or url.fragment:
        return False
    try:
        return ip_address(url.hostname).is_loopback
    except ValueError:
        return False


def _per_region_secrets(env: Mapping[str, str], kind: str) -> Mapping[str, str]:
    keys = {
        "CN-Region": f"PCR_BFF_{kind}_SECRET_CN",
        "Global-Region": f"PCR_BFF_{kind}_SECRET_GLOBAL",
    }
    return {region: env[key] for region, key in keys.items() if env.get(key)}


@dataclass(frozen=True, slots=True)
class RuntimeSettings:
    deploy_region: str = "Global-Region"
    dynamic_region_routing: bool = True
    edge_origin_url: str = "https://global-edge.reader.internal"
    data_dir: Path | None = None
    legacy_upstream_url: str | None = None
    orchestrator_url: str = "http://127.0.0.1:8788"
    require_cloud_tts: bool = False
    use_macos_tts: bool = False
    archive_public_audio: bool = False
    enable_ops_routes: bool = False
    production_mode: bool = False
    auth_secrets: Mapping[str, str] | None = None
    hmac_secrets: Mapping[str, str] | None = None

    def __post_init__(self) -> None:
        if self.deploy_region not in REGIONS:
            raise ValueError("Invalid BFF deployment region")
        if self.legacy_upstream_url is not None and not _loopback_origin(self.legacy_upstream_url):
            raise ValueError("BFF compatibility upstream must be a loopback HTTP origin")

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None) -> RuntimeSettings:
        source = os.environ if env is None else env
        region = source.get("PCR_DEPLOY_REGION", "Global-Region")
        edge = "cn-edge" if region == "CN-Region" else "global-edge"
        data_dir = source.get("PCR_BFF_DATA_DIR")
        production = source.get("NODE_ENV", "").strip().lower() == "production"
        tts_mode = source.get("PCR_BFF_TTS_MODE", "").strip().lower()
        return cls(
            deploy_region=region,
            dynamic_region_routing=source.get("PCR_BFF_DYNAMIC_REGION_ROUTING", "1") == "1",
            edge_origin_url=source.get(
                "PCR_BFF_EDGE_ORIGIN_URL", f"https://{edge}.reader.internal"
            ),
            data_dir=Path(data_dir) if data_dir else None,
            legacy_upstream_url=source.get("PCR_BFF_PYTHON_UPSTREAM_URL") or None,
            orchestrator_url=source.get("PCR_ORCHESTRATOR_URL", "http://127.0.0.1:8788"),
            require_cloud_tts=production or tts_mode == "cloud",
            use_macos_tts=not production and tts_mode == "macos",
            archive_public_audio=production
            or tts_mode == "cloud"
            or source.get("PCR_BFF_ARCHIVE_PUBLIC_AUDIO") == "1",
            enable_ops_routes=not production and source.get("PCR_ENABLE_OPS_ROUTES") == "1",
            production_mode=production,
            auth_secrets=_per_region_secrets(source, "AUTH"),
            hmac_secrets=_per_region_secrets(source, "HMAC"),
        )
