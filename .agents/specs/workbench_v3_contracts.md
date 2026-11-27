# Post&Comments Reader 生产同构后端与测试台架客户端跨端契约规范 (v3.0 — 历史过渡归档参考)

> **[归档提示]**：本文档记录单仓收敛前的历史双栈（`backend-bff` + Python `backend-orchestrator` + `tools/workbench`）内部联调契约，仅供维护遗留回归脚本查阅。**严禁作为新功能开发依据**（尤其禁止沿用下文的旧 `||` 无长度前缀哈希公式与本地 JSON 存储约定）；现行权威契约统一以 `packages/contracts/`、`packages/canonical-spec/SPEC.md`、`apps/server/AGENTS.md` 与 `apps/testbench/AGENTS.md` 为准。

> **管辖边界声明（In-Scope & Out-of-Scope）**
> * **In-Scope**：定义测试台架纯客户端（`tools/workbench/web`）↔ 区域网关服务（`backend-bff`）↔ AI 编排服务（`backend-orchestrator`）之间的常驻运行拓扑、服务端持久化目录、HTTP/SSE 接口路径、JSON 字段契约与工程门禁硬约束。
> * **Out-of-Scope**：严禁修改 `contracts/` 下的冻结正式契约文件、严禁修改 `admin-console/`、严禁在 `backend-orchestrator/src/` 引入任何真实用户标识（如 `user_id`、邮箱、昵称）。

---

## 1. 常驻服务拓扑与环境变量契约

| 服务层 | 默认监听地址 | 环境变量覆盖项 | 独占持久化目录 | 启动入口 |
| :--- | :--- | :--- | :--- | :--- |
| **`backend-orchestrator`** (Python FastAPI) | `http://127.0.0.1:8788` | `PCR_ORCHESTRATOR_HOST`, `PCR_ORCHESTRATOR_PORT`, `PCR_ORCHESTRATOR_DATA_DIR`, `PCR_LEGACY_SECRETS_PATH` | `backend-orchestrator/.runtime-data/` | `uv run python -m orchestrator.server` |
| **`backend-bff`** (TypeScript Hono) | `http://127.0.0.1:8787` | `PCR_BFF_HOST`, `PCR_BFF_PORT`, `PCR_BFF_DATA_DIR`, `PCR_ORCHESTRATOR_URL` (默认 `http://127.0.0.1:8788`) | `backend-bff/.runtime-data/` | `node --experimental-transform-types --no-warnings backend-bff/run-server.mjs` |
| **`workbench-web`** (React 19 + shadcn + Vite) | `http://127.0.0.1:5179` | Vite Proxy `/v2` & `/healthz` → `http://127.0.0.1:8787` | 无服务端目录（仅浏览器 `localStorage` 存纯客户端草稿） | `cd tools/workbench/web && pnpm run dev` |

* **端口纪律**：业务 Worker 自测阶段**严禁**常驻占用 `8787`、`8788`、`5179`，仅限使用内存客户端（`TestClient` / `app.request()`）或随机端口 `127.0.0.1:0`（伴随临时目录 `mkdtemp`，测完即关）。
* **指纹与缓存键一致性公式**：
  * 单元正文哈希：`computeUnitSha256(unit_id, author_id, clean_text) = sha256_hex(f"{unit_id}||{author_id}||{clean_text}")`。
  * `PUBLIC` 音频缓存键：严格复用 `backend-bff/src/adapters/local/dual-domain-cache.ts` 的 `computePublicAudioCacheKey`（`pub_aud_v24_<sha256>`）。

---

## 2. `backend-orchestrator` 接口与持久化契约 (`127.0.0.1:8788`)

### 2.1 持久化文件（位于 `PCR_ORCHESTRATOR_DATA_DIR`）
1. `llm_vendors.json`（文件权限 `0600`）：仅存储用户**已实际添加接入**的大模型供应商实例数组（初始为空数组 `[]`；首次启动且 `llm_vendors.json` 不存在时，若检测到仓库根目录 `.workbench.secrets.json` 存在非空 `api_key` 的 LLM 条目，自动将其迁入——并将旧 `deepseek-chat`/`deepseek-reasoner` 升级为 `deepseek-flash`、`https://api.deepseek.com/v1` 升级为 `https://api.deepseek.com`，补齐对应官方参考计价）。
2. `prompts_store.json`：持久化 `director`（编导）与 `translator`（跨语种翻译）两套版本化系统提示词列表、当前激活版本号 `active_version_id`，以及高分标杆回归样本 `benchmark_cases`。
3. `batch_sessions.json`：持久化大帖分批编导会话（突破单次 `OrchestrateRequest` 200 条上限）。

