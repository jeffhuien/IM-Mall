# P1 技术方案：MKSaas 用户表同步

- 版本：1.1
- 日期：2026-11-13
- 状态：已实现，本地已联调并验收（2026-11-24）；线上未启用商城（内存不足，见 P1-07 6.3 节），未验收
- 依据：[第一阶段 PRD](../PRD/P1-在线演示版.md) 3.8 商城入口、5.1 核心实体（ExternalUserMapping）、第 9 节外部依赖；[Monorepo 目录与集成边界](../engineering/Monorepo目录与集成边界.md)；[ADR-008](adr/ADR-008-用户表以主站为唯一来源.md)
- 读者：实现 agent、代码审阅者
- 变更记录：
  - 1.1（2026-11-13）：同步载荷去掉商城不存储的 `username`，只保留 id、展示名、邮箱、邮箱验证标记与停用状态；密码与商城业务数据（地址、商品、订单、积分）始终不同步。

## 0. 范围

| 覆盖 | 不覆盖 |
|---|---|
| 主站（FastAPI）→ 商城（MKSaas）的用户表单向同步：新建、改昵称、启用/停用 | 商城 → 主站的任何写入；双向合并 |
| 事件触发（同一事务登记）+ 后台推送 + 退避重试 + 全量对账命令 | 独立消息队列与 worker 进程（P3 引入 RabbitMQ 后替换后台任务） |
| 商城侧同步接口（HMAC 签名、幂等 upsert、邮箱关联、只读对账列表） | iframe SSO 免登录（P1-05 后续，见第 10 节） |
| 关闭商城自助注册，主站成为唯一用户来源 | 密码同步、角色/积分/订单/订阅同步、用户删除传播 |

主站是用户表的唯一事实来源；商城只保存登录所需的最小用户资料和它自己的业务数据。宿主不直接连接商城的 PostgreSQL。

## 1. 流程

```mermaid
sequenceDiagram
    autonumber
    participant U as 用户
    participant A as 主站 API
    participant D as MySQL
    participant W as 后台同步任务
    participant M as 商城 API
    participant P as PostgreSQL

    U->>A: 注册 / 修改昵称 / 启停账号
    A->>D: 修改 users，并在同一事务把 mall_user_links 置为 pending
    A-->>U: 正常响应（不等待商城）
    loop 每 MALL_SYNC_INTERVAL_SECONDS
        W->>D: SELECT ... FOR UPDATE SKIP LOCKED 领取待同步记录
        W->>M: POST /api/integrations/im-mall/users/sync（HMAC 签名）
        M->>M: 校验时间戳与签名
        M->>P: 按 id / email 查找后 insert 或 update
        M-->>W: { results: [逐条结果] }
        W->>D: 更新 mall_user_id、state=synced；失败则记 last_error 与退避时间
    end
```

失败不影响主站请求：商城的可用性只决定同步延迟，不决定注册能否成功。

## 2. 决策与规则

### 2.1 主站唯一来源

- 主站用户 ID（UUIDv7）是同步的外部 ID，默认也作为商城的 `user.id`。主站从不修改用户 ID。
- 商城没有反向接口：商城侧对用户资料的修改会在下一次推送或对账时被主站覆盖。
- 只存在于商城、主站没有映射的账号（`mall_user_links` 中不存在其 ID）称为孤立账号：只报告，不删除、不禁用。删除会级联清空会话、支付与积分，风险最高；禁用则可能误伤主站之外的测试账号。由使用者看到报告后自行处理。

### 2.2 字段映射

| 主站 `users` | 商城 `user` | 说明 |
|---|---|---|
| `id` | `id` | 默认写入主站 ID；按邮箱关联到已有账号时保留商城原 ID（见 2.4） |
| `display_name` | `name` | 改昵称后同步 |
| `email` | `email` | 主站邮箱唯一；演示账号没有邮箱，用合成地址（见 2.3） |
| `email is not null` | `email_verified` | 只有注册用户的邮箱经过验证 |
| `status = disabled` | `banned = true`、`ban_reason = disabled-in-main-site` | 商城 admin 插件据此拒绝登录；恢复 active 时清除 |
| `created_at` | `created_at` | 首次创建商城账号时写入 |
| `updated_at` | `updated_at` | 新建时使用主站时间，之后更新时使用商城当前时间 |
| — | `role`、`customer_id` | 不同步，保留商城值 |

