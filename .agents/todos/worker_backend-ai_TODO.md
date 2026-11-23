# `backend-ai` 子任务追踪清单 (`worker_backend-ai_TODO.md`)

> **运行环境与进度快照**
> * **所属角色**：`backend-ai` (`@ai-v3`)
> * **工作区模式**：`inherit`（未在仓库根目录创建 `.swarm_role`；全部变更严格限定于 `backend-orchestrator/`、本文件及 `.agents/mistakes/mistakes_backend-ai.md`）
> * **端口纪律**：全部自测采用 `TestClient`、`httpx.MockTransport` 及随机空闲端口 `127.0.0.1:0`（`finally` 销毁）+ `tmp_path`，确认常驻端口 `8788` 空闲未占用
> * **当前阶段**：`M-AI-01`、`M-AI-02`、`M-AI-03` 全部子任务开发与门禁验证通过（`make lint-redlines && make lint-ai && make test-ai` 退出码 `0`，语句覆盖率聚合 `91.8%+`、全模块 `>= 83%`），已进入 `[ready-for-review]`

---

## M-AI-01：独立常驻 HTTP 服务入口与动态大模型供应商持久化

- [x] **M-AI-01.1**：集成 `uvicorn>=0.34.0` 并实现 `src/orchestrator/server.py`（支持 `python -m orchestrator.server` 读取 `PCR_ORCHESTRATOR_HOST`、`PCR_ORCHESTRATOR_PORT`、`PCR_ORCHESTRATOR_DATA_DIR`、`PCR_LEGACY_SECRETS_PATH`） — **证据**：`backend-orchestrator/pyproject.toml`, `backend-orchestrator/src/orchestrator/server.py` | 通过用例：`tests/test_workbench_v3_vendors_and_server.py::test_server_settings_env_resolution_and_runner_invocation`, `tests/test_workbench_v3_vendors_and_server.py::test_real_uvicorn_daemon_ephemeral_port_boot_and_restart_persistence`
- [x] **M-AI-01.2**：实现 `LlmBillingConfig`（强制校验 `PER_1M_TOKENS` / `PER_CALL` 必填非负单价，缺失或非法返 `422`）、`LlmInferenceParams`、`LlmUsageMetrics` 与厂商预设目录 `GET /internal/v2/catalog/llm-vendors` — **证据**：`backend-orchestrator/src/orchestrator/workbench_models.py`, `backend-orchestrator/src/orchestrator/vendor_catalog.py` | 通过用例：`tests/test_workbench_v3_vendors_and_server.py::test_vendor_catalog_mandatory_billing_crud_and_region_isolated_key_resolve`
- [x] **M-AI-01.3**：实现 `llm_vendors.json`（`0600` 权限落盘）及首次启动从 `.workbench.secrets.json` 迁移非空 `api_key` 供应商（升级 `deepseek-flash` 与 `https://api.deepseek.com` 并补齐参考计价），提供 `GET/POST/DELETE /internal/v2/vendors/llm` 脱敏增删改查 — **证据**：`backend-orchestrator/src/orchestrator/runtime_store.py`, `backend-orchestrator/src/orchestrator/vendor_catalog.py`, `backend-orchestrator/src/orchestrator/app.py` | 通过用例：`tests/test_workbench_v3_vendors_and_server.py::test_legacy_secrets_migration_and_0600_persistence`, `tests/test_workbench_v3_vendors_and_server.py::test_vendor_catalog_mandatory_billing_crud_and_region_isolated_key_resolve`
- [x] **M-AI-01.4**：升级 `cloud_adapters.py` 支持透传 `LlmInferenceParams` 并采集三大协议真实 Token `usage` 与成本测算；实现 `POST /internal/v2/vendors/llm/probe`（支持已存 `vendor_id` 或未保存草稿）与 `POST /internal/v2/vendors/resolve-linked-key`（跨区请求返 `403 REGION_ISOLATION_MISMATCH`） — **证据**：`backend-orchestrator/src/orchestrator/cloud_adapters.py`, `backend-orchestrator/src/orchestrator/app.py` | 通过用例：`tests/test_workbench_v3_vendors_and_server.py::test_probe_saved_and_unsaved_drafts_with_usage_cost_and_inference_params`, `tests/test_workbench_v3_vendors_and_server.py::test_vendor_catalog_mandatory_billing_crud_and_region_isolated_key_resolve`

---

## M-AI-02：清洗测试、跨语种翻译测试与大帖分批增量编导会话引擎