### 2.2 数据模型（JSON `snake_case`）

#### `LlmBillingConfig`（新增/更新 LLM 供应商时必填，缺失或不合法返回 `422`）
```json
{
  "currency": "CNY",
  "billing_mode": "PER_1M_TOKENS",
  "input_price_per_1m_tokens": 2.0,
  "cached_input_price_per_1m_tokens": 0.5,
  "output_price_per_1m_tokens": 8.0,
  "price_per_call": 0.0
}
```
* `currency`: `"CNY" | "USD"`
* `billing_mode`: `"PER_1M_TOKENS" | "PER_CALL"`（当 `PER_1M_TOKENS` 时 `input_price_per_1m_tokens >= 0` 且 `output_price_per_1m_tokens >= 0` 必填；当 `PER_CALL` 时 `price_per_call >= 0` 必填）。

#### `LlmInferenceParams`（API 可调推理参数）
```json
{
  "temperature": 0.2,
  "top_p": 0.95,
  "max_tokens": 2048,
  "thinking_mode": "disabled",
  "thinking_budget_tokens": 0,
  "seed": null
}
```

#### `LlmVendorInstance`（对外返回时脱敏 `api_key` 为 `has_api_key` + `masked_key_preview`）
```json
{
  "id": "llm_ds_cn_01",
  "preset_vendor_key": "deepseek",
  "display_name": "DeepSeek (CN)",
  "region": "CN-Region",
  "protocol": "openai_compatible",
  "base_url": "https://api.deepseek.com",
  "model_id": "deepseek-flash",
  "enabled": true,
  "priority": 1,
  "roles": ["selector", "translator", "verifier", "moderator"],
  "timeout_ms": 20000,
  "billing": { "...": "..." },
  "inference_params": { "...": "..." },
  "has_api_key": true,
  "masked_key_preview": "***0e2f"
}
```

### 2.3 `backend-orchestrator` HTTP 端点清单
1. **既有契约端点（保持 100% 兼容）**：
   * `GET /healthz`
   * `POST /internal/v2/plan-preview`
   * `POST /internal/v2/streams/plan`（内部优先使用当前已接入的 `llm_vendors` 与当前激活的 `director` / `translator` `system_prompt`！）
2. **厂商预设模板目录与动态供应商管理**：
   * `GET /internal/v2/catalog/llm-vendors` → `{ "presets": [{ "vendor_key": "gemini" | "deepseek" | "openai" | "qwen" | "zhipu" | "anthropic" | "custom", "display_name": "...", "default_region": "Global-Region", "protocol": "gemini_native", "default_base_url": "https://generativelanguage.googleapis.com", "models": [{ "model_id": "gemini-3.5-flash-lite", "label": "Gemini 3.5 Flash-Lite", "default_billing": { ... } }] }] }`
   * `GET /internal/v2/vendors/llm` → `{ "vendors": [LlmVendorInstance, ...] }`
   * `POST /internal/v2/vendors/llm`（新增或更新单个供应商实例；若 `id` 已存在且 `api_key` 留空则保留原密钥；强校验 `billing` 必填）→ `{ "vendor": LlmVendorInstance }`
   * `DELETE /internal/v2/vendors/llm/{vendor_id}` → `{ "deleted": true, "vendor_id": "..." }`
   * `POST /internal/v2/vendors/llm/probe`（支持传入已存 `vendor_id` **或** 新建弹窗内的未保存草稿 `{ protocol, base_url, api_key, model_id, inference_params }` 实时测连通性！）→ `{ "ok": true|false, "latency_ms": 620, "model_id": "...", "sample_reply": "OK", "usage": { "input_tokens": 12, "cached_input_tokens": 0, "output_tokens": 4, "is_estimated": false }, "estimated_cost": { "currency": "CNY", "amount": 0.000056 }, "error_detail": "" }`
   * `POST /internal/v2/vendors/resolve-linked-key`（仅供本机 `backend-bff` 同区 LLM-TTS 密钥复用调用，请求 `{ "llm_vendor_id": "...", "expected_region": "CN-Region" | "Global-Region" }`，区域不一致返回 `403 REGION_ISOLATION_MISMATCH`）→ `{ "ok": true, "api_key": "...", "base_url": "..." }`
