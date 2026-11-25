# Python BFF 迁移预览

此目录提供基于 FastAPI 的 BFF。当前部署入口仍使用 TypeScript。Python 已原生提供健康检查、样帖、Bootstrap、推荐阅读、计价目录、公开音频、账户资料、账户帖文读取和配额账本。签名门禁包含区域绑定、HMAC 与进程内 nonce 防重放。完整的流式合成、账户写入、支付验证和研发管理仍由 TypeScript 提供。

## 本地运行

在 `backend-bff/python` 目录运行：

```sh
uv sync --locked
PCR_BFF_PORT=0 uv run --locked python -m pcr_bff
```

Uvicorn 会输出系统分配的本机端口。设置 `PCR_BFF_DATA_DIR` 可读取现有格式的数据副本。受保护接口要求按区域配置 `PCR_BFF_AUTH_SECRET_CN` 和 `PCR_BFF_AUTH_SECRET_GLOBAL`。请求 HMAC 的配置键为 `PCR_BFF_HMAC_SECRET_CN` 和 `PCR_BFF_HMAC_SECRET_GLOBAL`。固定区域运行可用 `PCR_BFF_DYNAMIC_REGION_ROUTING=0` 和 `PCR_DEPLOY_REGION`。

对照测试可在独立的回环端口启动现有 TypeScript BFF，再把其 HTTP 来源设为 `PCR_BFF_PYTHON_UPSTREAM_URL`。使用标准 TypeScript 启动命令时，省略 Python 区域鉴权密钥以转发受保护请求。需要对照 Python 原生只读路由时，使用 `createBffServer` 为 TypeScript 注入 `appConfigOverrides.authSecrets`，并为两端提供相同的密钥和数据目录。兼容模式由 TypeScript 独占账本写入。

## 测试

```sh
uv run --locked ruff check .
uv run --locked mypy pcr_bff tests
uv run --locked pytest
```
