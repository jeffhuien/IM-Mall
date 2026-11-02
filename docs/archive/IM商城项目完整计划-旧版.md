# IM + MKSaas 项目完整计划

> **已归档（2026-11-02）**：本计划已被 [docs/PRD](../PRD/README.md) 取代，不再更新。其中的 PostgreSQL、原生 WebSocket、三周排期等内容与当前方案不一致，以 PRD 为准。

> 项目周期上限为三周（约 15 个工作日），按相对周次安排。两周学习表与项目并行推进，作为知识准备和小切片安排。MKSaas 的 SSO/用户同步协议尚未检查；接口契约是联调前置条件，外部依赖未按期提供时在三周截止点标记未验收项，不延长计划周期。

## 1. 项目预期结果

构建 Vue 宿主系统与 FastAPI 后端：用户可私聊、群聊、查看历史消息；在商城入口中通过 iframe 打开 MKSaas（Next.js）并使用 SSO 免登录。宿主系统负责自己的用户与 IM 数据，并按 MKSaas 支持的接口同步用户。商城商品、购物车和购买功能均由 MKSaas 提供。

MKSaas 自己管理 PostgreSQL。宿主不直接访问或写入 MKSaas 数据库，只使用已确认的服务端 API、SSO 协议或正式事件接口。

## 2. 技术方案与依赖边界

| 部分 | 选择 | 责任 |
|---|---|---|
| 宿主前端 | Vue 3 + TypeScript | IM、商城入口、MKSaas iframe 容器 |
| 主后端 | FastAPI + Python async | 用户、IM、WebSocket、用户同步与 SSO adapter |
| IM 数据库 | PostgreSQL（宿主自有） | 用户、会话、成员、消息及同步映射 |
| ORM 与数据库迁移 | SQLAlchemy 2.x Async + asyncpg + Alembic | 宿主 PostgreSQL 的异步访问与版本化 schema migration |
| 外部商城 | MKSaas（Next.js，独立系统） | 商品、购物车、交易和商城内部用户会话 |
| MKSaas 数据库 | MKSaas 自有 PostgreSQL | MKSaas 内部数据，不属于宿主依赖连接 |
| 外部 HTTP 客户端 | HTTPX AsyncClient | FastAPI 调用 MKSaas 文档化的用户同步/SSO API，复用连接并设置超时 |
| 实时消息 | FastAPI 原生 WebSocket + Vue 原生 WebSocket | 私聊/群聊双向事件 |
| 单向推送 | SSE | 同步状态、通知等单向事件；不是聊天命令通道 |
| Socket.IO | 学习对照/可选方案 | 若选择使用，服务端和客户端都须实现 Socket.IO 协议 |
| Redis | 在线状态 TTL、缓存、限流、跨进程协调 | 不作为聊天历史事实来源 |
| RabbitMQ | 离线通知、用户同步重试等异步工作 | 需要确认、幂等、有限重试和死信策略 |
| RabbitMQ Python 客户端 | aio-pika + 独立 worker 进程 | 消费后台任务；不把耗时工作塞入 HTTP/WebSocket 请求 |
| 调度 | APScheduler 或独立调度进程 | 触发补偿/清理，再交给队列执行 |
| 本地依赖编排 | Docker Compose | 启动宿主 PostgreSQL、Redis、RabbitMQ 和开发服务 |
| 部署入口 | Caddy/Nginx 或托管平台入口 | 生产环境提供 HTTPS 与反向代理；按实际部署环境择一 |
| 宿主认证 | 复用现有 OAuth/OIDC；否则再选 session 或 JWT | 宿主登录和 MKSaas SSO 是两条独立认证边界 |
| JS 包管理 | pnpm workspace | Vue 与共享 TypeScript API client |
| Python 包管理 | uv | FastAPI 依赖与运行环境 |

### 补充技术栈说明