3. **系统提示词版本库、标杆样本与对比学习进化**：
   * `GET /internal/v2/prompts` → `{ "director": { "active_version_id": "...", "protocol_suffix_readonly": "...", "versions": [{ "version_id": "...", "label": "...", "system_prompt_body": "...", "created_at_ms": 1700000000000, "source": "seed"|"manual"|"evolved", "parent_version_id": null, "change_summary": "..." }] }, "translator": { ... }, "benchmark_cases": [...] }`
   * `POST /internal/v2/prompts`（新建并可选激活新版本，或切换/回滚 `active_version_id`）：`{ "target": "director" | "translator", "action": "create" | "activate", "version_id"?: "...", "label"?: "...", "system_prompt_body"?: "...", "activate"?: true }` → 返回最新 prompts 状态。
   * `POST /internal/v2/prompts/benchmarks`（保存高分标杆脚本供防退化回归）：`{ "case_id"?: "...", "title": "...", "post_id": "...", "units": [...], "reference_script": [...], "human_score": 5, "notes": "..." }`
4. **清洗、翻译、大帖分批编导与进化分析接口**：
   * `POST /internal/v2/testing/clean`：输入 `{ "raw_items": [{ "unit_id"?: "...", "unit_kind"?: "POST_BODY"|"COMMENT", "author_id"?: "...", "is_anonymous"?: false, "parent_id"?: null, "dom_confidence"?: 1.0, "has_image"?: false, "upvotes"?: 0, "published_offset_hours"?: 0.0, "raw_text": "..." }], "tau_lineage": 0.85 }` → 输出 `{ "cleaned_units": [CanonicalUnitModel, ...], "cleaning_report": [{ "unit_id": "...", "stripped_html_or_ctrl": true, "lineage_degraded": false, "media_only_type": "NONE", "char_count_before": 120, "char_count_after": 98 }] }`。
   * `POST /internal/v2/testing/translate`：输入 `{ "region_code": "CN-Region"|"Global-Region", "vendor_id"?: "...", "source_lang": "en-US", "target_lang": "zh-CN", "items": [{ "unit_id": "...", "clean_text": "..." }], "custom_system_prompt"?: "...", "inference_params"?: {...} }` → 输出 `{ "results": [{ "unit_id": "...", "source_text": "...", "translated_text": "...", "sanity_passed": true, "guard_reason": null }], "vendor_used": "...", "latency_ms": 820, "usage": {...}, "cost": { "currency": "...", "amount": 0.0012 } }`。
   * `POST /internal/v2/director/sessions`：创建或重置分批编导会话 `{ "post_id": "...", "source_domain": "...", "detected_source_lang"?: "zh-CN", "initial_units"?: [...] }` → `{ "session": { "session_id": "dir_...", "post_id": "...", "batch_count": 1, "total_units": 45, "covered_topics": [], "units": [...] } }`（内部自动清洗缺省 `text_sha256` 并按 `unit_id` 去重合并，总容量可支持 `>= 2000` 条评论）。
   * `GET /internal/v2/director/sessions` & `GET /internal/v2/director/sessions/{session_id}`
   * `POST /internal/v2/director/sessions/{session_id}/batches`：追加新一批评论 `{ "raw_items": [...], "tau_lineage": 0.85 }` → 返回合并后的 `session` 摘要与新增条数。
   * `POST /internal/v2/director/sessions/{session_id}/generate-script`：执行受控分阶段编导生成完整**结构化朗读脚本**！
     - 请求：`{ "region_code": "CN-Region"|"Global-Region", "vendor_id"?: "...", "target_lang": "zh-CN", "passthrough_langs": ["zh-CN"], "per_post_override": "AUTO", "director_prefs": { "mode": "ROUNDTABLE", "density_tier": "STANDARD", "op_must_read": true, "pitfall_boost": true, "filter_low_info": true }, "prompt_version_id"?: "...", "system_prompt_override"?: "...", "inference_params_override"?: {...} }`
     - 响应：
       ```json
       {
         "script_id": "scr_...",
         "session_id": "dir_...",
         "detected_source_lang": "zh-CN",
         "effective_target_lang": "zh-CN",
         "need_translation": false,
         "override_rejected_reason": null,
         "llm_vendor_used": "llm_ds_cn_01",
         "fallback_to_offline": false,
         "fallback_reason": null,
         "prompt_version_id": "v_01",
         "latency_ms": 940,
         "usage": { "input_tokens": 680, "cached_input_tokens": 0, "output_tokens": 210, "is_estimated": false },
         "cost": { "currency": "CNY", "amount": 0.00304 },
         "guard_metrics": { ... },
         "lines": [
           {
             "line_seq": 1,
             "utterance_id": "utt_01",
             "chapter_id": "ch_01",
             "chapter_title": "主帖核心背景",
             "utterance_kind": "HOST_TRANSITION",
             "unit_id": "",
             "author_id": "host_primary",
             "is_op": false,
             "voice_slot": "HOST_PRIMARY",
             "emotion": "NEUTRAL",
             "pause_before_ms": 350,
             "display_text": "接下来一起收听这篇帖子的核心内容。",
             "source_clean_text": "",
             "text_sha256": "",
             "editable_text": true
           },
           {
             "line_seq": 2,
             "utterance_id": "utt_02",
             "chapter_id": "ch_01",
             "chapter_title": "主帖核心背景",
             "utterance_kind": "SAME_LANG_VERBATIM",
             "unit_id": "u_post_main",
             "author_id": "op_01",
             "is_op": true,
             "voice_slot": "OP_DEDICATED",
             "emotion": "NEUTRAL",
             "pause_before_ms": 550,
             "display_text": "（原封不动回填的原帖/评论 clean_text）",
             "source_clean_text": "（原帖/评论 clean_text）",
             "text_sha256": "64位小写hex",
             "editable_text": false
           }
         ]
       }
       ```
       * **硬性不变量**：当 `utterance_kind == "SAME_LANG_VERBATIM"` 时，`display_text` 必须逐字等于原始单元 `clean_text`，`text_sha256` 严格等于原始指纹，且 `editable_text` 为 `false`！当 `utterance_kind` 为 `"HOST_TRANSITION"` 或 `"CROSS_LANG_TRANSLATED"` 时，`editable_text` 为 `true`。若云端 LLM 解析失败触发离线降级，`fallback_to_offline` 必须显式置为 `true` 并填充 `fallback_reason`（严禁静默伪装成功）。
   * `POST /internal/v2/director/evolve-prompt`（回送人工评价与修订稿，执行对比分析学习进化）：
     - 请求：`{ "region_code": "CN-Region"|"Global-Region", "vendor_id"?: "...", "current_system_prompt": "...", "current_inference_params": {...}, "original_lines": [...], "revised_lines": [...], "human_score": 3, "critique_notes": "..." }`
     - 响应：`{ "analysis_summary": "差异归因总结...", "detected_deltas": ["剔除了冗余评论 u_cmt_3", "补充了反转过渡词", "..."], "candidate_system_prompt": "进化后的新版系统提示词全文...", "recommended_inference_params": { "temperature": 0.15, ... }, "vendor_used": "...", "latency_ms": 1200, "usage": {...}, "cost": {...} }`（注意：若再次校验发现 `revised_lines` 中有人篡改了 `SAME_LANG_VERBATIM` 的 `display_text`，返回 `422 VERBATIM_TEXT_IMMUTABLE`！）。

