# P3 技术方案：Outbox 与 worker

- 版本：1.1
- 日期：2026-11-25
- 状态：已实现，已验收（2026-11-25）
- 依据：[P3 PRD](../PRD/P3-异步任务、通知与AI机器人.md) 3.1 节、第 4 节与验收第 1～4 条，决策 D1、D11；[阶段路线](../PRD/01-阶段路线与中间件选型.md) 2.2 节；[P1-04](P1-04-会话消息与实时通信.md)（按成员投递到个人房间、先提交后广播）；[ADR-006](adr/ADR-006-主键使用UUIDv7.md)；[日志规范](../engineering/日志规范.md)；[学习资料第 5 章](../learning/05-消息队列.md)
- 读者：实现者、代码审阅者
- 变更记录：
  - 1.1（2026-11-25）：已按本方案实现（app/events、app/worker、app/scripts/queue.py）。实现时的取舍：生产 RabbitMQ 只限制内存（200MB），磁盘下限保持默认 50MB，服务器磁盘紧张；worker 配置不允许启动时以状态码 2 退出；测试的 mq 夹具每个测试用随机前缀，结束时删除队列。
  - 1.0（2026-11-25）：第 14 节 Q1～Q4 按推荐确认。
  - 0.1（2026-11-25）：首版。

## 0. 范围

本方案只建异步处理的基础设施，不含任何业务任务。后续各节（P3-02～P3-06）在此基础上各自增加事件类型和任务。

| 覆盖 | 不覆盖 |
|---|---|
| outbox 表与写入接口；`QUEUE_ENABLED` 开关 | 缩略图、提及、通知、清理、AI 机器人等具体任务（P3-02～P3-06） |
| 转发器：outbox → RabbitMQ，broker 确认后标记已发布 | 前端感知开关（P3-04 第一个有界面的功能时定义） |
| RabbitMQ 拓扑：交换机、任务队列、延迟重试队列、死信队列 | 定时调度器（P3-05） |
| 消费框架：手动 ack、幂等、有限重试、死信、提交后推送实时事件 | 指标与告警面板（P4） |
| worker 进程、运维命令、诊断任务 `ping` | 线上启用（D1：线上保持 `QUEUE_ENABLED=false`；P3 PRD 1.1 已改为线上启用） |
| 本地与生产 compose、CI、测试 | |

`ping` 是唯一随本方案交付的任务：只写日志，可以按要求失败，用来验收转发、重试、死信和重新投递，不面向用户。

## 1. 总体结构

```mermaid
flowchart LR
  subgraph API["API 进程（不连 RabbitMQ）"]
    S[业务服务] -->|同一事务| T[(业务表 + outbox_events)]
  end
  subgraph W["worker 进程（python -m app.worker）"]
    R[转发器] 
    C[消费者：每个任务一个队列]
  end
  T -->|FOR UPDATE SKIP LOCKED| R
  R -->|publisher confirm| X{{im.events<br/>topic}}
  X --> Q1[im.task.ping]
  X --> Q2[im.task.…]
  Q1 --> C
  C -->|失败| RQ[im.task.ping.retry.10s …]
  RQ -->|TTL 到期| Q1
  C -->|超过上限| DQ[im.task.ping.dead]
  C -->|结果| T
  C -->|提交后| RD[(Redis im:socketio)] --> SIO[API 的 Socket.IO] --> B[浏览器]
```

- **API 只写 MySQL**，不依赖 RabbitMQ，也不需要它的地址。RabbitMQ 或 worker 停止时，请求照常完成，事件留在 outbox 里。
- **worker 是独立进程**，同一个镜像、不同的启动命令；一个进程里同时运行转发器和所有任务的消费者。可以运行多个进程。
- **worker 不持有客户端连接**。要推送实时事件时，经 Redis 频道 `im:socketio`（P1 的跨进程广播）交给 API 的 Socket.IO，仍按成员表投递到个人房间。

## 2. 表结构

两张表，一个迁移，登记到 `app/db/models.py`（模块 `app/events/models.py`）。

