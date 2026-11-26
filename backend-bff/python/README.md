# Python BFF 迁移预览

此目录提供基于 FastAPI 的 BFF。独立 Python 模式包含账户资料与帖文读取、预览密码账户、偏好写入、账户擦除、StoreKit 验证、配额账本，以及原生 SSE 合成、续传和双域音频缓存。默认部署仍使用 TypeScript，验证码、部分第三方登录和研发管理接口仍由旧服务提供。

## 本地运行

在 `backend-bff/python` 目录运行：

```sh
uv sync --locked
PCR_BFF_PORT=0 uv run --locked python -m pcr_bff
```

Uvicorn 会输出系统分配的本机端口。设置 `PCR_BFF_DATA_DIR` 可读取现有格式的数据副本。受保护接口要求按区域配置 `PCR_BFF_AUTH_SECRET_CN` 和 `PCR_BFF_AUTH_SECRET_GLOBAL`。请求 HMAC 的配置键为 `PCR_BFF_HMAC_SECRET_CN` 和 `PCR_BFF_HMAC_SECRET_GLOBAL`。固定区域运行可用 `PCR_BFF_DYNAMIC_REGION_ROUTING=0` 和 `PCR_DEPLOY_REGION`。

流式合成通过 `PCR_ORCHESTRATOR_URL` 连接编排服务。使用 `PCR_BFF_EDGE_ORIGIN_URL` 设置音频链接的对外 origin。预览模式默认生成合成测试音频，设置 `PCR_BFF_TTS_MODE=macos` 可在本机使用 macOS `say`。`PCR_BFF_TTS_MODE=cloud` 和生产模式使用 `PCR_BFF_DATA_DIR` 下的供应商配置，缺少可用配置时返回离线接力提示。独立模式使用一个工作进程管理短时会话和 JSON 账本。

StoreKit 生产验证使用 `PCR_STOREKIT_TRUSTED_ROOTS_PEM` 中配置的根证书，并检查购买与当前账户的绑定。购买时传入 `UUIDv5(URL, "pcr://storekit/{home_region}/{account_id}")` 作为 `appAccountToken`。生产模式关闭研发用密码注册与登录。

Apple 和 Google 登录分别使用 `PCR_APPLE_AUDIENCES` 与 `PCR_GOOGLE_AUDIENCES` 配置受众，始终验证供应商签名。

本地研发可以显式设置 `PCR_ENABLE_OPS_ROUTES=1`，启用 `/v2/ops/orchestrator/*` 的编排代理。代理只转发受支持的内部 API，生产模式关闭研发入口。

对照测试可在独立的回环端口启动现有 TypeScript BFF，再把其 HTTP 来源设为 `PCR_BFF_PYTHON_UPSTREAM_URL`。使用标准 TypeScript 启动命令时，省略 Python 区域鉴权密钥以转发受保护请求。需要对照 Python 原生只读路由时，使用 `createBffServer` 为 TypeScript 注入 `appConfigOverrides.authSecrets`，并为两端提供相同的密钥和数据目录。兼容模式由 TypeScript 独占账本写入。

## 测试

```sh
uv run --locked ruff check .
uv run --locked mypy pcr_bff tests
uv run --locked pytest
```

在仓库根目录运行 `backend-bff/python/.venv/bin/python eval/verify_python_bff_stream.py` 可验收真实进程的 SSE、下载音频摘要、断线续传、账户隔离和重启后公开音频免扣复听。验收通过随机回环端口访问临时进程，并使用隔离的数据目录。