---

## 3. `backend-bff` 接口与持久化契约 (`127.0.0.1:8787`)

### 3.1 持久化文件与缓存目录（位于 `PCR_BFF_DATA_DIR`）
1. `users.json`（权限 `0600`）：注册用户表（PBKDF2-SHA256 随机盐迭代哈希存储密码，**严禁落盘明文密码**）。
   * **启动预置默认台架账号**：若不存在邮箱 `test_bench@gmail.com`，自动创建：
     - `account_id`: `"usr_test_bench"`
     - `email`: `"test_bench@gmail.com"`
     - `username`: `"Test Bench"`
     - 初始密码：`"test123456"`（哈希存储）
     - `home_region`: `"Global-Region"`
     - `subscription_tier`: `"PRO"`
2. `quota_ledger.json`：持久化各 `account_id` 的 `remaining_quota_ms`、`daily_date_key`、`daily_calls_used` 与计费回执。
3. `tts_vendors.json`（权限 `0600`）：用户已实际添加接入的 TTS 供应商实例（显式带 `vendor_category: "NEURAL_TTS" | "LLM_TTS"` 与 `billing` 计价配置）。
4. `routing_policy.json`：主备路由策略、超时对冲阈值 `t_hedge_ms`、汇率 `usd_to_cny_rate`（默认 `7.20`）、并发测试单轮预算熔断上限 `max_run_budget_cny`（默认 `5.0`）。
5. `public-audio-cache/`：生产同构 `PUBLIC` 域磁盘持久化音频缓存目录（`index.json` + `<cacheKey>.audio` 二进制切片），带进程内 **Singleflight 并发防击穿合并锁**！`PRIVATE` 域严格驻留内存 `AES-256-GCM` 隔离区，绝不写入 `public-audio-cache/`！

### 3.2 用户认证、多用户管理与 iOS 业务设置接口
1. `POST /v2/auth/register`
   * 请求：`{ "email": "alice@example.com", "username": "Alice", "password": "test123456", "home_region": "CN-Region" | "Global-Region", "subscription_tier": "FREE" | "PLUS" | "PRO" }`
   * 响应（`201`，邮箱重复返 `409 EMAIL_ALREADY_REGISTERED`）：
     `{ "user": UserAccountPublicView, "session": { "access_token": "...", "home_region": "...", "hmac_signing_key": "..." } }`
