# 按 docs 知识点组织的 IM + MKSaas 案例

`examples/` 中每个可运行入口都围绕宿主 IM + 外部 MKSaas 的一个具体问题展开，并标出对应的 `docs/learning/` 章节。学习顺序是：先读案例所在的小节，再运行案例，最后按该小节的问题观察结果。这里不再放与项目领域无关的 Course/Lesson 通用 CRUD 示例。

## 案例目录

| docs | 案例问题 | 案例入口 | 运行或观察 |
| --- | --- | --- | --- |
| [00 学习目标](../docs/learning/00-学习目标与大纲.md) | 用一条 IM 消息纵向切片安排学习顺序 | 本 README 的 01 → 10 案例路径 | 这是学习计划，不额外复制一套代码 |
| [01 请求生命周期](../docs/learning/01-请求生命周期与接口边界.md) | REST 收到一条消息后，如何经过请求 ID、中间件、Pydantic、依赖、路由和业务用例 | [main.py](backend/app/main.py)、[api/messages.py](backend/app/api/messages.py)、[services/messages.py](backend/app/services/messages.py) | 启动 API，发一条消息；观察 `X-Request-ID`、参数校验和持久化结果 |
| [02 一致性与事务](../docs/learning/02-数据库一致性与事务.md) | 客户端重试同一条消息时不重复落库；会话和成员关系由约束保证 | [services/messages.py](backend/app/services/messages.py)、[models.py](backend/app/models.py)、[conversation_model_demo.py](backend/app/conversation_model_demo.py) | 重复发送相同 `sender + client_message_id`；观察同一消息 ID。单独运行关系案例观察唯一约束和删除级联 |
| [03 并发、线程与协程](../docs/learning/03-并发模型线程与协程.md) | IM 首页同时读取会话预览和商城用户同步状态；同步 I/O SDK 阻塞时如何隔离 | [concurrency_demo.py](backend/app/concurrency_demo.py) | 比较串行与 `asyncio.gather`，再比较直接调用同步 SDK 与 `asyncio.to_thread` |
| [04 Redis 缓存与限流](../docs/learning/04-Redis缓存与限流.md) | 缓存宿主的会话列表、创建后失效；在线状态用 TTL 表达 | [api/conversations.py](backend/app/api/conversations.py) 的 Cache-Aside 与 presence 路由 | 启动 Redis；重复 GET 观察 hit/miss，POST 新会话后再 GET 观察失效；调用 POST `/api/presence/alice` 查看 TTL。Redis 不可用时会话读取回源数据库 |
| [05 消息队列](../docs/learning/05-消息队列.md) | 消息离线通知和失败用户同步离开 API 请求，由 worker 消费并可进入死信队列 | [queue_topology.py](backend/app/queue_topology.py)、[queue_publish.py](backend/app/queue_publish.py)、[queue_worker.py](backend/app/queue_worker.py) | 启动 RabbitMQ 和 MKSaas mock；分别发布离线通知或让 worker 处理用户同步任务 |
| [06 SSE / WebSocket / Socket.IO](../docs/learning/06-SSE与WebSocket实时通信.md) | 聊天走持久化 WebSocket；用户同步状态走 SSE；Socket.IO 只作协议对照 | [api/realtime.py](backend/app/api/realtime.py)、[socketio_demo.py](backend/app/socketio_demo.py)、[App.vue](vue-client/src/App.vue) | 浏览器发聊天消息并加载 REST 历史；打开商城模拟后观察 SSE 状态；8002 端口单独对照 Socket.IO |
| [07 任务调度](../docs/learning/07-任务调度.md) | 定时扫描超时的 MKSaas 用户同步记录，把有限重试任务投进 RabbitMQ | [scheduler_demo.py](backend/app/scheduler_demo.py) | 需要数据库、RabbitMQ 和 worker；启动后会建立一条过期失败的演示 job 并尝试重新入队 |
| [08 工程化与可靠性](../docs/learning/08-工程化与可靠性.md) | 复用 HTTPX 生命周期客户端，将宿主用户同步与商城 SSO mock 隔离 | [config.py](backend/app/config.py)、[main.py](backend/app/main.py) 的 lifespan、[api/integrations.py](backend/app/api/integrations.py)、[mksaas_mock.py](backend/app/mksaas_mock.py) | 分别启动宿主 API 和本地 MKSaas mock，检查配置、超时、资源关闭与错误映射 |
| [09 可观测与部署](../docs/learning/09-可观测与部署.md) | 用 request ID、耗时日志、健康端点和本地依赖定位请求链路 | [main.py](backend/app/main.py)、[api/health.py](backend/app/api/health.py)、[compose.yaml](compose.yaml) | 看 API 日志中的请求 ID 与耗时；调用 `/health`、`/ready`；用 Compose 启动依赖 |
| [10 综合实战](../docs/learning/10-综合实战IM与商城.md) | 从 Vue 发消息、读历史，到宿主请求 MKSaas 用户同步并嵌入商城入口 | [Vue App.vue](vue-client/src/App.vue)、[api/integrations.py](backend/app/api/integrations.py)、[mksaas_mock.py](backend/app/mksaas_mock.py) | 启动后端、mock 和 Vue，完成消息与商城入口两条纵向流程 |
| [旧版项目计划](../docs/archive/IM商城项目完整计划-旧版.md) | 判断哪些数据归宿主、哪些归 MKSaas，并切分 MVP | [SQLALCHEMY_MODELS.md](backend/SQLALCHEMY_MODELS.md) 的 IM 模型案例；计划章节中的模型和验收表 | 这是架构决策案例，不额外造一个与实现脱节的子项目 |
| [Monorepo 边界](../docs/engineering/Monorepo目录与集成边界.md) | 判断 Python 与 TS 包分别由哪个工具和目录管理 | 根目录 [package.json](../package.json)、[pnpm-workspace.yaml](../pnpm-workspace.yaml)、[backend/pyproject.toml](backend/pyproject.toml) | 对照 workspace 成员和 Python 包边界，不需要启动额外服务 |

