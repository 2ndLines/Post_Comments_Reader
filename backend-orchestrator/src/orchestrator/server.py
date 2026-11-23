from __future__ import annotations

import os
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any

import uvicorn
from fastapi import FastAPI
from pydantic import BaseModel, ConfigDict, Field

from orchestrator.app import create_app
from orchestrator.contracts import _resolve_repo_root


class OrchestratorServerSettings(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    host: str = Field(default="127.0.0.1", min_length=1)
    port: int = Field(default=8788, ge=0, le=65535)
    data_dir: Path
    legacy_secrets_path: Path | None = None


def resolve_server_settings(
    env: Mapping[str, str] | None = None,
) -> OrchestratorServerSettings:
    """Resolve daemon host, port, and persistence paths from environment variables."""
    source = os.environ if env is None else env
    repo_root = _resolve_repo_root()
    host = (source.get("PCR_ORCHESTRATOR_HOST") or "127.0.0.1").strip() or "127.0.0.1"
    raw_port = (source.get("PCR_ORCHESTRATOR_PORT") or "8788").strip() or "8788"
    port = int(raw_port)

    raw_data_dir = (source.get("PCR_ORCHESTRATOR_DATA_DIR") or "").strip()
    data_dir = (
        Path(raw_data_dir)
        if raw_data_dir
        else (repo_root / "backend-orchestrator" / ".runtime-data")
    )

    if "PCR_LEGACY_SECRETS_PATH" in source:
        raw_legacy = source["PCR_LEGACY_SECRETS_PATH"].strip()
        legacy_path = Path(raw_legacy) if raw_legacy else None
    else:
        legacy_path = repo_root / ".workbench.secrets.json"

    return OrchestratorServerSettings(
        host=host,
        port=port,
        data_dir=data_dir,
        legacy_secrets_path=legacy_path,
    )


def build_server_app(settings: OrchestratorServerSettings | None = None) -> FastAPI:
    resolved = settings or resolve_server_settings()
    return create_app(
        data_dir=resolved.data_dir,
        legacy_secrets_path=resolved.legacy_secrets_path,
    )


def run_server(
    settings: OrchestratorServerSettings | None = None,
    *,
    runner: Callable[..., Any] | None = None,
) -> None:
    resolved = settings or resolve_server_settings()
    service = build_server_app(resolved)
    serve_fn = runner or uvicorn.run
    serve_fn(service, host=resolved.host, port=resolved.port, log_level="info")


if __name__ == "__main__":
    run_server()