2. `POST /v2/auth/login`
   * 请求：`{ "email": "test_bench@gmail.com", "password": "test123456" }`（密码错误返 `401 INVALID_CREDENTIALS`）
   * 响应：`{ "user": UserAccountPublicView, "session": { "access_token": "...", "home_region": "...", "hmac_signing_key": "..." } }`
3. `POST /v2/ops/users/batch-seed`（快速批量创建多个测试用户，初始密码统一 `test123456`）：
   * 请求：`{ "users": [{ "email": "...", "username": "...", "home_region": "...", "subscription_tier": "..." }] }`
4. `GET /v2/ops/users`
   * 返回全部注册用户列表（含实时 `remaining_quota_ms`、`daily_calls_used`、`daily_limit`、`ios_prefs`、`mounted_task`）及每个用户的有效测试会话凭证（方便台架在各业务模块切换执行账号及勾选多用户并发请求）。
5. `PATCH /v2/ops/users/:accountId`
   * 支持更新用户的：`subscription_tier`、`ios_prefs`（全量映射 iOS 端与后端相关设置：`language_prefs: { target_lang, passthrough_langs, per_post_override }`、`director_prefs: { mode, density_tier, op_must_read, pitfall_boost, filter_low_info }`、`default_cache_domain: "PUBLIC"|"PRIVATE"`、`video_chapter: { has_video, video_chapter_mode, detected_audio_lang }`、`tau_lineage`、`c_batch_comments`、`resume_cursor`）、`mounted_task`（并发测试挂载业务配置）、以及测试辅助调节项 `set_remaining_quota_ms` / `reset_daily_calls`。
6. 正式线上客户端接口保持 100% 原生运行（按请求头 `X-Region-Code` 自动路由对应区域安全上下文，使单端口网关即可同时验证 `CN-Region` 与 `Global-Region` 令牌及跨区 `403 REGION_TOKEN_MISMATCH` 拦截！）：
   * `POST /v2/streams/orchestrate`（SSE 流：在 `utterance_ready` 中 `audio_descriptor.stream_url` 指向当前 BFF `/v2/streams/audio/public/:cacheKey` 或 `/v2/streams/audio/private/:taskId/:uttId`）
   * `POST /v2/streams/:ephemeralTaskId/complete`
   * `GET /v2/streams/audio/public/:cacheKey`（自动嗅探 RIFF WAV 返回 `Content-Type: audio/wav` 或 MP3 返回 `audio/mpeg`）
   * `GET /v2/streams/audio/private/:ephemeralTaskId/:utteranceId`
   * `DELETE /v2/account/erasure`（擦除账本、会话与私有切片，并同步更新用户状态）

### 3.3 TTS 供应商管理、脚本合成、缓存状态与路由降本接口
1. **TTS 模板目录与动态实例管理**：
   * `GET /v2/ops/catalog/tts-vendors` → `{ "presets": [...], "macos_native": { "available": true, "total_voices": 184, "featured_voices": [...] } }`（预设显式区分 `vendor_category: "NEURAL_TTS"`：火山引擎、MiniMax、OpenAI Speech、ElevenLabs；`vendor_category: "LLM_TTS"`：DeepSeek Native TTS、Google Gemini 3.8 TTS；以及 `"custom"`）。
   * `GET /v2/ops/vendors/tts` → `{ "vendors": [TtsVendorInstance, ...], "macos_native": {...}, "public_cache_stats": { "entry_count": 0, "total_bytes": 0, "hit_count": 0, "miss_count": 0, "hit_rate_pct": 0 } }`
   * `POST /v2/ops/vendors/tts`（新增或更新 TTS 供应商实例，含 `vendor_category`、`billing: { currency, billing_mode: "PER_10K_CHARS"|"PER_MINUTE_AUDIO"|"PER_1M_TOKENS", price_rate }`、可选 `linked_llm_vendor_id`）
   * `DELETE /v2/ops/vendors/tts/:vendorId`
   * `POST /v2/ops/vendors/tts/audition`（支持未保存草稿或已存 `vendor_id` 或 `"macos"` 选定 `voice_id` 试听；支持指定 `cache_domain: "PUBLIC"|"PRIVATE"`，走真实双域缓存并仅在命中时返回 `"cache_hit": true`！）
