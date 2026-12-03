# 0007 基础版本：Node 26 LTS、PostgreSQL 18、本地 SeaweedFS（D-E）

* 状态：已采纳（2026-11-29，负责人）；Node 26 LTS 已实施（2026-12-02），PostgreSQL 18 与本地 SeaweedFS 待实施
* 适用路径：`.node-version`、根 `package.json`、`pnpm-workspace.yaml`、`apps/server/Dockerfile`、`docker-compose.yml`、Testcontainers 与 CI 配置
* 决定：
  * 运行时 Node.js 26 LTS（支持期最长的 LTS；配合 `tsconfig.base.json` 的 `erasableSyntaxOnly` 与 `verbatimModuleSyntax` 原生直跑 `.ts`，不再传已移除的 `--experimental-transform-types`）。
  * PostgreSQL 18，前提是阿里云 RDS 与 AWS RDS 均已提供；否则取两区都支持的最高版本。本地、Testcontainers 与 CI 跟随最终确定的版本。
  * 本地对象存储替身改为 SeaweedFS；生产仍为国内 OSS、海外 R2。服务端只用读写、删除、预签名等基础 S3 操作。
* 备选：留在 Node 22 / PostgreSQL 16 / MinIO——支持期更短；MinIO 社区版发布状态不确定（未独立核实）。
* 待验证：Node 26 LTS（`v26.13.1`）原生运行 TS 与全量门禁已实测通过；两区 RDS 对 PG 18 的支持；SeaweedFS 跑通对象存储相关测试。
* 后果：版本升级在独立提交中完成并跑全量门禁。
* 机器检查：`scripts/check-workspace-deps.test.mjs` 强制对齐 `.node-version`、`package.json#engines.node`、`@types/node`、`apps/server/Dockerfile` 与 `.github/workflows/*.yml`，并拦截已移除的 `--experimental-transform-types` 参数。