不同步密码：商城不保存主站密码，同步进来的账号也没有 `account` 凭据记录，因此没有初始商城密码，正常入口是 SSO（第 10 节）。例外是用户主动使用商城的“忘记密码”为真实邮箱设置一个本地密码，见第 10 节。不同步积分、订阅、订单等商城业务数据，它们留在商城的库里。

**为什么不能只同步 id**：商城的 `user` 表是 Better Auth 的账号表，`name`、`email` 非空，`email` 唯一；Stripe 建客户、积分发放、找回密码和后台用户页都读取它们。只写 id 会违反约束，只能通过改造 Better Auth 表结构并调整上述流程实现，不在 P1 范围。因此字段收敛到“登录与展示所需的最小集合”，其中不含 `username`（商城表也没有该列）。

### 2.3 演示账号的邮箱

商城 `user.email` 非空且唯一，但演示账号（alice/bob/carol/dave）没有邮箱。同步时合成 `{username}@{MALL_DEMO_EMAIL_DOMAIN}`，默认域名 `demo.invalid`：

- `.invalid` 是 RFC 2606 保留域名，永远不会被投递，避免误发邮件；
- 按用户名生成，天然唯一，且能让人一眼看出是演示账号；
- `email_verified = false`，与“没有验证过真实邮箱”一致。

### 2.4 邮箱已被商城账号占用：关联而不是覆盖

商城历史上可能已有同邮箱账号（自注册、迁移或人工创建）。此时：

1. 按 `id` 找不到、按小写 `email` 找到 → 沿用该账号的 ID，更新资料，返回 `action = linked` 与商城 ID；
2. 主站把商城 ID 记在 `mall_user_links.mall_user_id`，之后的同步都按商城 ID 定位；
3. 不改变商城账号 ID，避免破坏它的会话、支付、积分外键。

若主站 ID 对应的账号存在、但邮箱被**另一个**商城账号占用，这条记录返回 `conflict`（`email_taken_by_another_user`），不修改任何一方，由对账报告暴露，人工处理。

### 2.5 商城自助注册

主站是唯一来源，因此关闭商城的账号创建：

- `emailAndPassword.disableSignUp = true`，注册端点返回 400 `EMAIL_PASSWORD_SIGN_UP_DISABLED`。不能只靠数据库钩子：`requireEmailVerification` 开启时，注册端点会把钩子抛出的 403 当作“邮箱已存在”，返回一个假的成功响应，看起来像注册成功了。
- `databaseHooks.user.create.before` 同时拦截不经注册端点的路径（社交登录、后台建号），返回 403。
- 历史账号不受影响，仍可正常登录（例如本地已有的 `gaogao@example.com`）。
- 需要单独运行商城时，设置 `IM_MALL_ALLOW_SELF_SIGNUP=true` 恢复。

### 2.6 停用与启用

- 商城侧用 Better Auth admin 插件的 `banned` 字段表达停用，拒绝登录与新建会话；不删除账号，订单、积分、历史会话都保留。
- 主站 `disabled` 是权威状态，会覆盖商城后台的封禁（主站 `active` 会清除 `banned`）。
- 商城配置了 `session.cookieCache`（1 小时），已被封禁用户的浏览器可能继续沿用缓存会话直到上限；新的登录与 `/api/auth/get-session` 未命中缓存的请求会立即被拒绝。需要更严格时把 `cookieCache.maxAge` 调小或关闭。

## 3. 主站表设计

新增 `mall_user_links`（迁移 `91037c12f322 add mall user links`，见 `alembic/versions/20261113_91037c12f322_add_mall_user_links.py`）：

| 列 | 类型 | 说明 |
|---|---|---|
| `user_id` | CHAR(36) ascii_bin，主键，FK users.id ON DELETE CASCADE | 主站用户 |
| `mall_user_id` | VARCHAR(64)，唯一，可空 | 首次同步成功后写入；按邮箱关联时与主站 ID 不同 |
| `mall_email` | VARCHAR(254)，可空 | 最近一次同步给商城的邮箱 |
| `state` | ENUM(pending, synced, failed) | 待推送 / 已同步 / 失败待重试 |
| `attempts` | SMALLINT | 连续失败次数，成功后清零；达到 `MALL_SYNC_MAX_ATTEMPTS` 后停止自动重试 |
| `last_error` | VARCHAR(500) | 最近一次失败原因（已截断），成功后清空 |
| `next_attempt_at` | DATETIME(6) | 退避到期时间；NULL 表示可立即处理 |
| `synced_at` | DATETIME(6) | 最近一次成功时间 |
| `created_at` / `updated_at` | DATETIME(6) | 创建与最后修改时间 |

