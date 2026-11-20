from __future__ import annotations

from fastapi import FastAPI

from orchestrator.contracts import AnonymousOrchestrateRequest

app = FastAPI(title="PCR AI Security & Orchestration Engine", version="2.6.0")


@app.get("/healthz")
async def healthz() -> dict[str, str]:
    return {"status": "ok", "service": "pcr-orchestrator"}


@app.post("/internal/v2/plan-preview")
async def plan_preview(req: AnonymousOrchestrateRequest) -> dict[str, object]:
    main_units = [u.unit_id for u in req.units if u.unit_kind == "POST_BODY"]
    return {
        "ephemeral_task_id": req.ephemeral_task_id,
        "fast_track_unit_ids": main_units,
        "total_candidate_units": len(req.units),
    }
