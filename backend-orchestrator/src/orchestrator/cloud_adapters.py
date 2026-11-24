from __future__ import annotations

import ipaddress
import json
import re
import time
from collections.abc import Sequence
from typing import Any, Literal, cast
from urllib.parse import urlparse

import httpx
from pydantic import BaseModel, ConfigDict, Field

from orchestrator.contracts import (
    AnonymousOrchestrateRequest,
    EmotionTag,
    RegionCode,
    SameLangLlmSelectionItem,
)
from orchestrator.offline_adapters import (
    DeterministicOfflineClusterSelector,
    DeterministicOfflineTranslator,
    DeterministicRegionalModerator,
    DeterministicSemanticEquivalenceVerifier,
)
from orchestrator.sanity_guard import HOST_SAFE_TEMPLATES
from orchestrator.security_boundary import build_isolated_prompt_envelope
from orchestrator.workbench_models import (
    ALL_LLM_ROLES,
    DiscoveredLlmModel,
    LlmBillingConfig,
    LlmInferenceParams,
    LlmProtocolKind,
    LlmRoleSlot,
    LlmUsageMetrics,
    StandardLlmAttempt,
    StandardLlmCompletionRequest,
    StandardLlmCompletionResponse,
    StandardLlmMessage,
    VendorRegionScope,
    llm_vendor_region_matches,
)

AuditionScriptMode = Literal["TRANSLATE_ZH", "TRANSLATE_EN", "PODCAST_HOST", "VERBATIM"]

_AUDITION_SYSTEM_PROMPTS: dict[AuditionScriptMode, str] = {
    "TRANSLATE_ZH": (
        "Translate the user text into natural, spoken Simplified Chinese "
        "suitable for a podcast host. Preserve exact meaning, numbers, and polarity. "
        "Output only the translated Chinese text."
    ),
    "TRANSLATE_EN": (
        "Translate the user text into natural, spoken English suitable for a podcast host. "
        "Preserve exact meaning, numbers, and polarity. Output only the translated English text."
    ),
    "PODCAST_HOST": (
        "Write a concise 1 to 2 sentence spoken broadcast lead-in summarizing the topic below "
        "for audio listeners. Do not mention counts or speaker positions. "
        "Output plain spoken text only, no Markdown."
    ),
    "VERBATIM": "",
}

_CODE_FENCE_RE = re.compile(r"```(?:json)?\s*([\s\S]*?)```", re.IGNORECASE)
_SECRET_SCRUB_RE = re.compile(r"(?:sk-|AIza)[A-Za-z0-9_-]{6,}")

_HTTP_PROBE_ERROR_MAP: dict[int, tuple[str, str]] = {
    401: ("HTTP_401_UNAUTHORIZED", "HTTP 401：API Key 鉴权失败或已失效，请检查密钥"),
    402: ("HTTP_402_INSUFFICIENT_BALANCE", "HTTP 402：云厂商账户余额不足，请充值后重试"),
    404: (
        "HTTP_404_MODEL_NOT_FOUND",
        "HTTP 404：模型不存在或已停用（如 Gemini 新账号请改用 gemini-3.5-flash-lite）",
    ),
    429: (
        "HTTP_429_RATE_LIMITED",
        "HTTP 429：触发免费层配额或频率上限（如每日免费次数已用尽），请切换模型或稍后重试",
    ),
}


def _extract_error_message_from_json(parsed: dict[str, Any]) -> str:
    err_obj = parsed.get("error")
    if isinstance(err_obj, dict):
        parts = [
            str(err_obj.get("status") or "").strip(),
            str(err_obj.get("code") or "").strip(),
            str(err_obj.get("message") or "").strip(),
        ]
        return " ".join(p for p in parts if p)
    if isinstance(err_obj, str):
        return err_obj.strip()
    if isinstance(parsed.get("message"), str):
        return str(parsed["message"]).strip()
    return ""


def _extract_sanitized_upstream_error_text(resp: httpx.Response) -> str:
    raw_msg = ""
    try:
        parsed = resp.json()
        if isinstance(parsed, dict):
            raw_msg = _extract_error_message_from_json(parsed)
    except Exception:
        raw_msg = resp.text[:160].strip()

    scrubbed = _SECRET_SCRUB_RE.sub("[REDACTED]", raw_msg)
    return " ".join(scrubbed.split())[:140]


def _format_http_400_error(snippet: str) -> tuple[str, str]:
    lower = snippet.lower()
    if "api_key_invalid" in lower or "api key not valid" in lower:
        return ("HTTP_400_API_KEY_INVALID", "HTTP 400：API Key 无效，请核对密钥是否填写完整")
    if "location is not supported" in lower or "failed_precondition" in lower:
        return (
            "HTTP_400_REGION_UNSUPPORTED",
            "HTTP 400：当前网络出口地区不支持直连该服务，请开启支持地区代理",
        )
    return (
        "HTTP_400_BAD_REQUEST",
        f"HTTP 400：请求参数或模型配置被拒绝（{snippet or '参数错误'}）",
    )


def _format_http_probe_error(resp: httpx.Response) -> tuple[str, str]:
    code = resp.status_code
    snippet = _extract_sanitized_upstream_error_text(resp)
    if code == 400:
        return _format_http_400_error(snippet)
    if code == 403:
        if "location" in snippet.lower():
            return ("HTTP_403_REGION_BLOCKED", "HTTP 403：当前网络出口地区受限，请检查代理节点")
        return ("HTTP_403_FORBIDDEN", f"HTTP 403：权限不足或服务未开通（{snippet or '拒绝访问'}）")
    if code in _HTTP_PROBE_ERROR_MAP:
        return _HTTP_PROBE_ERROR_MAP[code]
    if code >= 500:
        return (
            f"HTTP_{code}_UPSTREAM_BUSY",
            f"HTTP {code}：云厂商算力高峰拥塞暂不可用，请稍后重试或切换轻量模型",
        )
    return (f"HTTP_{code}", f"HTTP {code}：云端返回异常（{snippet or '未知原因'}）")


def format_probe_exception(exc: Exception) -> tuple[str, str]:
    """Classify connectivity probe errors into plain, credential-scrubbed Chinese diagnostics."""
    if isinstance(exc, httpx.ConnectTimeout):
        return (
            "ConnectTimeout",
            "网络连接超时：无法建立到云厂商端点的连接，请检查网络或代理设置",
        )
    if isinstance(exc, httpx.TimeoutException):
        return (
            "ReadTimeout",
            "算力排队或推理读取超时：云端响应超出阈值，"
            "建议切换轻量模型（如 gemini-3.5-flash-lite）或稍后重试",
        )
    if isinstance(exc, httpx.ConnectError):
        return (
            "ConnectError",
            "网络连接失败：DNS 解析或代理转发异常，请检查本机网络与代理配置",
        )
    if isinstance(exc, httpx.HTTPStatusError):
        return _format_http_probe_error(exc.response)
    return (type(exc).__name__, f"探测异常（{type(exc).__name__}）")