```sql
CREATE TABLE outbox_events (
  id            CHAR(36) CHARACTER SET ascii NOT NULL COMMENT '事件 ID（UUIDv7，由应用生成）；也是 AMQP message_id 与幂等键',
  event_type    VARCHAR(64)  NOT NULL COMMENT '事件类型，同时是 RabbitMQ 路由键，如 message.created',
  payload       JSON         NOT NULL COMMENT '事件数据：只放 ID 和少量字段，消费者从 MySQL 读最新状态',
  request_id    VARCHAR(64)  NULL     COMMENT '产生事件的请求 ID，串联 API 与 worker 日志',
  created_at    DATETIME(6)  NOT NULL COMMENT '写入时间（UTC）',
  published_at  DATETIME(6)  NULL     COMMENT '收到 broker 确认的时间；NULL 表示未发布',
  PRIMARY KEY (id),
  KEY ix_outbox_events_published (published_at, id)
) COMMENT='待发布到 RabbitMQ 的领域事件（Transactional Outbox）';

CREATE TABLE processed_events (
  task          VARCHAR(64)  NOT NULL COMMENT '任务名，如 thumbnail',
  event_id      CHAR(36) CHARACTER SET ascii NOT NULL COMMENT '已处理的事件 ID',
  processed_at  DATETIME(6)  NOT NULL COMMENT '处理完成时间（UTC）',
  PRIMARY KEY (task, event_id),
  KEY ix_processed_events_processed_at (processed_at)
) COMMENT='各任务已处理的事件，用于幂等消费';
```

- `ix_outbox_events_published` 同时服务两个查询：转发器的 `published_at IS NULL ORDER BY id`，清理的 `published_at < ?`（P3-05）。
- `processed_events` 按（任务, 事件）记录，同一事件被多个任务消费时各自记录。复合主键与 `conversation_members` 相同，不另加 UUID 主键。
- 两张表都由 P3-05 定时清理：已发布超过 7 天的 outbox 事件、超过 7 天的处理记录。7 天远大于最长的重试时间（约 6 分钟）。
- 测试的 `TABLES_IN_DELETE_ORDER` 加上这两张表。

## 3. 写入事件

### 3.1 接口

```python
# app/events/outbox.py
class Outbox:
    def __init__(self, enabled: bool): ...

    def add(self, db: AsyncSession, event_type: EventType, payload: dict[str, Any]) -> UUID | None:
        """在调用方的事务里加一条事件（不 flush、不提交）；关闭时什么也不做，返回 None。"""
```

- 应用启动时创建 `app.state.outbox = Outbox(settings.queue_enabled)`，与 `app.state.realtime` 一样由路由传给业务服务；测试可以直接构造。
- `add()` 只是 `db.add(OutboxEvent(...))`：随业务数据一起提交，一起回滚。调用方不需要为它单独提交。
- `request_id` 自动取当前请求的 ContextVar（日志用的那个）；不在请求里（脚本、worker 自己产生的事件）时为 NULL。
- `EventType` 是 StrEnum，集中在 `app/events/types.py`；每种事件的 payload 用 Pydantic 模型定义并在写入前校验，消费端用同一个模型解析。新增事件类型只改这一个文件。
- 本方案只定义 `ops.ping`；后续方案各自登记，例如 P3-02 的 `message.created`。outbox 事件与 Socket.IO 事件是两套名字，可以同名，但互不相干。

### 3.2 事件信封

转发器发出的 AMQP 消息：

| 位置 | 内容 |
|---|---|
| 路由键 | `event_type` |
| 属性 | `message_id` = 事件 ID，`type` = 事件类型，`content_type` = `application/json`，`delivery_mode` = 持久化，`timestamp` = 写入时间 |
| 正文 | `{"id": "...", "type": "ops.ping", "occurredAt": "2026-11-25T08:00:00.123456Z", "requestId": "...", "payload": {...}}` |
| 头 | 首次投递没有；重试时由消费框架加 `x-attempt`、`x-last-error`（第 6.3 节） |

### 3.3 `QUEUE_ENABLED`

- 关闭（默认，线上本阶段保持关闭）：`add()` 不写入；worker 拒绝启动；依赖 worker 的功能由各自方案处理为“没有异步结果”（D11）。
- 打开：API 写 outbox。worker 是否在运行不影响 API。
- 从打开改为关闭时，已写入未发布的事件留在表里，再次打开后继续转发。

## 4. 转发器

worker 进程中的一个循环：

```
循环：
  开事务
    SELECT id, event_type, payload, request_id, created_at FROM outbox_events
    WHERE published_at IS NULL ORDER BY id LIMIT :batch FOR UPDATE SKIP LOCKED
    逐条 publish 到交换机 im.events，等待 broker 确认（publisher confirms）
    UPDATE outbox_events SET published_at = :now WHERE id IN (已确认的)
  提交
  本批取满 → 立即下一轮；不满 → 等 OUTBOX_POLL_SECONDS（默认 1 秒）
```