案例主线共享同一领域模型：宿主保存 IM 会话、成员、消息和 MKSaas 用户同步状态；商品、购物车、订单由外部 MKSaas 管理。mock 协议仅用于练习 HTTP 生命周期和 SSO 交接形状，不代表真实 MKSaas 契约。

## 运行环境

- Python 3.11 或更新版本。
- Node.js 20.19+，pnpm 版本由根目录 `package.json` 固定。
- Docker Desktop：只在学习 PostgreSQL、Redis 或 RabbitMQ 时需要。

### 启动 FastAPI 案例

在 PowerShell 中：

```powershell
cd G:\后端学习\im-mall-platform\examples\backend
Copy-Item .env.example .env
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -e .
alembic upgrade head
uvicorn app.main:app --reload --port 8000
```

默认使用当前 backend 目录下的 SQLite。访问 http://127.0.0.1:8000/docs 查看接口。

> 新增的 `f31a9e6d2c40` 迁移会移除旧示例的 `courses`、`lessons` 表及无关的 `kj` 列，并创建 IM 会话/成员和用户同步任务表。如果旧数据库中的 Course/Lesson 演示数据还要保留，请先备份数据库文件，再决定是否升级；本次整理没有替你运行迁移。

### 第 01 / 02 章：请求和幂等消息

重复请求保持 `X-Demo-User` 和 `client_message_id` 相同：

```powershell
$message = @{ conversation_id = "demo"; client_message_id = "learn-001"; body = "hello from REST" } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8000/api/conversations/demo/messages -Headers @{"X-Demo-User" = "alice"} -ContentType "application/json" -Body $message
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8000/api/conversations/demo/messages -Headers @{"X-Demo-User" = "alice"} -ContentType "application/json" -Body $message
```

第二次请求返回首次写入的消息。也可运行会话关系案例：

```powershell
python -m app.conversation_model_demo
```

### 第 03 章：并发

```powershell
python -m app.concurrency_demo
```

示例用短等待模拟数据库/HTTP I/O；同步 SDK 也只是阻塞行为模拟，并非 MKSaas 客户端。

### 第 04 章：Cache-Aside

启动 Redis：

```powershell
cd G:\后端学习\im-mall-platform
docker compose -f examples/compose.yaml up -d redis
```

查看当前用户会话列表，重复调用观察 `cache` 从 `miss` 变成 `hit`；创建会话会删除成员对应的缓存键：

```powershell
Invoke-RestMethod http://127.0.0.1:8000/api/me/conversations -Headers @{"X-Demo-User"="alice"}
$body = @{ type = "DIRECT"; title = "Alice and Bob"; member_ids = @("bob") } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8000/api/conversations -Headers @{"X-Demo-User"="alice"} -ContentType "application/json" -Body $body
```

### 第 05 / 07 章：队列与用户同步补偿

在仓库根目录启动 RabbitMQ：

```powershell
docker compose -f examples/compose.yaml up -d rabbitmq
```

需先按下一节启动 MKSaas mock，再分别在 backend 终端运行 worker、publisher 或 scheduler：

```powershell
python -m app.queue_worker
python -m app.queue_publish
python -m app.scheduler_demo
```

每个命令在独立终端运行。`scheduler_demo` 使用一个模拟超时的用户同步 job；worker 调用本地 mock 并写回宿主映射及 job 状态。最多重试 3 次；真实第三方调用及死信处理仍需按供应方契约补齐。

### 第 08 / 10 章：MKSaas 集成和 Vue

在 backend 目录的另一终端启动本地 mock：

```powershell
uvicorn app.mksaas_mock:app --reload --port 8001
```

在仓库根目录启动 Vue：

```powershell
cd G:\后端学习\im-mall-platform
pnpm install
pnpm --filter @im-mall/example-vue dev
```

页面中 WebSocket 与 SSE 连接 FastAPI；商城入口由宿主 API 调用 mock 后嵌入 iframe。一次性票据只用于本地练习，真实 SSO 路径、票据格式、iframe 策略必须以 MKSaas 正式契约为准。

Socket.IO 对照服务单独运行：

```powershell
cd G:\后端学习\im-mall-platform\examples\backend
uvicorn app.socketio_demo:app --reload --port 8002
```

### 第 09 章：健康与部署观察

```powershell
Invoke-RestMethod http://127.0.0.1:8000/health
Invoke-RestMethod http://127.0.0.1:8000/ready
```

`/ready` 检查宿主数据库连接；日志用 request ID 串联 API 调用。Compose 只包含宿主本地依赖，不启动 MKSaas 数据库。

## 案例边界

- 示例身份使用 `X-Demo-User`，不是生产认证；WebSocket 房间表保存在单进程内存中。
- API 消息案例展示唯一键幂等，但没有完整会话权限、cursor 恢复、速率限制或跨实例广播。
- Cache-Aside 只覆盖会话列表和写后失效；Redis 故障时读取回源数据库。
- RabbitMQ 消费者只对 MKSaas mock 做用户同步；离线通知案例展示稳定消息 ID 与投递边界，不连接真实推送服务。
- APScheduler 是单进程调度器，多副本需要独立 scheduler/协调策略；job 的队列消费者需幂等。
- `main.py` 是为学习把几个纵向案例接在一起的最小服务，不是生产应用模板。