2. **朗读脚本整篇/单句合成接口（要求携带所选执行用户的真实 Bearer + `X-Payload-HMAC` 签名头！）**：
   * `POST /v2/ops/tts/synthesize-script`
   * 请求：`{ "post_id": "...", "source_domain": "...", "client_cache_domain": "PUBLIC"|"PRIVATE", "target_lang": "zh-CN", "tts_mode": "auto_route"|"vendor"|"macos", "vendor_id"?: "...", "voice_override"?: "...", "lines": [ScriptLine, ...] }`
   * 行为：按所选登录用户执行配额预检（`402` / `429`）→ 解析有效缓存域（非公开白名单或请求为 `PRIVATE` 则强制 `PRIVATE`）→ 逐句经 `PUBLIC`（含 Singleflight 防击穿合并与磁盘落盘）或 `PRIVATE`（内存 `AES-256-GCM`）合成并实时扣减该用户 `remaining_quota_ms`（中途归零时触发 `quota_exhausted_handover` 返回剩余未合成行供端侧接力！）→ 计算精确成本与缓存节省金额！
   * 响应：
     ```json
     {
       "ephemeral_task_id": "tsk_...",
       "effective_cache_domain": "PUBLIC",
       "slices": [
         {
           "line_seq": 1,
           "utterance_id": "utt_01",
           "chapter_title": "...",
           "utterance_kind": "HOST_TRANSITION",
           "voice_slot": "HOST_PRIMARY",
           "voice_used": "stella",
           "provider_used": "deepseek-tts-cn",
           "emotion": "NEUTRAL",
           "pause_before_ms": 350,
           "display_text": "...",
           "audio_url": "/v2/streams/audio/public/pub_aud_v24_...",
           "duration_ms": 3200,
           "tts_latency_ms": 15,
           "audio_sha256": "...",
           "cache_hit": true,
           "cost_cny": 0.0,
           "saved_cost_cny": 0.012
         }
       ],
       "handover": null,
       "billing_summary": {
         "currency_display": "CNY",
         "usd_to_cny_rate": 7.2,
         "synthesized_cost_cny": 0.048,
         "cache_saved_cost_cny": 0.024,
         "cache_hit_count": 2,
         "total_slices": 6,
         "billed_duration_ms": 18400,
         "remaining_quota_ms": 143981600
       }
     }
     ```
     * **前端展示铁律**：仅当 `slice.cache_hit === true` 时渲染「缓存命中」徽标；`cache_hit === false` 时不渲染任何“未命中/新合成”标签。
3. **路由降本配置与并发统计接口**：
   * `GET /v2/ops/routing/config` & `PUT /v2/ops/routing/config`（读写 `t_hedge_ms`、`usd_to_cny_rate`、`max_run_budget_cny`、`free_tier_prefer_macos_offline`、公开域名白名单等）
   * `POST /v2/ops/routing/simulate`（给定区域、档位、字数/切片数、预期缓存命中率，输出各候选供应商路由链与单帖/万帖成本对比表）
   * `DELETE /v2/ops/cache/public`（支持测试时手动清空 `PUBLIC` 音频缓存或查看缓存统计）
4. **编排服务运维代理转发（使纯前端只需连接 BFF 网关）**：
   * `ALL /v2/ops/orchestrator/*` → 由 `backend-bff` 原样转发至 `${PCR_ORCHESTRATOR_URL}/internal/v2/*`（例如前端请求 `GET /v2/ops/orchestrator/vendors/llm` 即转发至 `http://127.0.0.1:8788/internal/v2/vendors/llm`）。

---

## 4. 静态检查与单测门禁硬约束（必读防踩坑）
1. **`backend-bff` 单测断言器限制**：`scripts/harness/verify-anti-false-green.mjs` 使用内置轻量 Vitest shim 运行 `backend-bff/tests/*.test.ts`，仅支持 `describe`、`it`、`expect(...).toBe / toEqual / toStrictEqual / toMatchObject / toContain / toMatch / toBeDefined / toBeUndefined / toBeNull / toBeTruthy / toBeFalsy / toBeGreaterThan / toBeGreaterThanOrEqual / toBeLessThan / toBeLessThanOrEqual / toThrow / rejects.toThrow`（支持 `.not`）。**严禁**在 `backend-bff/tests/` 中使用 `vi.fn()`、`beforeEach`、`afterEach`、`toHaveLength`、`toBeCloseTo`！且 `domain/`、`pipeline/`、`adapters/cloud/` 函数覆盖率须 `>= 90%`、块覆盖率 `>= 78%`。
2. **`backend-orchestrator` 复杂度与覆盖率限制**：Ruff 强制 `max-complexity = 10`、行宽 `<= 100`，Mypy `strict = true`，且每个 `src/orchestrator/*.py` 文件语句覆盖率须 `>= 75%`、整体 `>= 88%`。
3. **物理量纲后缀与禁用词**：所有时间、字节、响度字段/变量必须带 `Ms`/`_ms`、`Sec`/`_sec`、`Bytes`/`_bytes`、`Lufs`/`_lufs`、`Dbtp`/`_dbtp` 后缀；全仓非测试源码严禁出现“点赞数、收藏数、浏览量、一楼、二楼、层主、推荐广场、发现热榜”。