- **多个 worker**：`SKIP LOCKED` 让各进程取到不同的行，同一事件不会被两个进程同时转发。全局顺序不保证（PRD 3.1 非目标）。
- **至少一次**：发布成功但提交失败（进程崩溃、数据库断开）时，这些事件下一轮会再发一次，由消费端幂等处理。
- **broker 不可用**：本批中已确认的照常标记，其余留在表里；按 1、2、4…最长 30 秒退避，恢复后继续。
- **积压提醒**：每分钟检查一次最早未发布事件的年龄，超过 5 分钟记 WARNING `outbox_backlog`（条数、最早年龄）。
- 发布时 `mandatory=False`：没有队列绑定的事件类型直接被 broker 丢弃，也算已发布。拓扑由 worker 在转发器启动前声明（第 5 节），同一版本的事件都有队列。
- 行锁只在一批的发布期间持有（毫秒级），业务事务写入新行不受影响。

## 5. RabbitMQ 拓扑

worker 启动时按任务注册表声明全部对象（幂等）。名字前缀 `QUEUE_PREFIX` 默认 `im`，测试用随机前缀隔离。

| 对象 | 类型 | 参数 | 作用 |
|---|---|---|---|
| `im.events` | topic 交换机，durable | — | 所有领域事件，路由键 = 事件类型 |
| `im.task.{task}` | quorum 队列 | `x-delivery-limit=5`；死信到 `im.task.{task}.dead`（默认交换机 + 路由键） | 任务队列，按事件类型绑定到 `im.events` |
| `im.task.{task}.retry.{n}s` | classic 队列，durable | `x-message-ttl=n×1000`；死信到 `im.task.{task}` | 延迟重试：消息在这里等 n 秒，过期后回到任务队列 |
| `im.task.{task}.dead` | classic 队列，durable | — | 死信，等待人工查看和重新投递 |

- **延迟重试为什么用“每个间隔一个队列”**：队列级 TTL 下同一队列里的消息过期时间顺序与入队顺序一致，不会出现“长延迟的消息挡在队头，短延迟的消息过期了也出不去”。按间隔命名，修改间隔会生成新队列，不会因参数不同而声明失败；旧的重试队列里的消息照常过期回到任务队列，空了以后可以手工删除。
- **任务队列为什么用 quorum 队列**：它记录每条消息的投递次数。正常失败由消费框架处理（第 6.3 节），`x-delivery-limit` 兜底的是框架来不及处理的情况：例如某条消息每次都让 worker 进程崩溃（内存耗尽），在 classic 队列中它会无限重投；quorum 队列投递 5 次后把它转入死信队列。重试队列和死信队列只存放、不消费，用 classic 队列，开销更小。见 Q3。
- 默认重试间隔 10 秒、60 秒、300 秒（共 4 次尝试），每个任务可以覆盖，例如 AI 回复用更短的间隔。

## 6. 消费框架

### 6.1 注册任务

```python
# app/worker/tasks/ping.py
@task(
    name="ping",
    events=[EventType.OPS_PING],
    retry_delays=(1, 2),      # 秒；默认 (10, 60, 300)
    prefetch=10,              # 同时处理的消息数
    timeout=30,               # 单次处理的超时（秒）
)
async def handle_ping(ctx: TaskContext, event: Event[PingPayload]) -> None: ...
```

`TaskContext` 提供：`settings`、`session_factory`、`redis`、`realtime`（第 7.2 节）、`storage`、`complete()`、`after_commit()`。

### 6.2 处理一条消息

```
解析信封与 payload ── 失败 → 直接进死信（reason=malformed），ack
设置日志上下文：request_id = 信封的 requestId 或事件 ID
查 processed_events(task, event_id) ── 已存在 → ack（重复投递，DEBUG 日志）
在 timeout 内执行 handler
  handler 用 `async with ctx.complete() as db:` 写处理结果：
      框架在同一事务里插入 processed_events，然后提交
  handler 没有调用 complete()：返回后框架单独插入 processed_events 并提交
  插入时主键冲突（另一个进程同时处理完了同一事件）→ 回滚，按重复投递处理
提交成功后依次执行 after_commit 登记的回调（推送实时事件等；失败只记 WARNING）
ack
```