- SQLAlchemy 负责宿主数据库访问，Alembic 负责可追踪的 schema 迁移；异步应用使用异步数据库驱动。参考 [SQLAlchemy asyncio](https://docs.sqlalchemy.org/en/20/orm/extensions/asyncio.html) 与 [Alembic](https://alembic.sqlalchemy.org/en/latest/)。
- HTTPX AsyncClient 用于 MKSaas 服务端 API 调用；在 FastAPI 生命周期中复用 client，并配置连接/请求超时。只有可安全重试且有幂等保护的调用才自动重试。参考 [HTTPX Async Support](https://www.python-httpx.org/async/)。
- RabbitMQ 只是消息代理，aio-pika worker 才负责消费消息。三周 MVP 先不增加 Celery 等另一层任务框架。
- 宿主登录优先复用已有 OAuth/OIDC 身份源。如果必须自建账号密码，可按需采用 PyJWT 与 pwdlib/Argon2；MKSaas SSO 仍由独立 adapter 按供应方契约实现。参考 [FastAPI 安全与 JWT 示例](https://fastapi.tiangolo.com/tutorial/security/oauth2-jwt/)。
- Vue API client 从 FastAPI OpenAPI schema 生成或封装，接口定义不在前后端重复维护。

## 3. 系统边界和模块

**宿主 FastAPI：**

- Auth / Users：宿主登录、个人资料和当前用户。
- Conversations：私聊/群聊会话、成员、角色和会话列表。
- Messages：消息持久化、历史分页、已读游标与幂等写入。
- Realtime：WebSocket 鉴权、事件 envelope、成员授权、连接管理。
- Presence / Notifications：Redis 在线状态、SSE 通知、离线通知工作。
- MKSaas Integration：用户映射、同步流程、SSO 交接 adapter 和审计状态。
- Operations：配置、健康、日志、migration 与部署。

**宿主 Vue：** IM 页面、商城入口、MKSaas iframe 容器及允许的 postMessage 协议处理。

**MKSaas：** 独立 Next.js 系统与其 PostgreSQL，提供自己的商城页面和业务数据。其实现代码不作为本 monorepo workspace 成员。

~~~mermaid
flowchart LR
  Vue[Vue 宿主] -->|REST| API[FastAPI]
  Vue <-->|原生 WebSocket| API
  Vue -->|iframe / MKSaas SSO| Mall[MKSaas Next.js]
  API --> HostDB[(宿主 PostgreSQL)]
  API --> Redis[(Redis)]
  API --> MQ[RabbitMQ]
  API -->|已确认的用户同步/SSO 接口| Mall
  Mall --> MallDB[(MKSaas PostgreSQL)]
  Scheduler[调度器] --> MQ
  MQ --> Worker[异步 Worker]
~~~

接口箭头表示目标集成边界，不代表 MKSaas 当前一定提供某个 API。需取得正式接口和部署配置后才能确定实际调用方式。宿主到 MKSaas 的流程不经过其数据库直连。

## 4. 核心数据模型草案

宿主 PostgreSQL 负责 IM 和身份映射，不镜像商城的商品/订单表。

- users：宿主 user_id、登录标识、展示资料、状态、created_at。
- external_user_mappings：宿主 user_id、provider（mksaas）、external_user_id、sync_status、synced_at；provider + external_user_id 唯一。
- conversations：id、type（DIRECT/GROUP）、title、created_by、created_at。
- conversation_members：conversation_id、user_id、role、joined_at、last_read_message_id；组合唯一约束。
- messages：id、conversation_id、sender_id、client_message_id、content、created_at；sender_id + client_message_id 唯一；按 conversation_id 与 cursor 建索引。
- user_sync_jobs（按需）：job_id、user_id、状态、attempt、最后错误摘要、更新时间；不保存敏感票据。
- outbox_events（进阶）：与宿主业务写入同事务保存的待发布事件。

消息正文应设长度上限和保留策略；日志只保留必要业务 ID，不记录 SSO 票据、access token 或完整正文。

## 5. 三周相对甘特计划

三周是项目总周期上限，按约 15 个工作日排布。■ 表示计划投入；✓ 表示仓库骨架已完成。工作并行安排，但关键依赖仍按顺序推进：先确定数据/权限边界，再联调实时消息与 MKSaas SSO。

| 工作流 / 相对周 | W1 | W2 | W3 |
|---|:---:|:---:|:---:|
| Git、pnpm workspace、目录与技术边界 | ✓ |  |  |
| IM 数据模型、migration、宿主用户与基础 API | ■ |  |  |
| 会话、成员权限、消息落库、历史 cursor 与幂等 | ■ | ■ |  |
| FastAPI WebSocket、Vue 实时客户端、私聊 |  | ■ |  |
| 群聊、成员变更、重连补历史、已读游标 |  | ■ |  |
| Redis 在线状态、SSE 通知 |  | ■ |  |
| MKSaas SSO/用户同步契约与 iframe 条件确认 | ■ |  |  |
| MKSaas adapter、用户同步与 iframe 联调 |  | ■ | ■* |
| RabbitMQ 离线通知/同步重试、定时补偿 |  | ■ | ■ |
| 配置、日志、健康检查、本地运行和集成验收 |  |  | ■ |

* 真实 SSO 联调依赖 MKSaas 提供正式契约和可用测试环境。三周截止时若外部依赖缺失，交付 adapter/mock 与未验收项清单，不延长项目周期，也不把 mock 记作 SSO 已完成。

### W1｜模型、接口边界与启动骨架

Git、pnpm workspace 和目录已建立。第一周聚焦宿主用户、MKSaas 用户映射、会话/成员/消息数据模型，完成 migration、认证边界和基础 REST；同步取得 MKSaas SSO、用户同步、iframe allowlist/CSP 的正式说明。**里程碑：** 私聊/群聊权限模型清楚，消息可持久化，MKSaas 契约有确认结果或明确的外部待办。

### W2｜私聊、群聊和实时能力

实现消息历史 cursor、clientMessageId 幂等、FastAPI 原生 WebSocket 与 Vue 客户端；加群聊成员校验、重连补历史、Redis 在线状态和 SSE 通知。并行实现 MKSaas 用户映射/同步 adapter 的已知部分。**里程碑：** 私聊/群聊主路径能走通，非成员访问被拒绝，消息先落库再确认。

### W3｜外部商城接入、可靠性与验收

按正式契约完成 MKSaas SSO、用户同步和 iframe 联调；加入 RabbitMQ 离线通知/同步重试、有限重试与死信，必要的定时补偿；补健康检查、日志和运行说明，集中处理失败路径。**里程碑：** 演示 IM 主路径和 MKSaas 商城入口，说明同步失败/重试行为；SSO 仅在真实 MKSaas 测试环境验证后标为完成。

## 6. HTTP 与消息事件草案

宿主 REST API 示例：

- GET /users/me
- GET /conversations
- POST /conversations
- GET /conversations/{id}/messages?cursor=...
- POST /conversations/{id}/members（按群管理权限保护）
- POST /integrations/mksaas/launch（返回由正式 SSO 规范决定的启动载荷）
- GET /integrations/mksaas/users/me/status（可选：用户同步状态）

原生 WebSocket 使用 JSON envelope，例如：

~~~json
{
  "type": "chat.send",
  "data": {
    "conversationId": "...",
    "clientMessageId": "...",
    "content": "你好"
  }
}
~~~

服务端可以发送 chat.message、chat.read.updated、presence.changed。所有事件都做运行时 schema 校验和大小限制。会话订阅在服务端校验成员后建立，不能信任客户端 room 名。

## 7. MVP 范围与暂缓项

**包含：** 宿主用户、私聊、群聊、消息历史、WebSocket 实时收发、在线状态、SSE 通知、离线通知/同步重试、MKSaas iframe 入口与已确认的 SSO/用户同步。

**不在宿主内实现：** 商品目录、购物车、商城订单和支付。上述能力由 MKSaas 提供。

**暂缓：** 图片/附件上传（需要时再加 S3 兼容对象存储）、语音视频、端到端加密、微服务拆分、多区域部署、复杂搜索、高可用集群、Prometheus/Grafana/OpenTelemetry 全套观测、跨商城订单事件同步（除非业务后续要求且 MKSaas 有正式接口）。三周范围内不增加 Kafka、Kubernetes、Elasticsearch、MongoDB、GraphQL 或 Celery；当前 RabbitMQ + aio-pika worker 已足够覆盖计划中的异步练习。

## 8. 风险和调整规则

- MKSaas 的 iframe allowlist、SSO 载荷、用户同步字段和 API 可用性都需要核实；不得根据 Next.js 技术栈推测其接口。
- iframe 内第三方 Cookie/存储受浏览器策略影响，免登录体验必须在目标浏览器验证；若其认证依赖不可用的第三方 Cookie，需与 MKSaas 确定受支持的域名或 handoff 方案。
- 用户同步需要稳定外部 ID、幂等、失败状态和可安全重试；不要同步密码哈希。
- WebSocket 广播是即时投递机制；数据库历史和 cursor 补齐是恢复机制。
- 初期按模块化单体实现 FastAPI；只有当连接规模或部署需求证明必要后，再拆独立 worker 或实时节点。
- 两周学习结束可只完成架构、模型和一个 IM 切片；项目工作按实际反馈调整，不按计划表虚报完成。

## 9. 与两周学习日程的对应

两周学习安排在 [00 章](../learning/00-学习目标与大纲.md)：第 1–3 天支撑 W1 的模型和一致性；第 4–8 天支撑 W2 的并发、Redis、SSE 与 WebSocket；第 9–12 天支撑 W2/W3 的队列、调度、工程化、MKSaas 集成和观测；第 13–14 天尝试私聊、群聊及商城入口切片。学习日程与三周项目计划并行，仍按实际进度调整。

## 本章案例

把 [IM 会话/成员模型案例](../../examples/backend/SQLALCHEMY_MODELS.md) 与 [完整案例目录](../../examples/README.md) 对照本章数据边界和 MVP 验收点；本章其余内容通过架构决策、计划和验收场景学习，不另造脱离项目的示例应用。