索引 `(state, next_attempt_at)` 供后台任务取待同步记录。表只存映射与同步状态，不存商城业务数据。

## 4. 接口契约

### 4.1 鉴权

同步接口不依赖用户登录，使用两端共享密钥的 HMAC-SHA256：

| 请求头 | 内容 |
|---|---|
| `X-IM-Timestamp` | Unix 秒，10 位以内数字 |
| `X-IM-Request-Id` | 随机 ID，`[A-Za-z0-9_-]{1,64}`，用于日志与排查 |
| `X-IM-Signature` | `sha256=` + HMAC-SHA256(`secret`, `方法\n时间戳\n请求ID\n原始请求体`) 的小写十六进制 |

- 商城侧 `IM_MALL_SYNC_SECRET` 未配置或短于 32 字符时返回 503 `sync_not_configured`（fail closed，不降级为免认证）。
- 时间偏差超过 300 秒返回 401 `timestamp_out_of_range`；签名不匹配返回 401 `invalid_signature`。签名用 `crypto.timingSafeEqual` 比较。
- 生产环境必须使用 HTTPS；密钥只从环境变量读取，不写日志、不提交仓库。

### 4.2 POST /api/integrations/im-mall/users/sync

请求体（`users` 1～100 条，单条字段如下）：

```json
{
  "users": [
    {
      "externalId": "01a1a5d8-5fd7-7cfb-87f7-809612049980",
      "email": "alice@demo.invalid",
      "emailVerified": false,
      "displayName": "Alice",
      "status": "active",
      "createdAt": "2026-11-04T09:16:23.383562Z",
      "updatedAt": "2026-11-11T03:52:33.420852Z"
    }
  ]
}
```

响应 200：

```json
{
  "results": [
    {
      "externalId": "01a1a5d8-5fd7-7cfb-87f7-809612049980",
      "userId": "01a1a5d8-5fd7-7cfb-87f7-809612049980",
      "action": "unchanged"
    }
  ]
}
```

`action`：`created` 新建、`updated` 更新、`linked` 按邮箱关联已有账号、`unchanged` 已一致、`conflict` 无法处理、`failed` 商城内部错误。后两种带 `error`。逐条处理，一条失败不影响同批其他记录。

| HTTP | `error` | 含义 |
|---|---|---|
| 400 | `invalid_payload` | 请求体不符合契约 |
| 401 | `missing_signature_headers` / `invalid_timestamp` / `invalid_request_id` / `timestamp_out_of_range` / `invalid_signature` | 验签失败 |
| 413 | `payload_too_large` | 请求体超过 1 MB |
| 503 | `sync_not_configured` | 商城未配置密钥 |

### 4.3 GET /api/integrations/im-mall/users

同一套签名（空请求体），返回 `{ "users": [{ "id", "email", "name", "banned" }] }`，用于全量对账与发现孤立账号。不返回密码、角色、令牌与业务数据。

## 5. 主站实现

| 位置 | 职责 |
|---|---|
| `app/modules/integrations/mksaas/models.py` | `MallUserLink`、`MallSyncState` |
| `app/modules/integrations/mksaas/schemas.py` | 请求/响应模型（camelCase、UTC） |
| `app/modules/integrations/mksaas/client.py` | HMAC 签名、httpx 异步客户端、错误与响应解析 |
| `app/modules/integrations/mksaas/service.py` | 载荷生成、`mark_dirty`、`flush_pending`、`push_users`、对账比较 |
| `app/modules/integrations/mksaas/worker.py` | lifespan 中的后台循环 |
| `app/scripts/sync_mall_users.py` | 全量推送、`--pending`、`--check`、`--dry-run` |
| `app/scripts/set_user_status.py` | 启用/停用账号并登记同步 |

登记点（都在业务事务内，与用户变更同生共死）：

- 邮箱注册：`registration.register()` 在插入用户、提交会话之前 `mark_dirty`；
- 修改昵称：`users.service.update_display_name()`；
- 演示账号种子：`seed_demo_users()`；
- 开发建号：`dev_add_user.py`（本地调试，按注册规则校验）；
- 启停账号：`set_user_status.py`。

提交成功即代表“一定会同步”，商城故障只延迟推送。未开启 `MALL_SYNC_ENABLED` 时这些钩子全部跳过，不产生映射行。