---

## 5. v4.0 产品研发测试管理平台扩展契约（Dashboard · 测试报告中心 · 红线套件 · 信息架构降噪）

### 5.1 持久化测试运行报告库（`backend-bff/.runtime-data/test-reports/runs.json`）
* **文件权限与容量**：权限强制 `0600`，按 `created_at_ms` 倒序保留最近 `200` 条记录。
* **绝对脱敏红线**：`runs.json` 严禁落盘任何明文 `api_key`、密码、Cookie、会话令牌或原帖/评论自然语言正文（`raw_text`、`clean_text`、`display_text`）；仅允许持久化结构化度量值、哈希摘要、账号/供应商/样本 ID 与门禁结论。
* **封闭枚举定义**：
  * `TestRunKind`: `"QUALITY_PIPELINE" | "CONCURRENCY_LOAD" | "SECURITY_REDLINES" | "COST_SIMULATION" | "BASELINE_SUITE"`
  * `GateVerdict`: `"PASS" | "WARN" | "FAIL"`
  * `TestDimensionKey`: `"FUNCTIONAL" | "AI_ACOUSTIC_QUALITY" | "SECURITY_REDLINES" | "CONCURRENCY_CACHE" | "FINOPS_COST"`
* **`TestRunRecord` JSON 结构（物理量纲后缀强制对齐）**：
  ```json
  {
    "run_id": "run_1700000000000_a1b2c3",
    "created_at_ms": 1700000000000,
    "run_kind": "BASELINE_SUITE",
    "title": "全栈基线回归验收套件",
    "actor_account_id": "usr_test_bench",
    "region_code": "Global-Region",
    "subscription_tier": "PRO",
    "post_id": "pub_espresso_maintenance_01",
    "vendor_summary": {
      "llm_vendor_id": "llm_ds_cn_01",
      "tts_vendor_id": "macos-say",
      "prompt_version_id": "v_seed_01"
    },
    "gate_status": "PASS",
    "summary_note": "功能、安全红线、缓存命中与单帖成本门禁全部通过",
    "gate_checks": [
      {
        "dimension": "SECURITY_REDLINES",
        "check_id": "private_cache_cross_account_403",
        "label": "PRIVATE 私有切片跨账号越权访问 403 阻断",
        "status": "PASS",
        "observed": "HTTP 403 PRIVATE_CACHE_FORBIDDEN",
        "threshold": "HTTP 403"
      }
    ],
    "metrics": {
      "total_requests": 8,
      "success_rate_pct": 100,
      "p50_latency_ms": 85,
      "p95_latency_ms": 210,
      "p99_latency_ms": 245,
      "rps": 18.4,
      "cache_hit_rate_pct": 50.0,
      "singleflight_saved_requests": 2,
      "sanity_pass_rate_pct": 100,
      "quality_score": 4.8,
      "acoustic_score": 4.8,
      "llm_cost_cny": 0.0024,
      "tts_cost_cny": 0.012,
      "total_net_cost_cny": 0.0144,
      "cache_saved_cost_cny": 0.012,
      "usd_to_cny_rate": 7.2,
      "estimated_single_post_cost_cny": 0.0144
    }
  }
  ```

### 5.2 `backend-bff` 新增报告管理、统计聚合与自动化验收接口
1. `GET /v2/ops/reports/runs`（可选 `?kind=<TestRunKind>&limit=<number>`）
   * 返回 `{ "runs": [TestRunRecord, ...] }`（按 `created_at_ms` 倒序）。
2. `POST /v2/ops/reports/runs`
   * 接收并校验工作台客户端测试完成后上报的结构化运行快照（自动补齐缺省 `run_id` / `created_at_ms`，严格使用白名单 Schema 剥离未知字段），写入 `runs.json` 并返回 `201` `{ "run": TestRunRecord }`；非法载荷返回 `400 INVALID_REPORT_RUN_PAYLOAD`。
3. `DELETE /v2/ops/reports/runs/:runId` & `DELETE /v2/ops/reports/runs`
   * 删除单条测试报告（不存在返回 `404 REPORT_RUN_NOT_FOUND`）或清空全部历史测试报告 `{ "cleared_count": 0 }`。
