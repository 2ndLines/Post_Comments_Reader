# Post&Comments Reader — 全局 AI 研发与协作规则

## 1. 权威事实源优先级
1. 跨端结构化契约：`contracts/` 与 `ios/SharedKit/Protocols/`
2. 系统与需求规格：`docs/sdd.md`（SDD v2.6.0）与 `docs/prd.md`（PRD v2.5.0）
3. 工程实施总纲：`docs/master_development_plan.md`（v1.3.0）
* 警告：`prototype/` 下历史文件尚未经新版评审确认，包含已废弃要素，严禁作为代码开发依据。

## 2. 绝对排他禁区（触碰即阻断合入）
* **禁止截图与 OCR**：严禁引入任何本地截图上传、`Vision` 文字识别（如 `VNRecognizeTextRequest`）或截图缓存目录。
* **禁止修改原帖与评论语义**：严禁建设针对原帖或评论正文的个人隐私掩码/脱敏替换逻辑；同语种免译路径（`SAME_LANG_VERBATIM`）严禁由大模型输出或改写任何原帖与评论正文。
* **禁止自由文本提示词**：导播偏好仅允许封闭枚举与布尔开关，严禁在任何接口、数据表或界面引入自由文本 Prompt 字段。
* **禁止推荐流与平台虚荣指标文案**：严禁构建推荐/热榜模块；界面与生成台词严禁出现“点赞数、收藏数、浏览量、一楼、二楼、层主”等字样。
* **禁止第三方凭证出端或明文日志**：第三方平台登录 Cookie 严禁离开客户端本机安全存储；全栈任何日志、异常堆栈与监控指标严禁记录原帖/评论正文、原始外链或用户真实身份与 Cookie。

## 3. 跨端命名与物理量纲后缀强制契约
* 全栈实体与枚举严格复用 `contracts/` 同名术语（如 `CanonicalPost`、`CanonicalUnit`、`DirectorPrefs`、`EmotionTag`、`CacheDomain`），禁止自造同义异名类型。
* JSON 载荷与数据库列名统一使用 `snake_case`；Swift 与 TypeScript 属性使用 `camelCase`，Python 属性使用 `snake_case`。
* **物理量纲强制后缀**：凡表示时间、容量、偏移、响度的字段、变量与参数，末尾必须显式携带单位后缀（`Ms` / `_ms`、`Sec` / `_sec`、`Hours` / `_hours`、`Bytes` / `_bytes`、`Lufs` / `_lufs`、`Dbtp` / `_dbtp`），严禁出现无单位裸名（如模糊的 `duration` 或 `timeout`）。

## 4. 目录独占写权限与 Swarm 协作纪律
* 业务编写者仅允许修改 `.agents/specs/task_manifest.json` 授予本角色的白名单目录；`contracts/`、`ios/SharedKit/`、`scripts/` 对业务编写者只读，如需变更契约必须在看板发帖 `@coordinator [contract-request]` 申请。
* 独立验证者（`verifier`）仅允许写入 `eval/`，对全部业务源码目录保持只读，发现缺陷必须发帖 `@对应编写者 [changes-requested]` 打回修复，严禁代改业务代码。
* 提交提审前必须在本地运行 `make harness-verify` 且退出码为 `0`，看板沟通统一使用消息序号（`#序号`）引用上下文，严禁大段粘贴源码或原始编译日志。