### 5.1 后台任务

- `create_app()` 的 lifespan 在 `MALL_SYNC_ENABLED=true` 时启动一个 `asyncio` 任务，每个 API 进程一个；关闭应用时取消并关闭 HTTP 客户端。
- 每 `MALL_SYNC_INTERVAL_SECONDS`（默认 5 秒）取一批 `state in (pending, failed)`、`attempts < MALL_SYNC_MAX_ATTEMPTS`、`next_attempt_at <= now` 的记录，用 `SELECT ... FOR UPDATE SKIP LOCKED` 领取，多进程不会重复领取。
- 行锁在 HTTP 调用期间保持，单批最长受 `MALL_SYNC_TIMEOUT_SECONDS`（默认 5 秒）限制；P1 的批量很小，锁竞争可以忽略。
- 失败按 `min(MALL_SYNC_RETRY_BASE_SECONDS × 2^(attempts-1), MALL_SYNC_RETRY_MAX_SECONDS)` 退避（默认 10 秒起，最长 30 分钟）。重试到上限后停在 failed，等待对账命令或下一次用户变更（`mark_dirty` 会重置计数）。
- 任务内的异常只记录日志，进程与请求不受影响。

### 5.2 全量对账

```bash
cd apps/server
uv run python -m app.scripts.sync_mall_users --check
```

- 默认推送全部主站用户（幂等），然后（`--check`）读取商城列表比对：
  - `orphans`：只存在于商城的账号，只报告；
  - `mismatches`：`displayName`、`email`、`banned` 与主站不一致的记录，退出码 1；
- `--pending` 只处理待同步记录；`--dry-run` 打印载荷不访问商城；`--users alice,bob` 只处理指定用户名；
- 退出码：0 全部成功且无漂移；1 有同步失败、有漂移或配置未开启。

```bash
uv run python -m app.scripts.set_user_status alice disabled   # 停用并同步到商城（banned）
uv run python -m app.scripts.set_user_status alice active     # 恢复
```

## 6. 商城实现

| 位置 | 职责 |
|---|---|
| `src/integrations/im-mall/types.ts` | zod 契约与 TypeScript 类型 |
| `src/integrations/im-mall/signature.ts` | 签名与验签（Node crypto，常量时间比较） |
| `src/integrations/im-mall/guard.ts` | 密钥检查 + 验签，决定 503/401 |
| `src/integrations/im-mall/users.ts` | 逐条 upsert、邮箱关联、对账列表 |
| `src/app/api/integrations/im-mall/users/sync/route.ts` | POST 同步端点（Node runtime） |
| `src/app/api/integrations/im-mall/users/route.ts` | GET 对账列表 |
| `src/lib/auth.ts` | 关闭注册端点 + 创建用户钩子 |

upsert 顺序：按 `id` 查找 → 按 `email` 查找（关联）→ 插入。写入只涉及 `name/email/email_verified/banned/ban_reason/updated_at`；`role`、`customer_id` 保持不变。唯一约束冲突（并发插入）重试一次，仍失败则返回 `failed`。

## 7. 配置

主站 `apps/server/.env`：

| 变量 | 默认 | 说明 |
|---|---|---|
| `MALL_SYNC_ENABLED` | false | 开启后登记并启动后台任务 |
| `MALL_BASE_URL` | 无 | 商城地址，如 `http://127.0.0.1:3000` |
| `MALL_SYNC_SECRET` | 无 | 与商城 `IM_MALL_SYNC_SECRET` 相同的 HMAC 密钥，≥ 32 字符 |
| `MALL_SYNC_TIMEOUT_SECONDS` | 5 | 单次请求超时 |
| `MALL_SYNC_BATCH_SIZE` | 50 | 每批条数（1～100） |
| `MALL_SYNC_INTERVAL_SECONDS` | 5 | 后台任务检查间隔 |
| `MALL_SYNC_MAX_ATTEMPTS` | 8 | 自动重试上限 |
| `MALL_SYNC_RETRY_BASE_SECONDS` / `MALL_SYNC_RETRY_MAX_SECONDS` | 10 / 1800 | 退避起点与上限 |
| `MALL_DEMO_EMAIL_DOMAIN` | demo.invalid | 演示账号合成邮箱的域名 |

商城 `apps/mksaas/.env`：