4. `GET /v2/ops/reports/dashboard`
   * 聚合真实持久化报告与当前网关资源快照，返回：
     * `has_real_runs`: `boolean`（当无历史运行记录时为 `false`，且下方全部图表序列必须为空数组 `[]`，**严禁硬编码伪造演示数据**）
     * `kpis`: `{ total_runs, pass_runs, warn_runs, fail_runs, gate_pass_rate_pct, latest_redline_status, latest_p95_latency_ms, avg_cache_hit_rate_pct, cumulative_net_cost_cny, cumulative_saved_cost_cny, usd_to_cny_rate, registered_users_count, public_cache_entries, public_cache_bytes }`
     * `latency_trend_series`: 按时间正序排列的 `{ run_id, label, created_at_ms, run_kind, p50_latency_ms, p95_latency_ms, p99_latency_ms }[]`
     * `cost_breakdown_series`: 按时间正序排列的 `{ run_id, label, created_at_ms, llm_cost_cny, tts_cost_cny, cache_saved_cost_cny }[]`
     * `dimension_health_series`: 覆盖五大维度的 `{ dimension, label, pass_count, warn_count, fail_count, pass_rate_pct }[]`
     * `vendor_comparison_rows`: 基于真实运行分组统计的 `{ vendor_key, vendor_type, sample_runs, avg_p95_latency_ms, avg_success_rate_pct, avg_single_post_cost_cny }[]`
5. `POST /v2/ops/testing/redlines-run`
   * 在服务端真实执行安全与合规红线验收套件并持久化一条 `SECURITY_REDLINES` 报告，返回 `{ "run": TestRunRecord }`，至少覆盖：
     * `private_cache_cross_account_403`（`PRIVATE` 切片跨账号读取 `403` 拦截与即时销毁）
     * `region_token_isolation_403`（跨区令牌与区域头不匹配 `403` 拦截）
     * `same_lang_verbatim_tamper_422`（篡改 `SAME_LANG_VERBATIM` 正文触发 `422` 阻断与 SHA-256 指纹锁）
     * `low_quota_handover_guard`（低配额会话精确触发 `quota_exhausted_handover` 零超支）
     * `gdpr_account_erasure_zero_residue`（临时沙箱账号擦除后私有切片 `404` 且配额清零无残留）
6. `POST /v2/ops/testing/baseline-suite`
   * 一键执行全栈基线回归（真实触发冷启动合成 + 二次 `PUBLIC` 缓存命中复核 + Singleflight 并发合并验证 + 红线套件 + 路由成本仿真），持久化生成的 `TestRunRecord` 列表并返回 `{ "suite_runs": [TestRunRecord, ...], "primary_run": TestRunRecord }`。

### 5.3 `tools/workbench/web` 信息架构与防退化不变量契约
1. **三级分组导航与单屏单一主任务**：
   * `WorkbenchNavKey`: `"dashboard" | "reports" | "quality" | "concurrency" | "accounts" | "infra"`（默认 `"dashboard"`；URL `?tab=director` 或 `?tab=tts` 自动归一映射至 `"quality"`，`?tab=routing` 映射至 `"concurrency"`）。
   * **概览与决策**：`Dashboard`（KPI 卡片 + 基于真实数据的 SVG 延迟分位折线图/SLO 参考线、成本与缓存节省堆叠柱状图、多维门禁健康分布图、供应商实测对比表；空状态提供一键触发基线回归套件按钮）与 `测试报告中心`（持久化运行记录筛选、`研发验收报告` / `经营预算报告` 双视角切换、月度用户规模算力毛利测算器、跨次运行 Diff 对比、Markdown/JSON 导出）。
   * **核心测试执行**：`播客质量与声学调优`（顶部三步分段切换：`样本与清洗译制` / `脚本编导与进化` / `语音合成与声学波形`，折叠次要调优抽屉）与 `并发压测与红线验证`（顶部分段切换：`多用户并发压测` / `安全与合规红线套件` / `路由策略与降本仿真`）。
   * **测试资源管理**：`用户注册管理`（左列账号主表 + 弹窗式注册/登录/批量造号，右列选中账号的分段 iOS 偏好与擦除面板）与 `基础设施管理`（顶部分段切换：`大模型 LLM` / `神经语音 NEURAL_TTS` / `原生语音 LLM_TTS` / `本机底座与缓存池`）。
2. **顶栏收敛与既有静态契约兼容**：
   * 移除各子页面重复的 `ExecutionAccountBar`，将全局执行账号切换与「同步账本」整合至顶栏工具条。
   * 必须 100% 保留 `eval/verify_workbench_v3_mainline.mjs` 所校验的组件文件路径与精确源码片段不变量（`tts-studio-view.tsx`、`tts-vendor-dialog.tsx`、`macos-and-cache-panel.tsx`、`infra-config-view.tsx`、`script-line-editor.tsx`、`waveform-player.tsx` 及 `lib/*` 导出签名）。
