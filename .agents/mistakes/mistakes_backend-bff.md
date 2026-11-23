# `backend-bff` 角色错题记录 (`mistakes_backend-bff.md`)

| pattern_id | 发生阶段 | 根因分析 | 修复与预防措施 |
| :--- | :--- | :--- | :--- |
| `BIOME_COGNITIVE_COMPLEXITY` | 本地持久化适配器自检 (`pnpm run lint`) | `persistent-tts-store.ts`、`macos-say-tts.ts`、`disk-dual-domain-cache.ts` 与 `persistent-quota-ledger.ts` 中磁盘 JSON 加载与表单默认值合并分支集中写在同一方法内，认知复杂度达 `13..16`（上限 `12`）。 | 将子块解析（如 `loadAccountsSection`、`loadReceiptsSection`、`buildPersistedRecord`、`scanWavByteRateAndDataBytes`）拆分为职责单一的小型私有辅助函数，单函数复杂度控制在 `<= 10`。 |
| `CACHE_HIT_VOICE_META_FALLBACK` | 浏览器端到端验收打回 (`#42`) | `script-synthesis.ts` 在 `PUBLIC` 缓存查询前以 `voice_slot`（如 `HOST_PRIMARY`）作为 `resolvedVoice` 初值，仅在 `getOrSynthesizePublicSlice` 未命中的合成闭包内赋值为真实音色名（如 `stella` / `Eddy`），导致缓存命中或并发等待者返回槽位代号而非真实音色名。 | 在缓存键计算前先经 `executor.resolveVoiceId(...)` 解析出实际目标音色名，并在 `public-audio-cache/index.json` 持久化 `voice_used` 与 `provider_used` 元数据，确保冷合成、Singleflight 合并与跨重启缓存命中均返回真实音色名。 |
| `BIOME_COGNITIVE_COMPLEXITY` | `M-BFF-04` 单测与 Schema 转换编写 (`make lint-bff`) | Biome 将每个空值合并运算符（`??`）与可选链（`?.`）均计入认知复杂度，`TestRunMetricsInputSchema.transform` 连续 17 个 `??` 达 `17`，单测 `buildOnlineOrchestratorFetchMock` 多路由加可选链达 `13`（上限 `12`）。 | 提取无分支纯函数 `metricOrDefault` / `intMetricOrDefault` 统一处理数值缺省回退，并将 Mock 路由体校验拆分为独立函数 `handleMockEvolvePromptRequest`，确保源码与单测全文件认知复杂度 `<= 10`。 |