def mask_secret_preview(secret: str) -> str:
    """Return a non-reversible masked preview keeping at most the final 4 characters."""
    trimmed = secret.strip()
    if not trimmed:
        return ""
    if len(trimmed) <= 4:
        return "****"
    return f"***{trimmed[-4:]}"


class LlmVendorConfig(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    id: str = Field(min_length=1, max_length=64)
    display_name: str = Field(min_length=1, max_length=120)
    vendor_family: str = Field(default="generic", min_length=1, max_length=64)
    region: VendorRegionScope
    protocol: LlmProtocolKind
    base_url: str = Field(min_length=8, max_length=256)
    api_key: str = ""
    model_id: str = Field(min_length=1, max_length=128)
    enabled: bool = True
    priority: int = Field(default=10, ge=1)
    supported_roles: tuple[LlmRoleSlot, ...] = ALL_LLM_ROLES
    timeout_sec: float = Field(default=15.0, gt=0.1)
    billing: LlmBillingConfig | None = None
    inference_params: LlmInferenceParams | None = None


class LlmCompletionResult(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    text: str
    usage: LlmUsageMetrics


class RedactedLlmVendorStatus(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    id: str
    display_name: str
    vendor_family: str
    region: VendorRegionScope
    protocol: LlmProtocolKind
    base_url: str
    model_id: str
    enabled: bool
    priority: int
    supported_roles: tuple[LlmRoleSlot, ...]
    has_api_key: bool
    masked_key_preview: str


class LlmRoleRouteDecision(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    role: LlmRoleSlot
    vendor_id: str
    vendor_family: str
    model_id: str
    is_cloud: bool
    route_reason: str


class LlmRoutePlanSummary(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    strict_region: RegionCode
    roles: tuple[LlmRoleRouteDecision, ...]
    heterogeneous_verifier_active: bool


def redact_llm_vendor(config: LlmVendorConfig) -> RedactedLlmVendorStatus:
    """Return masked vendor status without exposing API credentials."""
    return RedactedLlmVendorStatus(
        id=config.id,
        display_name=config.display_name,
        vendor_family=config.vendor_family,
        region=config.region,
        protocol=config.protocol,
        base_url=config.base_url,
        model_id=config.model_id,
        enabled=config.enabled,
        priority=config.priority,
        supported_roles=config.supported_roles,
        has_api_key=bool(config.api_key.strip()),
        masked_key_preview=mask_secret_preview(config.api_key),
    )


def _normalize_base_url(base_url: str) -> str:
    return base_url.strip().rstrip("/")


def extract_json_object(raw_text: str) -> dict[str, Any]:
    cleaned = raw_text.strip()
    fence_match = _CODE_FENCE_RE.search(cleaned)
    if fence_match:
        cleaned = fence_match.group(1).strip()
    start_idx = cleaned.find("{")
    end_idx = cleaned.rfind("}")
    if start_idx != -1 and end_idx > start_idx:
        cleaned = cleaned[start_idx : end_idx + 1]
    parsed = json.loads(cleaned)
    if not isinstance(parsed, dict):
        raise ValueError("Expected JSON object from LLM response")
    return cast(dict[str, Any], parsed)


def _estimate_token_usage(
    system_prompt: str, user_prompt: str, reply_text: str
) -> LlmUsageMetrics:
    in_chars = len(system_prompt) + len(user_prompt)
    out_chars = len(reply_text)
    return LlmUsageMetrics(
        input_tokens=max(1, (in_chars + 3) // 4),
        cached_input_tokens=0,
        output_tokens=max(1, (out_chars + 3) // 4),
        is_estimated=True,
    )


def _safe_int(val: Any) -> int | None:
    if isinstance(val, int) and not isinstance(val, bool) and val >= 0:
        return val
    return None


def _parse_openai_usage(
    payload: dict[str, Any], system_prompt: str, user_prompt: str, reply_text: str
) -> LlmUsageMetrics:
    raw = payload.get("usage")
    if not isinstance(raw, dict):
        return _estimate_token_usage(system_prompt, user_prompt, reply_text)
    in_tok = _safe_int(raw.get("prompt_tokens"))
    if in_tok is None:
        in_tok = _safe_int(raw.get("input_tokens"))
    out_tok = _safe_int(raw.get("completion_tokens"))
    if out_tok is None:
        out_tok = _safe_int(raw.get("output_tokens"))
    if in_tok is None or out_tok is None:
        return _estimate_token_usage(system_prompt, user_prompt, reply_text)
    details = raw.get("prompt_tokens_details")
    cached_tok = _safe_int(raw.get("prompt_cache_hit_tokens")) or 0
    if isinstance(details, dict):
        cached_tok = max(cached_tok, _safe_int(details.get("cached_tokens")) or 0)
    return LlmUsageMetrics(
        input_tokens=in_tok,
        cached_input_tokens=min(in_tok, cached_tok),
        output_tokens=out_tok,
        is_estimated=False,
    )


def _apply_openai_inference_params(
    body: dict[str, Any],
    config: LlmVendorConfig,
    params: LlmInferenceParams | None,
) -> None:
    is_ds = config.vendor_family == "deepseek" or "api.deepseek.com" in config.base_url.lower()
    if params is None:
        body["temperature"] = 0.0
        if is_ds:
            body["thinking"] = {"type": "disabled"}
        return
    body["temperature"] = params.temperature
    body["top_p"] = params.top_p
    body["max_tokens"] = params.max_tokens
    if params.seed is not None:
        body["seed"] = params.seed
    if params.thinking_mode == "enabled":
        think_cfg: dict[str, Any] = {"type": "enabled"}
        if params.thinking_budget_tokens > 0:
            think_cfg["budget_tokens"] = params.thinking_budget_tokens
        body["thinking"] = think_cfg
    elif params.thinking_mode == "disabled" and is_ds:
        body["thinking"] = {"type": "disabled"}


async def _post_openai_compatible(
    client: httpx.AsyncClient,
    config: LlmVendorConfig,
    system_prompt: str,
    user_prompt: str,
    expect_json: bool,
    params: LlmInferenceParams | None,
) -> LlmCompletionResult:
    url = f"{_normalize_base_url(config.base_url)}/chat/completions"
    body: dict[str, Any] = {
        "model": config.model_id,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
    }
    _apply_openai_inference_params(body, config, params)
    if expect_json:
        body["response_format"] = {"type": "json_object"}
    resp = await client.post(
        url,
        headers={
            "Authorization": f"Bearer {config.api_key.strip()}",
            "Content-Type": "application/json",
        },
        json=body,
        timeout=config.timeout_sec,
    )
    resp.raise_for_status()
    payload = cast(dict[str, Any], resp.json())
    choices = cast(list[dict[str, Any]], payload.get("choices") or [])
    if not choices:
        raise ValueError(f"{config.id}: empty choices in response")
    message = cast(dict[str, Any], choices[0].get("message") or {})
    content = message.get("content")
    if not isinstance(content, str) or not content.strip():
        raise ValueError(f"{config.id}: empty message content")
    reply = content.strip()
    usage = _parse_openai_usage(payload, system_prompt, user_prompt, reply)
    return LlmCompletionResult(text=reply, usage=usage)


_GEMINI_INTERACTIONS_API_REVISION = "2026-05-20"


def _resolve_gemini_interactions_url(base_url: str) -> str:
    normalized = _normalize_base_url(base_url)
    for suffix in ("/v1beta/interactions", "/v1/interactions", "/v1beta", "/v1"):
        if normalized.endswith(suffix):
            normalized = normalized[: -len(suffix)]
            break
    return f"{normalized}/v1/interactions"


def _extract_gemini_interaction_text(payload: dict[str, Any]) -> str:
    steps = cast(list[dict[str, Any]], payload.get("steps") or [])
    chunks: list[str] = []
    for step in steps:
        if step.get("type") != "model_output":
            continue
        for item in cast(list[dict[str, Any]], step.get("content") or []):
            if item.get("type") == "text":
                chunks.append(str(item.get("text", "")))
    return "".join(chunks).strip()


def _first_int(raw: dict[str, Any], *keys: str) -> int | None:
    for key in keys:
        val = _safe_int(raw.get(key))
        if val is not None:
            return val
    return None


def _parse_gemini_usage(
    payload: dict[str, Any], system_prompt: str, user_prompt: str, reply_text: str
) -> LlmUsageMetrics:
    raw = payload.get("usage") or payload.get("usage_metadata") or payload.get("usageMetadata")
    if not isinstance(raw, dict):
        return _estimate_token_usage(system_prompt, user_prompt, reply_text)
    in_tok = _first_int(raw, "input_tokens", "prompt_token_count", "promptTokenCount")
    out_tok = _first_int(raw, "output_tokens", "candidates_token_count", "candidatesTokenCount")
    if in_tok is None or out_tok is None:
        return _estimate_token_usage(system_prompt, user_prompt, reply_text)
    cached_tok = _first_int(
        raw, "cached_tokens", "cached_content_token_count", "cachedContentTokenCount"
    )
    resolved_cached = cached_tok if cached_tok is not None else 0
    return LlmUsageMetrics(
        input_tokens=in_tok,
        cached_input_tokens=min(in_tok, resolved_cached),
        output_tokens=out_tok,
        is_estimated=False,
    )


def _build_gemini_generation_config(params: LlmInferenceParams) -> dict[str, Any]:
    cfg: dict[str, Any] = {
        "temperature": params.temperature,
        "top_p": params.top_p,
        "max_output_tokens": params.max_tokens,
    }
    if params.seed is not None:
        cfg["seed"] = params.seed
    if params.thinking_mode == "disabled":
        cfg["thinking_config"] = {"thinking_budget": 0}
    elif params.thinking_mode == "enabled" and params.thinking_budget_tokens > 0:
        cfg["thinking_config"] = {"thinking_budget": params.thinking_budget_tokens}
    return cfg


async def _post_gemini_native(
    client: httpx.AsyncClient,
    config: LlmVendorConfig,
    system_prompt: str,
    user_prompt: str,
    expect_json: bool,
    params: LlmInferenceParams | None,
) -> LlmCompletionResult:
    model_id = config.model_id.removeprefix("models/")
    url = _resolve_gemini_interactions_url(config.base_url)
    body: dict[str, Any] = {
        "model": model_id,
        "input": user_prompt,
        "store": False,
    }
    if system_prompt.strip():
        body["system_instruction"] = system_prompt
    if expect_json:
        body["response_format"] = {"type": "text", "mime_type": "application/json"}
    if params is not None:
        body["generation_config"] = _build_gemini_generation_config(params)
    resp = await client.post(
        url,
        headers={
            "x-goog-api-key": config.api_key.strip(),
            "Content-Type": "application/json",
            "Api-Revision": _GEMINI_INTERACTIONS_API_REVISION,
        },
        json=body,
        timeout=config.timeout_sec,
    )
    resp.raise_for_status()
    payload = cast(dict[str, Any], resp.json())
    text = _extract_gemini_interaction_text(payload)
    if not text:
        raise ValueError(f"{config.id}: empty Gemini interaction text")
    usage = _parse_gemini_usage(payload, system_prompt, user_prompt, text)
    return LlmCompletionResult(text=text, usage=usage)


def _parse_anthropic_usage(
    payload: dict[str, Any], system_prompt: str, user_prompt: str, reply_text: str
) -> LlmUsageMetrics:
    raw = payload.get("usage")
    if not isinstance(raw, dict):
        return _estimate_token_usage(system_prompt, user_prompt, reply_text)
    base_in = _safe_int(raw.get("input_tokens"))
    out_tok = _safe_int(raw.get("output_tokens"))
    if base_in is None or out_tok is None:
        return _estimate_token_usage(system_prompt, user_prompt, reply_text)
    cached_tok = _safe_int(raw.get("cache_read_input_tokens")) or 0
    total_in = base_in + cached_tok
    return LlmUsageMetrics(
        input_tokens=total_in,
        cached_input_tokens=cached_tok,
        output_tokens=out_tok,
        is_estimated=False,
    )


async def _post_anthropic_native(
    client: httpx.AsyncClient,
    config: LlmVendorConfig,
    system_prompt: str,
    user_prompt: str,
    params: LlmInferenceParams | None,
) -> LlmCompletionResult:
    url = f"{_normalize_base_url(config.base_url)}/v1/messages"
    body: dict[str, Any] = {
        "model": config.model_id,
        "max_tokens": params.max_tokens if params is not None else 2048,
        "temperature": params.temperature if params is not None else 0.0,
        "system": system_prompt,
        "messages": [{"role": "user", "content": user_prompt}],
    }
    if params is not None:
        if params.thinking_mode == "enabled" and params.thinking_budget_tokens >= 1024:
            body["thinking"] = {
                "type": "enabled",
                "budget_tokens": params.thinking_budget_tokens,
            }
            body["temperature"] = 1.0
        else:
            body["top_p"] = params.top_p
    resp = await client.post(
        url,
        headers={
            "x-api-key": config.api_key.strip(),
            "anthropic-version": "2023-06-01",
            "Content-Type": "application/json",
        },
        json=body,
        timeout=config.timeout_sec,
    )
    resp.raise_for_status()
    payload = cast(dict[str, Any], resp.json())
    blocks = cast(list[dict[str, Any]], payload.get("content") or [])
    text = "".join(str(b.get("text", "")) for b in blocks if b.get("type") == "text").strip()
    if not text:
        raise ValueError(f"{config.id}: empty Anthropic content")
    usage = _parse_anthropic_usage(payload, system_prompt, user_prompt, text)
    return LlmCompletionResult(text=text, usage=usage)


async def invoke_llm_completion_with_usage(
    client: httpx.AsyncClient,
    config: LlmVendorConfig,
    system_prompt: str,
    user_prompt: str,
    *,
    expect_json: bool = False,
    inference_params: LlmInferenceParams | None = None,
) -> LlmCompletionResult:
    """Invoke a configured cloud LLM protocol and return text + normalized token usage."""
    if not config.api_key.strip():
        raise ValueError(f"{config.id}: missing API key")
    effective_params = inference_params or config.inference_params
    if config.protocol == "openai_compatible":
        return await _post_openai_compatible(
            client, config, system_prompt, user_prompt, expect_json, effective_params
        )
    if config.protocol == "gemini_native":
        return await _post_gemini_native(
            client, config, system_prompt, user_prompt, expect_json, effective_params
        )
    return await _post_anthropic_native(
        client, config, system_prompt, user_prompt, effective_params
    )


async def invoke_llm_completion(
    client: httpx.AsyncClient,
    config: LlmVendorConfig,
    system_prompt: str,
    user_prompt: str,
    *,
    expect_json: bool = False,
) -> str:
    """Invoke a configured cloud LLM protocol without logging credentials."""
    res = await invoke_llm_completion_with_usage(
        client, config, system_prompt, user_prompt, expect_json=expect_json
    )
    return res.text


def _is_private_or_blocked_host(hostname: str) -> bool:
    host = hostname.strip().lower().rstrip(".")
    if not host:
        return True
    if host in {"localhost", "0.0.0.0", "::1"} or host.endswith((".local", ".internal")):
        return True
    try:
        ip = ipaddress.ip_address(host.strip("[]"))
        return (
            ip.is_private
            or ip.is_loopback
            or ip.is_link_local
            or ip.is_multicast
            or ip.is_reserved
            or ip.is_unspecified
        )
    except ValueError:
        return False


def validate_public_llm_base_url(base_url: str) -> str | None:
    """Return an error diagnostic if base_url is malformed or targets a private/loopback host."""
    trimmed = _normalize_base_url(base_url)
    parsed = urlparse(trimmed)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        return "服务接口地址格式无效，须以 http:// 或 https:// 开头"
    if _is_private_or_blocked_host(parsed.hostname or ""):
        return "出于安全限制，不允许探测本机回环或内网地址"
    return None


def _extract_openai_models(payload: Any) -> list[DiscoveredLlmModel]:
    raw_items: list[Any] = []
    if isinstance(payload, dict):
        data = payload.get("data")
        models = payload.get("models")
        if isinstance(data, list):
            raw_items = data
        elif isinstance(models, list):
            raw_items = models
    elif isinstance(payload, list):
        raw_items = payload

    discovered: dict[str, DiscoveredLlmModel] = {}
    for entry in raw_items:
        if isinstance(entry, str) and entry.strip():
            mid = entry.strip()[:200]
            discovered.setdefault(mid, DiscoveredLlmModel(model_id=mid))
            continue
        if not isinstance(entry, dict):
            continue
        raw_id = entry.get("id") or entry.get("model") or entry.get("name")
        if not isinstance(raw_id, str) or not raw_id.strip():
            continue
        mid = raw_id.strip().removeprefix("models/")[:200]
        display = str(entry.get("display_name") or entry.get("displayName") or "").strip()[:200]
        owner = str(entry.get("owned_by") or "").strip()[:120]
        discovered.setdefault(
            mid,
            DiscoveredLlmModel(model_id=mid, display_name=display, owned_by=owner),
        )
    return sorted(discovered.values(), key=lambda m: m.model_id.lower())


def _extract_gemini_models(payload: Any) -> list[DiscoveredLlmModel]:
    if not isinstance(payload, dict):
        return []
    raw_items = payload.get("models")
    if not isinstance(raw_items, list):
        return []
    discovered: dict[str, DiscoveredLlmModel] = {}
    for entry in raw_items:
        if not isinstance(entry, dict):
            continue
        methods = entry.get("supportedGenerationMethods")
        if isinstance(methods, list) and methods and "generateContent" not in methods:
            continue
        raw_name = entry.get("name") or entry.get("id")
        if not isinstance(raw_name, str) or not raw_name.strip():
            continue
        mid = raw_name.strip().removeprefix("models/")[:200]
        display = str(entry.get("displayName") or entry.get("display_name") or "").strip()[:200]
        discovered.setdefault(
            mid,
            DiscoveredLlmModel(model_id=mid, display_name=display, owned_by="google"),
        )
    return sorted(discovered.values(), key=lambda m: m.model_id.lower())


def _extract_anthropic_models(payload: Any) -> list[DiscoveredLlmModel]:
    if not isinstance(payload, dict):
        return []
    raw_items = payload.get("data")
    if not isinstance(raw_items, list):
        return []
    discovered: dict[str, DiscoveredLlmModel] = {}
    for entry in raw_items:
        if not isinstance(entry, dict):
            continue
        raw_id = entry.get("id")
        if not isinstance(raw_id, str) or not raw_id.strip():
            continue
        mid = raw_id.strip()[:200]
        display = str(entry.get("display_name") or "").strip()[:200]
        discovered.setdefault(
            mid,
            DiscoveredLlmModel(model_id=mid, display_name=display, owned_by="anthropic"),
        )
    return sorted(discovered.values(), key=lambda m: m.model_id.lower())


def _resolve_openai_models_urls(base_url: str) -> list[str]:
    normalized = _normalize_base_url(base_url)
    for suffix in ("/chat/completions", "/completions", "/models"):
        if normalized.endswith(suffix):
            normalized = normalized[: -len(suffix)]
            break
    urls = [f"{normalized}/models"]
    parsed = urlparse(normalized)
    if not parsed.path or parsed.path == "/":
        urls.append(f"{normalized}/v1/models")
    return urls


def _resolve_gemini_models_url(base_url: str) -> str:
    normalized = _normalize_base_url(base_url)
    for suffix in (
        "/v1beta/interactions",
        "/v1/interactions",
        "/v1beta/models",
        "/v1/models",
        "/v1beta",
        "/v1",
    ):
        if normalized.endswith(suffix):
            normalized = normalized[: -len(suffix)]
            break
    return f"{normalized}/v1beta/models"


def _resolve_anthropic_models_url(base_url: str) -> str:
    normalized = _normalize_base_url(base_url)
    for suffix in ("/v1/messages", "/v1/models", "/v1"):
        if normalized.endswith(suffix):
            normalized = normalized[: -len(suffix)]
            break
    return f"{normalized}/v1/models"


_TTS_MODEL_RE = re.compile(
    r"(?:^|[-_/])(tts|cosyvoice|sambert)(?:$|[-_/0-9.])|(?:^|[-_/])speech-[0-9]",
    re.IGNORECASE,
)
_NON_TEXT_MODEL_RE = re.compile(
    r"(?:^|[-_/])("
    r"asr|whisper|transcribe|paraformer|sensevoice|realtime|s2s|livetranslate|audio|voice|speech|"
    r"image|img|wanx|wan[0-9]|flux|dall-?e|imagen|sora|veo|video|t2i|i2i|t2v|i2v|ocr|vl|omni|gui|"
    r"embedding|embed|rerank|moderation|intent-detect|babbage|davinci"
    r")(?:$|[-_/0-9.])",
    re.IGNORECASE,
)


def is_eligible_discovered_model(model_id: str, *, include_tts: bool = False) -> bool:
    """Filter out non-text models (image/video/ASR/OCR/embedding/rerank/realtime/VL/omni)."""
    clean = model_id.strip()
    if not clean:
        return False
    if _TTS_MODEL_RE.search(clean):
        return include_tts
    return _NON_TEXT_MODEL_RE.search(clean) is None


def _filter_discovered(
    extracted: Sequence[DiscoveredLlmModel],
    *,
    include_tts: bool,
) -> tuple[DiscoveredLlmModel, ...]:
    return tuple(
        m for m in extracted if is_eligible_discovered_model(m.model_id, include_tts=include_tts)
    )


async def discover_llm_models(
    client: httpx.AsyncClient,
    protocol: LlmProtocolKind,
    base_url: str,
    api_key: str,
    timeout_sec: float = 15.0,
    *,
    include_tts: bool = False,
) -> tuple[DiscoveredLlmModel, ...]:
    """Query the upstream provider's models list endpoint without logging credentials."""
    clean_key = api_key.strip()
    if not clean_key:
        raise ValueError("missing API key")

    if protocol == "openai_compatible":
        headers = {"Authorization": f"Bearer {clean_key}"}
        urls = _resolve_openai_models_urls(base_url)
        last_resp: httpx.Response | None = None
        for idx, url in enumerate(urls):
            resp = await client.get(url, headers=headers, timeout=timeout_sec)
            last_resp = resp
            if resp.status_code == 404 and idx + 1 < len(urls):
                continue
            resp.raise_for_status()
            return _filter_discovered(_extract_openai_models(resp.json()), include_tts=include_tts)
        if last_resp is not None:
            last_resp.raise_for_status()
        return ()

    if protocol == "gemini_native":
        url = _resolve_gemini_models_url(base_url)
        resp = await client.get(
            url,
            headers={"x-goog-api-key": clean_key},
            params={"pageSize": 200},
            timeout=timeout_sec,
        )
        resp.raise_for_status()
        return _filter_discovered(_extract_gemini_models(resp.json()), include_tts=include_tts)

    url = _resolve_anthropic_models_url(base_url)
    resp = await client.get(
        url,
        headers={
            "x-api-key": clean_key,
            "anthropic-version": "2023-06-01",
        },
        params={"limit": 100},
        timeout=timeout_sec,
    )
    resp.raise_for_status()
    return _filter_discovered(_extract_anthropic_models(resp.json()), include_tts=include_tts)


def format_discovery_exception(exc: Exception) -> tuple[str, str]:
    """Format model discovery failures into credential-scrubbed Chinese diagnostics."""
    if isinstance(exc, httpx.HTTPStatusError) and exc.response.status_code == 404:
        return (
            "HTTP_404_MODELS_UNSUPPORTED",
            "HTTP 404：该接口地址未开放 /models 模型列表端点，请改用预设候选或手动输入模型名称",
        )
    return format_probe_exception(exc)


class LlmRouterUnavailableError(RuntimeError):
    def __init__(
        self,
        code: str,
        message: str,
        attempts: tuple[StandardLlmAttempt, ...] = (),
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.attempts = attempts


def _compile_standard_messages(
    messages: Sequence[StandardLlmMessage],
) -> tuple[str, str]:
    system_parts: list[str] = []
    dialogue_parts: list[str] = []
    for msg in messages:
        text = msg.content.strip()
        if not text:
            continue
        if msg.role == "system":
            system_parts.append(text)
        elif msg.role == "assistant":
            dialogue_parts.append(f"[Assistant]\n{text}")
        else:
            dialogue_parts.append(text)
    system_prompt = "\n\n".join(system_parts)
    user_prompt = "\n\n".join(dialogue_parts) or system_prompt
    return system_prompt, user_prompt


class MultiVendorLlmRouter:
    """Region-locked intelligent multi-vendor LLM router with offline fallback."""

    def __init__(
        self,
        vendors: Sequence[LlmVendorConfig],
        *,
        default_region: RegionCode = "Global-Region",
        transport: httpx.AsyncBaseTransport | None = None,
        director_system_prompt: str | None = None,
        translator_system_prompt: str | None = None,
    ) -> None:
        self._vendors = tuple(vendors)
        self._default_region: RegionCode = default_region
        self._transport = transport
        self._director_system_prompt = director_system_prompt
        self._translator_system_prompt = translator_system_prompt
        self._offline_selector = DeterministicOfflineClusterSelector()
        self._offline_translator = DeterministicOfflineTranslator()
        self._offline_verifier = DeterministicSemanticEquivalenceVerifier()
        self._offline_moderator = DeterministicRegionalModerator()

    @property
    def transport(self) -> httpx.AsyncBaseTransport | None:
        return self._transport

    @staticmethod
    def _matches_region(vendor: LlmVendorConfig, target_region: RegionCode) -> bool:
        return llm_vendor_region_matches(
            vendor.region,
            target_region,
            vendor_key=vendor.vendor_family,
            protocol=vendor.protocol,
            base_url=vendor.base_url,
        )

    def list_public_status(
        self, region_filter: RegionCode | None = None
    ) -> list[RedactedLlmVendorStatus]:
        ordered = sorted(
            (
                v
                for v in self._vendors
                if region_filter is None or self._matches_region(v, region_filter)
            ),
            key=lambda item: (item.priority, item.id),
        )
        return [redact_llm_vendor(item) for item in ordered]

    def pick_vendor_for_role(
        self,
        region: RegionCode,
        role: LlmRoleSlot,
        explicit_vendor_id: str | None = None,
    ) -> LlmVendorConfig | None:
        if explicit_vendor_id:
            return next(
                (
                    v
                    for v in self._vendors
                    if v.id == explicit_vendor_id
                    and self._matches_region(v, region)
                    and bool(v.api_key.strip())
                ),
                None,
            )
        picked, _ = self._pick_role_vendor(region, role, None)
        return picked

    def _eligible_for_role(self, region: RegionCode, role: LlmRoleSlot) -> list[LlmVendorConfig]:
        return sorted(
            (
                v
                for v in self._vendors
                if self._matches_region(v, region)
                and v.enabled
                and bool(v.api_key.strip())
                and role in v.supported_roles
            ),
            key=lambda item: (item.priority, item.id),
        )

    def _pick_role_vendor(
        self,
        region: RegionCode,
        role: LlmRoleSlot,
        translator_vendor: LlmVendorConfig | None,
    ) -> tuple[LlmVendorConfig | None, str]:
        candidates = self._eligible_for_role(region, role)
        if not candidates:
            return None, "no_same_region_key_offline_fallback"
        if role == "verifier" and translator_vendor is not None:
            for item in candidates:
                is_diff_family = item.vendor_family != translator_vendor.vendor_family
                is_diff_model = item.model_id != translator_vendor.model_id
                if is_diff_family or is_diff_model:
                    return item, "heterogeneous_cross_check_same_region"
            return candidates[0], "single_model_same_region_with_deterministic_guard"
        return candidates[0], "highest_priority_same_region"

    def resolve_role_plan(self, region_code: RegionCode) -> LlmRoutePlanSummary:
        translator_vendor, _ = self._pick_role_vendor(region_code, "translator", None)
        decisions: list[LlmRoleRouteDecision] = []
        hetero_active = False
        for role in ALL_LLM_ROLES:
            picked, reason = self._pick_role_vendor(region_code, role, translator_vendor)
            if role == "verifier" and reason == "heterogeneous_cross_check_same_region":
                hetero_active = True
            decisions.append(
                LlmRoleRouteDecision(
                    role=role,
                    vendor_id=picked.id if picked else "deterministic-offline",
                    vendor_family=picked.vendor_family if picked else "offline",
                    model_id=picked.model_id if picked else "deterministic-v1",
                    is_cloud=picked is not None,
                    route_reason=reason,
                )
            )
        return LlmRoutePlanSummary(
            strict_region=region_code,
            roles=tuple(decisions),
            heterogeneous_verifier_active=hetero_active,
        )

    def for_region(self, region_code: RegionCode) -> RegionScopedLlmFacade:
        """Bind a request's region_code so all 4 Protocol methods stay strictly region-isolated."""
        return RegionScopedLlmFacade(self, region_code)

    async def run_completion_with_usage(
        self,
        config: LlmVendorConfig,
        system_prompt: str,
        user_prompt: str,
        *,
        expect_json: bool = False,
        inference_params: LlmInferenceParams | None = None,
    ) -> LlmCompletionResult:
        async with httpx.AsyncClient(transport=self._transport) as client:
            return await invoke_llm_completion_with_usage(
                client,
                config,
                system_prompt,
                user_prompt,
                expect_json=expect_json,
                inference_params=inference_params,
            )

    async def _run_completion(
        self,
        config: LlmVendorConfig,
        system_prompt: str,
        user_prompt: str,
        *,
        expect_json: bool = False,
    ) -> str:
        res = await self.run_completion_with_usage(
            config, system_prompt, user_prompt, expect_json=expect_json
        )
        return res.text

    def resolve_candidate_chain(
        self,
        region: RegionCode,
        role: LlmRoleSlot,
        *,
        preferred_vendor_id: str | None = None,
        allow_cross_role_fallback: bool = True,
    ) -> list[tuple[LlmVendorConfig, str]]:
        chain: list[tuple[LlmVendorConfig, str]] = []
        seen_ids: set[str] = set()

        if preferred_vendor_id:
            preferred = self.pick_vendor_for_role(
                region, role, explicit_vendor_id=preferred_vendor_id
            )
            if preferred is not None:
                chain.append((preferred, "preferred_vendor_explicit"))
                seen_ids.add(preferred.id)

        for vendor in self._eligible_for_role(region, role):
            if vendor.id not in seen_ids:
                reason = "primary_role_match" if not chain else "role_failover_candidate"
                chain.append((vendor, reason))
                seen_ids.add(vendor.id)

        if allow_cross_role_fallback:
            regional_any = sorted(
                (
                    v
                    for v in self._vendors
                    if self._matches_region(v, region) and v.enabled and bool(v.api_key.strip())
                ),
                key=lambda item: (item.priority, item.id),
            )
            for vendor in regional_any:
                if vendor.id not in seen_ids:
                    chain.append((vendor, "cross_role_region_fallback"))
                    seen_ids.add(vendor.id)

        return chain

    async def route_and_complete(
        self,
        req: StandardLlmCompletionRequest,
    ) -> StandardLlmCompletionResponse:
        candidates = self.resolve_candidate_chain(
            req.region_code,
            req.role_slot,
            preferred_vendor_id=req.preferred_vendor_id,
            allow_cross_role_fallback=req.allow_cross_role_fallback,
        )
        if not candidates:
            raise LlmRouterUnavailableError(
                "LLM_NO_AVAILABLE_PROVIDER",
                f"No enabled LLM provider with credentials found for region={req.region_code}.",
            )

        system_prompt, user_prompt = _compile_standard_messages(req.messages)
        expect_json = req.response_format == "json_object"
        attempts: list[StandardLlmAttempt] = []

        for idx, (vendor, route_reason) in enumerate(candidates):
            started = time.perf_counter()
            try:
                result = await self.run_completion_with_usage(
                    vendor,
                    system_prompt,
                    user_prompt,
                    expect_json=expect_json,
                    inference_params=req.inference_params,
                )
                elapsed_ms = max(1, int((time.perf_counter() - started) * 1000))
                attempts.append(
                    StandardLlmAttempt(
                        vendor_id=vendor.id,
                        vendor_family=vendor.vendor_family,
                        model_id=vendor.model_id,
                        protocol=vendor.protocol,
                        ok=True,
                        latency_ms=elapsed_ms,
                    )
                )
                return StandardLlmCompletionResponse(
                    content=result.text,
                    provider_id=vendor.id,
                    vendor_family=vendor.vendor_family,
                    model_id=vendor.model_id,
                    protocol=vendor.protocol,
                    region_code=req.region_code,
                    role_slot=req.role_slot,
                    route_reason=route_reason,
                    fallback_used=idx > 0,
                    latency_ms=elapsed_ms,
                    usage=result.usage,
                    attempts=tuple(attempts),
                )
            except Exception as exc:
                elapsed_ms = max(1, int((time.perf_counter() - started) * 1000))
                err_code, _ = format_probe_exception(exc)
                attempts.append(
                    StandardLlmAttempt(
                        vendor_id=vendor.id,
                        vendor_family=vendor.vendor_family,
                        model_id=vendor.model_id,
                        protocol=vendor.protocol,
                        ok=False,
                        error_code=err_code,
                        latency_ms=elapsed_ms,
                    )
                )

        raise LlmRouterUnavailableError(
            "LLM_ALL_PROVIDERS_FAILED",
            f"All {len(candidates)} candidate LLM providers failed for region={req.region_code}.",
            tuple(attempts),
        )

    async def probe_vendor(self, vendor_id: str) -> dict[str, Any]:
        target = next((v for v in self._vendors if v.id == vendor_id), None)
        if target is None:
            return {
                "ok": False,
                "vendor_id": vendor_id,
                "error": "vendor_not_found",
                "error_detail": "未找到对应的厂商配置项",
            }
        if not target.api_key.strip():
            return {
                "ok": False,
                "vendor_id": vendor_id,
                "error": "missing_api_key",
                "error_detail": "尚未配置 API Key，请填入密钥后重试",
            }
        started_sec = time.monotonic()
        try:
            res = await self.run_completion_with_usage(
                target,
                "Reply briefly with OK.",
                "Connectivity check: reply OK.",
                expect_json=False,
            )
            latency_ms = max(1, round((time.monotonic() - started_sec) * 1000))
            return {
                "ok": True,
                "vendor_id": vendor_id,
                "region": target.region,
                "model_id": target.model_id,
                "latency_ms": latency_ms,
                "sample_reply": res.text[:60],
                "usage": res.usage.model_dump(),
            }
        except Exception as exc:
            err_code, err_detail = format_probe_exception(exc)
            return {
                "ok": False,
                "vendor_id": vendor_id,
                "error": err_code,
                "error_detail": err_detail,
            }

    async def generate_audition_script(
        self,
        vendor_id: str,
        mode: AuditionScriptMode,
        input_text: str,
    ) -> dict[str, Any]:
        """Run a closed-enum LLM script/translation pass before TTS audition."""
        cleaned = input_text.strip()
        if not cleaned:
            return {
                "ok": False,
                "vendor_id": vendor_id,
                "error": "empty_input_text",
                "error_detail": "请输入待生成的输入文本",
            }
        if mode == "VERBATIM":
            return {
                "ok": True,
                "vendor_id": vendor_id,
                "model_id": "passthrough",
                "mode": mode,
                "output_text": cleaned,
                "elapsed_ms": 0,
            }
        target = next((v for v in self._vendors if v.id == vendor_id), None)
        if target is None:
            return {
                "ok": False,
                "vendor_id": vendor_id,
                "error": "vendor_not_found",
                "error_detail": "未找到对应的 LLM 厂商配置",
            }
        if not target.api_key.strip():
            return {
                "ok": False,
                "vendor_id": vendor_id,
                "error": "missing_api_key",
                "error_detail": "该 LLM 尚未配置 API Key，请先填入密钥或切换模式为原文直传",
            }
        started_sec = time.monotonic()
        try:
            reply = await self._run_completion(
                target,
                _AUDITION_SYSTEM_PROMPTS[mode],
                cleaned,
                expect_json=False,
            )
            elapsed_ms = round((time.monotonic() - started_sec) * 1000)
            return {
                "ok": True,
                "vendor_id": vendor_id,
                "region": target.region,
                "model_id": target.model_id,
                "mode": mode,
                "output_text": reply.strip(),
                "elapsed_ms": elapsed_ms,
            }
        except Exception as exc:
            err_code, err_detail = format_probe_exception(exc)
            return {
                "ok": False,
                "vendor_id": vendor_id,
                "error": err_code,
                "error_detail": err_detail,
            }

    def _build_selector_system_prompt(
        self, request: AnonymousOrchestrateRequest, envelope_instruction: str
    ) -> str:
        allowed_emotions: tuple[EmotionTag, ...] = (
            "NEUTRAL",
            "EMPHATIC",
            "SARCASTIC",
            "LAUGHING",
            "DOUBTFUL",
            "SOLEMN",
            "EXCITED",
            "WHISPER",
        )
        family = "zh" if request.target_lang.lower().startswith("zh") else "en"
        safe_bridges = sorted(set(HOST_SAFE_TEMPLATES.get(family, {}).values()))
        custom_prefix = f"{self._director_system_prompt.strip()}\n\n" if (
            self._director_system_prompt and self._director_system_prompt.strip()
        ) else ""
        return (
            f"{custom_prefix}{envelope_instruction}\n"
            "Output strictly valid JSON: "
            '{"selections":[{"unit_id":"...","emotion":"NEUTRAL","chapter_title":"...",'
            '"host_transition_before":null}]}. '
            f"Allowed emotions: {', '.join(allowed_emotions)}. "
            "Never rewrite or emit comment body text. "
            f"Optional host_transition_before may only come from: {safe_bridges[:4]} or null."
        )

    async def select_ordered_units_for_region(
        self,
        region_code: RegionCode,
        ephemeral_task_id: str,
        boundary_token: str,
        request: AnonymousOrchestrateRequest,
    ) -> list[SameLangLlmSelectionItem]:
        picked, _ = self._pick_role_vendor(region_code, "selector", None)
        if picked is None:
            return await self._offline_selector.select_ordered_units(
                ephemeral_task_id, boundary_token, request
            )

        comments = [u for u in request.units if u.unit_kind == "COMMENT"]
        envelope = build_isolated_prompt_envelope(request, comments, boundary_token)
        system_prompt = self._build_selector_system_prompt(request, envelope.system_instruction)
        try:
            raw = await self._run_completion(
                picked, system_prompt, envelope.wrapped_corpus, expect_json=True
            )
            parsed = extract_json_object(raw)
            rows = parsed.get("selections")
            if not isinstance(rows, list) or not rows:
                raise ValueError("Missing non-empty selections list")
            return [SameLangLlmSelectionItem.model_validate(item) for item in rows]
        except Exception:
            return await self._offline_selector.select_ordered_units(
                ephemeral_task_id, boundary_token, request
            )

    def _build_translator_system_prompt(self, source_lang: str, target_lang: str) -> str:
        base_prompt = (
            f"Translate verbatim from {source_lang} to {target_lang}. "
            "Preserve polarity, negations, numbers, percentages, and factual tone strictly. "
            "Do not add links, handles, or commentary. Output ONLY the translated text."
        )
        if self._translator_system_prompt and self._translator_system_prompt.strip():
            return f"{self._translator_system_prompt.strip()}\n\n{base_prompt}"
        return base_prompt

    async def translate_unit_text_for_region(
        self,
        region_code: RegionCode,
        ephemeral_task_id: str,
        source_text: str,
        source_lang: str,
        target_lang: str,
    ) -> str:
        picked, _ = self._pick_role_vendor(region_code, "translator", None)
        if picked is None:
            return await self._offline_translator.translate_unit_text(
                ephemeral_task_id, source_text, source_lang, target_lang
            )

        system_prompt = self._build_translator_system_prompt(source_lang, target_lang)
        try:
            translated = await self._run_completion(
                picked, system_prompt, source_text, expect_json=False
            )
            return translated or source_text
        except Exception:
            return await self._offline_translator.translate_unit_text(
                ephemeral_task_id, source_text, source_lang, target_lang
            )

    async def verify_equivalence_for_region(
        self,
        region_code: RegionCode,
        source_text: str,
        translated_text: str,
    ) -> bool:
        det_ok = await self._offline_verifier.verify_no_polarity_flip_or_spam(
            source_text, translated_text
        )
        if not det_ok:
            return False

        translator_vendor, _ = self._pick_role_vendor(region_code, "translator", None)
        picked, _ = self._pick_role_vendor(region_code, "verifier", translator_vendor)
        if picked is None:
            return True

        system_prompt = (
            "Audit whether translated_text preserves exact sentiment polarity, negations, "
            "numbers, and absence of added links/handles compared to source_text. "
            'Return strict JSON: {"equivalent": true} or {"equivalent": false}.'
        )
        user_prompt = json.dumps(
            {"source_text": source_text, "translated_text": translated_text},
            ensure_ascii=False,
        )
        try:
            raw = await self._run_completion(picked, system_prompt, user_prompt, expect_json=True)
            parsed = extract_json_object(raw)
            return bool(parsed.get("equivalent", False))
        except Exception:
            return det_ok

    async def check_pre_tts_compliance(
        self,
        region_code: RegionCode,
        text: str,
    ) -> bool:
        det_ok = await self._offline_moderator.check_pre_tts_compliance(region_code, text)
        if not det_ok:
            return False

        picked, _ = self._pick_role_vendor(region_code, "moderator", None)
        if picked is None:
            return True

        system_prompt = (
            f"Evaluate pre-TTS regional compliance for {region_code}. "
            'Return strict JSON: {"compliant": true} or {"compliant": false}.'
        )
        try:
            raw = await self._run_completion(picked, system_prompt, text, expect_json=True)
            parsed = extract_json_object(raw)
            compliant_val = parsed.get("compliant")
            if isinstance(compliant_val, bool):
                return compliant_val
            return False if region_code == "CN-Region" else det_ok
        except Exception:
            return False if region_code == "CN-Region" else det_ok

    async def select_ordered_units(
        self,
        ephemeral_task_id: str,
        boundary_token: str,
        request: AnonymousOrchestrateRequest,
    ) -> list[SameLangLlmSelectionItem]:
        return await self.select_ordered_units_for_region(
            request.region_code, ephemeral_task_id, boundary_token, request
        )

    async def translate_unit_text(
        self,
        ephemeral_task_id: str,
        source_text: str,
        source_lang: str,
        target_lang: str,
    ) -> str:
        return await self.translate_unit_text_for_region(
            self._default_region, ephemeral_task_id, source_text, source_lang, target_lang
        )

    async def verify_no_polarity_flip_or_spam(
        self,
        source_text: str,
        translated_text: str,
    ) -> bool:
        return await self.verify_equivalence_for_region(
            self._default_region, source_text, translated_text
        )


class RegionScopedLlmFacade:
    """Per-region adapter satisfying all four backend-orchestrator Port protocols."""

    def __init__(self, router: MultiVendorLlmRouter, region_code: RegionCode) -> None:
        self._router = router
        self._region_code: RegionCode = region_code

    async def select_ordered_units(
        self,
        ephemeral_task_id: str,
        boundary_token: str,
        request: AnonymousOrchestrateRequest,
    ) -> list[SameLangLlmSelectionItem]:
        return await self._router.select_ordered_units_for_region(
            self._region_code, ephemeral_task_id, boundary_token, request
        )

    async def translate_unit_text(
        self,
        ephemeral_task_id: str,
        source_text: str,
        source_lang: str,
        target_lang: str,
    ) -> str:
        return await self._router.translate_unit_text_for_region(
            self._region_code, ephemeral_task_id, source_text, source_lang, target_lang
        )

    async def verify_no_polarity_flip_or_spam(
        self,
        source_text: str,
        translated_text: str,
    ) -> bool:
        return await self._router.verify_equivalence_for_region(
            self._region_code, source_text, translated_text
        )

    async def check_pre_tts_compliance(
        self,
        region_code: RegionCode,
        text: str,
    ) -> bool:
        _ = region_code
        return await self._router.check_pre_tts_compliance(self._region_code, text)
