# 独立质量验收与基准评测规约（`eval` & `evals`）

> 常用验证命令：`node --experimental-transform-types --no-warnings eval/run_eval.mjs`；全栈测试与鉴权反例纪律见 `.agents/rules/testing-discipline.md`。

1. **只读审计边界**：独立验证角色（`verifier`）仅在 `eval/`、`evals/` 及自身 `.agents/` 记录内新增或修改评测样本与黑盒验收脚本，不修改 `packages/`、`apps/`、`ios/`、`contracts/` 业务源码。
2. **对抗实证放行**：高风险模块（计费账本、认证重验、加密擦除、流控状态机）审查不得仅凭读代码或作者 Mock 单测放行；须在真实进程或等价端口边界构造对抗输入（非有限数值、重放/过期凭证、跨账号越权与必败反例）并按退出码 `0` 出具实测结论。
3. **单轮全量回报阻断项**：发现越界、红线违规或边界缺陷时，单次审查完整列出全部阻断项、精确文件行号与最小复现条件（`[CHANGES_REQUESTED]`），不分多轮零散反馈。
4. **签名接口双向覆盖**：黑盒评测与冒烟脚本对签名/鉴权接口必须同时覆盖合法签名正例与篡改/过期/重放反例（见 `.agents/rules/testing-discipline.md` §2）。
