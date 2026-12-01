# 0004 客户端流式通道采用 SSE（D-B）

* 状态：已采纳（2026-11-29，负责人）
* 适用路径：`apps/server/**`、`packages/contracts/src/streams.ts`、`ios/App/AudioEngine/**`
* 背景：架构文档曾规划 WebSocket 任务通道。PRD 中与流相关的要求——首段延迟、10 秒预加载、额度中途耗尽软着陆、不断流可用性 ≥ 99.9%（PRD §10.1、§10.2、§11.3）——都是服务端到客户端方向，没有要求客户端在一次流的过程中上行发消息。
* 决定：`POST /v3/streams/orchestrate` 返回 `text/event-stream`，按窗口续传。续传、跳转、改偏好都是新的签名 HTTP 请求，携带 `resume_cursor` 与 `controller_epoch` / `demand_revision`，过期请求返回 409。事件定义只在 `packages/contracts/src/streams.ts`。
* 理由：复用 HMAC v3、Bearer 鉴权与 SPKI 证书锁定；移动网络切换后的恢复就是重发一个带游标的请求。
* 备选：WebSocket——双向，但需要另行设计鉴权、签名与重连语义，现有需求不需要上行通道。
* 后果：流内没有客户端上行消息。iOS 目前手写 SSE 帧解析；Apple 运行时支持 `text/event-stream` 流式解码，传输层改为官方 `URLSessionTransport` 后迁入生成客户端（见 [0011](0011-ios-network-swift-openapi-generator.md)）。
* 重新评估条件：出现需要在流内低延迟上行指令的功能（例如实时语音交互），或需要在一条连接上复用多个任务。
* 机器检查：`scripts/check-workspace-deps.test.mjs` 禁止 `apps/server` 直接依赖 `ws`、`socket.io`、`@hono/node-ws`。
