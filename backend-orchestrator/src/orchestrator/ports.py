from __future__ import annotations

from typing import Protocol

from orchestrator.contracts import (
    AnonymousOrchestrateRequest,
    RegionCode,
    SameLangLlmSelectionItem,
)


class LlmClusterSelectorPort(Protocol):
    async def select_ordered_units(
        self,
        ephemeral_task_id: str,
        boundary_token: str,
        request: AnonymousOrchestrateRequest,
    ) -> list[SameLangLlmSelectionItem]: ...


class VerbatimTranslatorPort(Protocol):
    async def translate_unit_text(
        self,
        ephemeral_task_id: str,
        source_text: str,
        source_lang: str,
        target_lang: str,
    ) -> str: ...


class SemanticEquivalenceVerifierPort(Protocol):
    async def verify_no_polarity_flip_or_spam(
        self,
        source_text: str,
        translated_text: str,
    ) -> bool: ...


class RegionalModerationPort(Protocol):
    async def check_pre_tts_compliance(
        self,
        region_code: RegionCode,
        text: str,
    ) -> bool: ...