- **先处理、后 ack**；处理结果与“已处理”标记在同一事务中提交，所以 MySQL 中的结果**只生效一次**。
- 事务之外的副作用由任务自己保证可以重复：写 MinIO 用确定的对象名（覆盖即可）；实时事件客户端按 ID 去重；调用大模型重复时只多花费用。各任务的方案写明自己的做法。
- 耗时的任务（AI 回复要流式输出几十秒）不能在整个处理期间开着事务：handler 先做耗时的部分，最后才进入 `complete()` 写结果。框架只在 `complete()` 里开事务。
- worker 收到停止信号时，正在处理的消息不 ack；连接关闭后由 broker 重新投递（quorum 队列的投递次数加一）。

### 6.3 失败

| 情况 | 处理 |
|---|---|
| handler 抛出 `PermanentError` | 直接进死信，不重试（例如数据本身有问题，重试也不会好） |
| 其他异常或超时，且还有重试次数 | 复制消息发到 `retry.{n}s` 队列，头 `x-attempt` 加一、`x-last-error` 记错误摘要，然后 ack 原消息 |
| 其他异常或超时，重试次数用完 | 复制到死信队列，头部加 `x-error`、`x-attempts`、`x-failed-at`、`x-task`，然后 ack 原消息 |
| 发到重试或死信队列本身失败（broker 出问题） | nack 并重新入队，稍后由 broker 再投递 |
| 进程崩溃、连接断开 | 未 ack 的消息由 broker 重新投递；连续 5 次（`x-delivery-limit`）后进入死信 |

- 先发布副本、再 ack 原消息：两步之间崩溃会产生一份重复，由幂等处理。
- 错误摘要只含异常类型和异常信息，截断到 500 字符。任务抛出的异常信息里**不得包含**消息正文、模型输出等用户内容。
- 业务上“预期中的失败”（图片损坏、会话已解散）不属于这里：handler 自己记录结果并正常返回，不进入重试和死信。

## 7. worker 进程

### 7.1 启动与停止

- 入口 `python -m app.worker`；本地 `pnpm dev:worker`（watchfiles 自动重启，同 `dev:server`）。
- 启动顺序：校验配置（`QUEUE_ENABLED=true`、有 `RABBITMQ_URL`，否则退出并说明原因）→ 连接 MySQL、Redis → 用 `connect_robust` 连接 RabbitMQ（断线自动重连并恢复消费）→ 声明拓扑 → 启动各任务的消费者 → 启动转发器。
- 停止（SIGTERM、SIGINT）：先停止接收新消息，等待进行中的处理最多 20 秒，再停转发器、关闭连接。与 API 一样小于 compose 的 `stop_grace_period`（30 秒）。
- 存活检测：每 10 秒更新一次心跳文件（`WORKER_HEARTBEAT_FILE`）；compose 的 healthcheck 检查它在 30 秒内更新过。不开 HTTP 端口。

### 7.2 推送实时事件

```python
manager = socketio.AsyncRedisManager(settings.redis_url, channel=SOCKETIO_CHANNEL, write_only=True)
```

- 包装成与 API 相同的 `RealtimePublisher` 接口（`to_user`、`to_users`），业务代码在 API 和 worker 中写法一致。消息经 Redis 到达每个 API 进程，再投递给本进程中在对应个人房间里的连接。
- 只在 `after_commit` 中推送：与 P1“先提交、后广播”一致，客户端收到事件时数据已经能查到。
- Redis 不可用时推送失败只记 WARNING；数据已经提交，客户端下次加载时看到。

### 7.3 日志

logger `im_mall.worker`，事件名如下；不记录 payload 中的用户内容。

| 事件 | 级别 | 字段 |
|---|---|---|
| `worker_started` / `worker_stopped` | INFO | tasks、prefix |
| `outbox_published` | DEBUG（每批一条） | count |
| `outbox_publish_failed` | WARNING | error、retry_in |
| `outbox_backlog` | WARNING | count、oldest_seconds |
| `task_done` | INFO | task、event_id、event_type、attempt、duration_ms |
| `task_duplicate` | DEBUG | task、event_id |
| `task_retry` | WARNING | task、event_id、attempt、retry_in、error |
| `task_dead` | ERROR | task、event_id、attempts、error |

## 8. 配置