- [x] **M-AI-02.1**：实现确定性清洗器与 `POST /internal/v2/testing/clean`（HTML/转义 SSML/控制字符/零宽字符/Bidi 剥离、`tau_lineage` 降级、纯图 `MEDIA_NOTICE` 识别、精确 `sha256_hex(f"{unit_id}||{author_id}||{clean_text}")` 与 `cleaning_report`） — **证据**：`backend-orchestrator/src/orchestrator/cleaning.py`, `backend-orchestrator/src/orchestrator/app.py` | 通过用例：`tests/test_workbench_v3_director_and_prompts.py::test_testing_clean_html_ctrl_bidi_lineage_media_and_sha256`
- [x] **M-AI-02.2**：实现跨语种翻译测试接口 `POST /internal/v2/testing/translate`（支持区域隔离选商、自定义或激活翻译提示词、推理参数覆盖、Gate C + 区域合规校验、真实 `usage` 与成本核算） — **证据**：`backend-orchestrator/src/orchestrator/director_engine.py`, `backend-orchestrator/src/orchestrator/app.py` | 通过用例：`tests/test_workbench_v3_director_and_prompts.py::test_testing_translate_cloud_sanity_region_isolation_and_offline`
- [x] **M-AI-02.3**：实现有状态大帖分批编导会话 `batch_sessions.json` 及 `POST/GET /internal/v2/director/sessions`、`POST /internal/v2/director/sessions/{session_id}/batches`（自动清洗补齐 `text_sha256`、按 `unit_id` 去重合并、支持累计突破 200 条评论） — **证据**：`backend-orchestrator/src/orchestrator/runtime_store.py`, `backend-orchestrator/src/orchestrator/cleaning.py` | 通过用例：`tests/test_workbench_v3_director_and_prompts.py::test_multi_batch_session_over_200_comments_verbatim_lock_and_cloud_streams_plan`
- [x] **M-AI-02.4**：实现 `POST /internal/v2/director/sessions/{session_id}/generate-script`（分批全量重排、防相邻撞音 `VoiceSlot` 分配、严格保证 `SAME_LANG_VERBATIM` 零篡改 `editable_text: false`、离线降级显式标记 `fallback_to_offline: true` + `fallback_reason`）并联动 `/internal/v2/streams/plan` 消费当前持久化 `llm_vendors` 与激活 `prompts_store` — **证据**：`backend-orchestrator/src/orchestrator/director_engine.py`, `backend-orchestrator/src/orchestrator/app.py` | 通过用例：`tests/test_workbench_v3_director_and_prompts.py::test_multi_batch_session_over_200_comments_verbatim_lock_and_cloud_streams_plan`, `tests/test_workbench_v3_director_and_prompts.py::test_cross_lang_script_cloud_failure_explicit_fallback_and_cn_main_block`

---

## M-AI-03：编导与翻译 `system_prompt` 版本库、标杆样本与人工修订对比进化

- [x] **M-AI-03.1**：实现 `prompts_store.json` 持久化（内置高质量 `director` 与 `translator` 初始种子 `system_prompt` 及只读协议安全尾注 `protocol_suffix_readonly`），支持 `GET/POST /internal/v2/prompts`（新建、激活、一键回滚）与 `POST /internal/v2/prompts/benchmarks` — **证据**：`backend-orchestrator/src/orchestrator/runtime_store.py`, `backend-orchestrator/src/orchestrator/app.py` | 通过用例：`tests/test_workbench_v3_director_and_prompts.py::test_prompts_versioning_rollback_benchmarks_and_evolve_prompt_422_guard`
- [x] **M-AI-03.2**：实现人工修订对比进化接口 `POST /internal/v2/director/evolve-prompt`（4 重防线拦截篡改 `SAME_LANG_VERBATIM` 正文并返回 `422 VERBATIM_TEXT_IMMUTABLE`；输出 `analysis_summary`、`detected_deltas`、`candidate_system_prompt` 与 `recommended_inference_params`） — **证据**：`backend-orchestrator/src/orchestrator/director_engine.py`, `backend-orchestrator/src/orchestrator/app.py` | 通过用例：`tests/test_workbench_v3_director_and_prompts.py::test_prompts_versioning_rollback_benchmarks_and_evolve_prompt_422_guard`
- [x] **M-AI-03.3**：补齐高覆盖率确定性单测与持久化重启恢复测试，跑通 `make lint-redlines && make lint-ai && make test-ai` 全量门禁退出码 `0` — **证据**：`backend-orchestrator/tests/test_workbench_v3_vendors_and_server.py`, `backend-orchestrator/tests/test_workbench_v3_director_and_prompts.py` | 通过门禁：`make lint-redlines && make lint-ai && make test-ai` (`exit=0`, `296 passed`)
