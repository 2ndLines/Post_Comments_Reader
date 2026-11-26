from __future__ import annotations

import re
from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints

from pcr_bff.native_plan import DirectorPrefs, LanguagePrefs

Region = Literal["Global-Region", "CN-Region"]
Tier = Literal["FREE", "PLUS", "PRO"]

# Zod's production network schema accepts ordinary, non-quoted addresses.
_EMAIL = re.compile(
    r"(?!\.)(?!.*\.\.)[a-z\d_'+.\-]*[a-z\d_+-]@(?:[a-z\d][a-z\d-]*\.)+[a-z]{2,}",
    flags=re.IGNORECASE | re.ASCII,
)


def _email_address(value: str) -> str:
    if _EMAIL.fullmatch(value) is None:
        raise ValueError("Invalid email address")
    return value.lower()


EmailAddress = Annotated[
    str, StringConstraints(strip_whitespace=True, max_length=160), AfterValidator(_email_address)
]
DisplayName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)


class RegisterUserRequest(_StrictModel):
    email: EmailAddress
    username: DisplayName | None = None
    password: Annotated[str, Field(min_length=6, max_length=128)] | None = None
    home_region: Region | None = None
    subscription_tier: Tier | None = None


class LoginUserRequest(_StrictModel):
    email: EmailAddress
    password: str = Field(min_length=1, max_length=128)


class _VideoChapterPrefs(_StrictModel):
    has_video: bool
    video_chapter_mode: Literal["NONE", "SKIP_BGM", "NATIVE_TRACK", "LOCAL_ASR_TRANSLATE"]
    detected_audio_lang: Annotated[str, Field(max_length=16)] | None


class _ResumeCursorPrefs(_StrictModel):
    ephemeral_task_id: Annotated[str, Field(max_length=64)] | None
    last_ack_utterance_seq: int = Field(ge=0)


class AccountPrefsPatch(_StrictModel):
    language_prefs: LanguagePrefs | None = None
    director_prefs: DirectorPrefs | None = None
    default_cache_domain: Literal["PUBLIC", "PRIVATE"] | None = None
    video_chapter: _VideoChapterPrefs | None = None
    tau_lineage: Annotated[float, Field(gt=0, le=1)] | None = None
    c_batch_comments: Annotated[int, Field(ge=10, le=2000)] | None = None
    resume_cursor: _ResumeCursorPrefs | None = None


def default_account_prefs() -> dict[str, object]:
    return {
        "language_prefs": {
            "target_lang": "zh-CN",
            "passthrough_langs": ["zh-CN", "en-US"],
            "per_post_override": "AUTO",
        },
        "director_prefs": {
            "mode": "ROUNDTABLE",
            "density_tier": "STANDARD",
            "op_must_read": True,
            "pitfall_boost": True,
            "filter_low_info": True,
        },
        "default_cache_domain": "PUBLIC",
        "video_chapter": {
            "has_video": False,
            "video_chapter_mode": "NONE",
            "detected_audio_lang": None,
        },
        "tau_lineage": 0.85,
        "c_batch_comments": 70,
        "resume_cursor": {"ephemeral_task_id": None, "last_ack_utterance_seq": 0},
    }