| 变量 | 默认 | 说明 |
|---|---|---|
| `QUEUE_ENABLED` | `false` | API 是否写 outbox；worker 只在为 true 时启动 |
| `RABBITMQ_URL` | — | worker 必需，如 `amqp://im_mall:local-only@127.0.0.1:5672/`；API 不需要 |
| `QUEUE_PREFIX` | `im` | 交换机与队列名前缀 |
| `OUTBOX_POLL_SECONDS` | `1.0` | 转发器空闲时的轮询间隔 |
| `OUTBOX_BATCH_SIZE` | `100` | 每批转发的最大条数 |
| `WORKER_HEARTBEAT_FILE` | `/tmp/im-mall-worker.heartbeat` | 存活检测用的心跳文件 |

新依赖：`aio-pika`（9.x）。

## 9. 运维命令

`uv run python -m app.scripts.queue <子命令>`：

| 子命令 | 作用 |
|---|---|
| `status` | 未发布事件数与最早的年龄；每个任务队列、重试队列、死信队列的消息数 |
| `dead list [--task T]` | 列出死信：事件 ID、类型、任务、尝试次数、失败时间、错误摘要（读取后放回队列，不删除） |
| `dead replay --task T (--id ID … \| --all)` | 把死信重新发到任务队列，尝试次数清零 |
| `dead drop --task T --id ID …` | 确认不再处理时删除死信 |
| `ping [--fail-for 秒]` | 写一条 `ops.ping` 事件；带 `--fail-for` 时，事件写入后这么多秒内 `ping` 任务一直失败，用来验收重试和死信 |

RabbitMQ 管理界面（15672）只绑定本机，需要时通过 SSH 隧道访问。

## 10. 部署与本地开发

- **本地 compose**（`infra/local/compose.yaml`）：新增 `rabbitmq`，放在 `queue` profile；端口 5672、15672 只绑定 127.0.0.1；账号 `im_mall` / `local-only`。启动：`docker compose -f infra/local/compose.yaml --profile queue up -d --wait`。worker 在本机用 `pnpm dev:worker` 运行，不放进 compose。
- **生产 compose**：`rabbitmq` 与 `worker` 放在 `queue` profile，默认不启动（D1）。`worker` 用 API 镜像，命令 `python -m app.worker`；RabbitMQ 设置内存上限（`vm_memory_high_watermark.absolute = 200MB`，[infra/prod/rabbitmq/rabbitmq.conf](../../infra/prod/rabbitmq/rabbitmq.conf)），不对外发布端口。`deploy.sh` 只在启用了 `queue` profile 时于迁移后重建 worker（停旧起新，至少一次投递保证不丢）。2026-11-25 起线上启用（P3 PRD 1.1 修改 D1），rabbitmq、worker 分别设 `mem_limit` 300m、200m。
- **CI**：server job 启动依赖时加上 `rabbitmq`（显式写出服务名时，profile 中的服务也会启动），队列测试与其他测试一起运行（PRD 第 7 节第 4 条）。
- **测试**：需要 RabbitMQ 的测试加标记 `mq`，与 `db` 一样不可用时失败而不是跳过；每个测试会话用随机前缀，结束时删除创建的交换机和队列。
- README 与 `.env.example` 补充上述变量和命令。

## 11. 故障与恢复

| 故障 | 用户看到的 | 恢复后 |
|---|---|---|
| worker 停止 | 聊天照常；异步结果（通知、缩略图、AI 回复）不出现 | 转发器从 outbox 继续，积压的事件全部处理一次 |
| RabbitMQ 停止 | 同上 | worker 自动重连；转发器把积压的事件发出 |
| 转发后、标记前崩溃 | 无 | 重复发布，消费端按 `processed_events` 跳过 |
| 处理中途崩溃 | 结果延迟 | 消息重新投递；同一条导致连续 5 次崩溃时进入死信 |
| Redis 停止 | 实时通信本身受影响（P1 规则） | worker 的处理照常提交，只是推送失败 |
| 某任务持续失败 | 该任务的结果不出现 | 4 次尝试后进入死信；修复后 `dead replay` |
| RabbitMQ 数据丢失 | 未处理完的任务丢失 | 需要时把相关事件的 `published_at` 置空，由转发器重新发布（幂等保证不重复生效）；写进运维说明，不做成命令 |

## 12. 测试