| 变量 | 说明 |
|---|---|
| `IM_MALL_SYNC_SECRET` | 与主站 `MALL_SYNC_SECRET` 相同；不配置则同步接口返回 503 |
| `IM_MALL_ALLOW_SELF_SIGNUP` | 默认 false，关闭商城自助注册；单独运行商城时设为 true |

开启同步后，两个开发服务都要重启才会读取新环境变量。

## 8. 测试

- 后端：`tests/test_mall_sync.py` 覆盖载荷映射（演示邮箱、停用状态、camelCase 与 UTC）、签名、请求头与响应解析、错误状态、登记幂等、注册/改昵称/种子/启停的登记、成功推送、失败退避、无映射时的补推、对账的孤立与漂移。
- 前端（商城）：没有测试框架，靠类型检查与真实接口联调；契约由 zod 在运行时校验。
- 命令：`cd apps/server && uv run pytest tests/test_mall_sync.py`。

## 9. 联调记录（2026-11-13）

环境：MySQL `im_mall`、PostgreSQL `im_mall`、Redis、`uvicorn`（主站，8000）、`next dev`（商城，3000），主站 6 个用户、商城 1 个历史账号。

1. `sync_mall_users --check`：6 个主站用户全部 `created`，商城生成 6 行，ID 与主站一致；bob（主站 disabled）为 `banned=true`；演示账号邮箱为 `{username}@demo.invalid`；`account` 表没有新增凭据行。
2. 孤立账号：商城历史账号 `gaogao@example.com` 被识别为 orphan，未修改。
3. 改昵称：通过 `PATCH /api/v1/users/me` 把 alice 改为 `Alice 商城演示`，提交后约 1 秒内商城 `name` 更新，映射 `state=synced`。
4. 请求签名：手工签名的合法请求返回 `unchanged`；只改动请求体、签名不变时返回 401 `invalid_signature`。
5. 邮箱关联：预置商城账号 `adopt@example.com`，再用 `dev_add_user` 建立同邮箱主站用户并同步，返回 `linked mall_user_id=native-adopt-1`，映射记录商城 ID。
6. 关闭注册：`POST /api/auth/sign-up/email` 返回 400 `EMAIL_PASSWORD_SIGN_UP_DISABLED`，未创建账号。
7. 注册：直接写入一条验证码记录（避免真实发信），调用 `POST /api/v1/auth/register`，新用户在 8 秒内出现在商城，ID 与主站一致、`email_verified=true`，映射 `state=synced`。

## 10. 未实现与后续

- **SSO 免登录尚未实现**：同步进来的账号没有商城密码，当前无法直接登录商城。下一步按商城 SSO 契约实现 iframe 入口，用一次性票据在商城换会话；不得把主站 access token 或长期令牌放进 iframe URL（PRD 3.8）。
- **密码找回会创建本地凭据**：商城的“忘记密码”在账号没有 credential 记录时会新建一条（Better Auth 的 `reset-password` 行为），因此有真实邮箱的同步用户可以为商城设置一个独立密码。这不改变身份归属，但意味着“商城无密码”并非强制；SSO 完成后应决定是否对同步账号禁用密码登录与找回。
- **积分与订阅**：同步不创建积分账户，也不触发注册赠送；是否在首次同步时发放，属于商城策略，P1 不做。
- **账号删除**：主站没有删除用户的接口；`mall_user_links` 随用户删除级联删除，但商城账号会留下成为孤立账号（对账报告）。
- **修改邮箱**：主站目前不支持修改邮箱；支持后只需变更 `users.email` 并 `mark_dirty`，商城会更新，若新邮箱已被其他商城账号占用则产生 conflict。
- **P3 队列**：后台任务在 P3 可替换为 RabbitMQ + Outbox worker，`mall_user_links` 的 pending 语义可以直接作为 Outbox 的消费依据。

## 11. 验收清单

1. 未开启 `MALL_SYNC_ENABLED` 时，注册/改昵称不产生映射行，也不尝试连接商城。
2. 开启后新注册用户 5 秒内出现在商城，ID 与主站一致；改昵称后商城展示名更新。
3. 主站停用用户后商城登录被拒绝（banned），恢复后解除。
4. 商城不可达时注册与改昵称照常成功，映射为 failed；商城恢复后按退避自动补推。
5. 重复执行对账不产生重复用户；孤立账号只出现在报告里。
6. 未配置商城密钥时同步接口返回 503；签名错误或时间戳过期返回 401。
7. 商城自助注册被拒绝，已有账号可正常登录。