| 场景 | 断言 |
|---|---|
| 业务事务提交、回滚 | 提交后 outbox 有这条事件；回滚后没有 |
| `QUEUE_ENABLED=false` | `add()` 不写入；worker 启动时报错退出 |
| 转发 | 事件到达绑定的队列，属性与信封正确；`published_at` 被设置 |
| 两个转发器同时运行 | 每个事件只发布一次 |
| broker 不可用时转发 | 事件留在表中；恢复后发布 |
| 正常消费 | handler 执行一次；`processed_events` 有记录；`after_commit` 在提交之后执行 |
| 同一事件投递两次（含两个消费者并发） | handler 的数据库结果只有一份 |
| handler 失败一次后成功 | 进入 `retry` 队列，`x-attempt` 正确，再次处理成功 |
| 持续失败 | 尝试次数用完后进入死信，头部有错误摘要；`dead replay` 后成功 |
| `PermanentError`、信封无法解析 | 直接进入死信 |
| 超时 | 按失败处理 |
| 从 worker 推送实时事件 | 连在 API 实时服务上的测试客户端收到事件（`to_users` 多个房间时每个连接只收到一次） |
| 停止 worker | 正在处理的消息未 ack，重启后再处理一次 |

测试中重试间隔用很短的值（如 0.2 秒），不等真实的 10 秒。

### 12.1 手动验收（PRD 验收第 1～4 条的基础部分）

1. 启动 RabbitMQ 和 worker，`queue ping`，worker 日志出现 `task_done task=ping`。
2. 停掉 worker，连续 `queue ping` 三次，`queue status` 显示 3 条未发布；启动 worker，三条各处理一次。
3. 停掉 RabbitMQ，`queue ping`，API 和聊天不受影响；启动 RabbitMQ，worker 自动重连并处理。
4. `queue ping --fail-for 60`，日志出现两次 `task_retry` 和一次 `task_dead`；`queue dead list` 能看到错误摘要；60 秒后 `queue dead replay --task ping --all`，处理成功。

业务层面的验收（通知补发、缩略图等）在 P3-02～P3-06 中完成。

## 13. 已知限制

- 同一会话的事件不保证按顺序处理（多个转发器、多个消费者、重试都会打乱顺序）。需要顺序的任务从 MySQL 读当前状态，而不是依赖事件顺序。
- 轮询带来最多约 1 秒的转发延迟（Q1）。
- 死信队列没有长度上限；`queue status` 显示数量，P4 再加告警。
- 一个 worker 进程运行所有任务，某个任务很忙时会占用其他任务的 CPU；需要时可以按任务拆进程（启动参数指定任务），本阶段不做。

## 14. 决策记录

| 编号 | 问题 | 推荐 | 其他做法 |
|---|---|---|---|
| Q1 | 转发器怎样发现新事件 | 每秒轮询一次 outbox（有积压时连续处理），实现最简单，延迟最多 1 秒 | API 提交后经 Redis 通知转发器立即处理；延迟更低，但多一条通知链路，丢通知时仍要靠轮询兜底 |
| Q2 | 延迟重试怎么实现 | 每个任务每个间隔一个带 TTL 的队列，RabbitMQ 原生支持 | 安装延迟消息插件（官方镜像不带，需自定义镜像）；或单个队列加每条消息的过期时间（队头阻塞，短延迟会被长延迟挡住） |
| Q3 | 任务队列类型 | quorum 队列，借助投递次数上限防止“每次都让进程崩溃”的消息无限重投 | 全部用 classic 队列，更轻，但这类消息会一直重投 |
| Q4 | 幂等记录 | 通用的 `processed_events` 表，与处理结果同一事务提交，各任务不必各自设计去重 | 每个任务靠自己的业务唯一键去重（例如通知表的唯一约束）；表更少，但每个任务都要单独考虑，容易遗漏 |

## 15. 实施顺序

1. 依赖与配置：`aio-pika`、第 8 节的设置项与校验。
2. 迁移与模型：`outbox_events`、`processed_events`；`Outbox.add()`、`EventType` 与 `ops.ping`。
3. 拓扑声明与转发器，及其测试。
4. 消费框架（幂等、重试、死信、`complete()`、`after_commit`）与 `ping` 任务，及其测试。
5. worker 入口、停止流程、心跳、worker 侧的实时推送。
6. 运维命令 `app.scripts.queue`。
7. 本地与生产 compose、CI、`pnpm dev:worker`、README 与 `.env.example`。
8. 按 12.1 节手动验收。
