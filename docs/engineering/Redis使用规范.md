# Redis 使用规范

- 日期：2026-11-10
- 读者：实现 agent、代码审阅者
- 依据：[第一阶段 PRD](../PRD/P1-在线演示版.md) 4.2；[ADR-007 第一阶段引入 Redis](../design/adr/ADR-007-第一阶段引入Redis.md)；[阶段路线](../PRD/01-阶段路线与中间件选型.md) 第 1 节原则 4
- 适用范围：apps/server 中所有读写 Redis 的代码，以及使用 Redis 的命令行脚本

## 1. 定位

- MySQL 是业务数据唯一的事实来源。Redis 只存三类数据：**一次性的临时数据**（图形验证码）、**计数**（限流）、**短期标记**（access token 吊销），以及 Socket.IO 跨进程广播用的 Pub/Sub 频道。
- Redis 中的任何数据丢失后，系统都必须继续工作；后果只能是“短时间内退化”，不能是“数据错误”。每个用途的退化后果见第 4 节，新增用途时必须在表中补一行。
- Redis 是**必需依赖**：所有环境（开发、测试、生产）都要配置 `REDIS_URL`，缺少时启动失败。代码只有 Redis 一套实现，不保留进程内的替代实现。

## 2. 连接与配置

| 项 | 约定 |
|---|---|
| 配置 | `REDIS_URL`，必填，格式 `redis://[:password@]host:port/db`；生产环境必须带密码 |
| 客户端 | redis-py 的 `redis.asyncio`（`redis>=5`）。在 lifespan 中用 `Redis.from_url(url, decode_responses=True)` 创建一个客户端放到 `app.state.redis`，关闭时 `aclose()`；其内部是连接池，全进程共用 |
| 依赖注入 | REST 通过 `RedisDep` 取得；业务函数以参数接收，不从全局变量获取，测试可以替换 |
| Socket.IO | `AsyncRedisManager` 由 python-socketio 自己建立连接，传入同一个 `REDIS_URL` |
| 命令行脚本 | 自己创建客户端，用完关闭（如重置密码脚本） |
| 超时 | `socket_timeout=2`、`socket_connect_timeout=2`（秒）。Redis 不可用时请求快速失败，而不是卡住 |
| 就绪检查 | `GET /api/ready` 同时 `PING` Redis，失败时返回 503000，`data.redis` 为 `"unavailable"` |

## 3. 键

### 3.1 命名

格式为 `im:{模块}:{用途}:{标识}`，各段小写，用冒号分隔。标识中的用户名、邮箱一律先规范化为小写。

| 键 | 类型 | 过期 | 用途 | 定义位置 |
|---|---|---|---|---|
| `im:auth:captcha:{captchaId}` | string | 120 秒 | 图形验证码答案 | P1-02 2.5 节 |
| `im:auth:captcha_rl:{ip}` | zset | 60 秒 | 图形验证码生成频率 | P1-02 2.5 节 |
| `im:auth:login_fail:{username}:{ip}` | zset | 600 秒 | 登录失败次数（用户名 + IP） | P1-01 2.6 节 |
| `im:auth:login_fail_ip:{ip}` | zset | 600 秒 | 登录失败次数（IP） | P1-01 2.6 节 |
| `im:auth:revoked:{sessionId}` | string | access token 有效期（900 秒） | 被吊销的登录会话 | P1-01 2.9 节 |
| `im:msg:send_rl:{userId}` | zset | 10 秒 | 发消息频率 | P1-04 2.4 节 |
| `im:conv:create_rl:{userId}` | zset | 3600 秒 | 新建会话频率 | P1-04 2.2、2.3 节 |
| `im:presence:{userId}` | zset | 60 秒，各进程每 20 秒续期 | 在线状态：成员为连接 sid，分数为该记录的过期时间 | P1-04 2.12 节 |
| `im:ops:cleanup:{date}` | string | 3 天 | 当天（北京时间）的定时清理已投递，值为投递的 worker；多个 worker 只投递一次 | P3-05 第 2 节 |
| `im:ai:quota:user:{userId}:{date}` | string | 2 天 | AI 助手每人每天的触发次数（北京时间日期） | P3-06 4.2 节 |
| `im:ai:quota:all:{date}` | string | 2 天 | AI 助手全站每天的调用次数 | P3-06 4.2 节 |
| `im:socketio` | Pub/Sub 频道 | — | Socket.IO 跨进程广播（`AsyncRedisManager`） | P1-04 3.1 节 |
| `im:realtime:control` | Pub/Sub 频道 | — | 进程间控制消息：断开被吊销会话的连接 | P1-04 3.7 节 |

新增键时先在本表登记，再实现。

### 3.2 过期

- **每个键都必须设置过期时间**，写入和设置过期在同一条命令（`SET ... EX`）或同一个 Lua 脚本中完成，不能分两次往返（中间失败会留下永不过期的键）。
- Redis 配置 `maxmemory-policy noeviction`：内存满时写入报错，而不是悄悄淘汰键。吊销记录被淘汰会让已退出的令牌重新可用，这比报错更危险。
- `maxmemory` 本地与生产均设为 100 MB（阶段路线第 6 节的预算）。P1 的键都很小且会过期，正常使用远达不到上限。

## 4. 数据丢失与故障时的行为

| 用途 | Redis 数据丢失（如重启、清空）的后果 | Redis 不可用时 |
|---|---|---|
| 图形验证码 | 已发出、尚未提交的验证码失效，用户换一张即可 | **拒绝**：生成和校验都返回 503000。没有存储就无法校验，放行等于没有验证码 |
| 登录失败计数 | 计数清零，攻击者多试几次 | **拒绝**：登录返回 503000。登录本身还需要验证码，同样不可用 |
| access token 吊销 | 最近 15 分钟内被吊销的会话，其未过期的 access token 恢复可用，最长 15 分钟；refresh token 仍然无法使用（以 MySQL 的 auth_sessions 为准） | **放行**并记录 ERROR 日志：吊销检查失败时按“未吊销”处理，退化为引入 Redis 之前的行为（PRD 3.3 原本接受的 15 分钟窗口），不让整个 API 因 Redis 故障而不可用 |
| 发消息、新建会话限流 | 计数清零 | **放行**并记录 WARNING 日志：限流只是保护措施，不能因为它让聊天不可用 |
| Socket.IO 广播 | 广播中途丢失的消息由客户端按 seq 补齐 | 跨进程广播失败，只记录日志；客户端重连后补齐（阶段路线 2.1 节：Pub/Sub 不保证送达） |
| 控制消息 | 丢失的“断开连接”由令牌到期断开兜底（最长 15 分钟）；该连接上的新请求仍会被吊销检查拒绝 | 同左 |
| 在线状态 | 所有人暂时显示离线；各进程每 20 秒续期时重新加入自己的连接，最多 20 秒恢复 | **放行**并记录 WARNING 日志 `presence_skipped`：连接和接口照常，好友一律显示离线，不推送上下线 |

“拒绝”统一返回 503000 SERVICE_UNAVAILABLE，msg 为“服务暂不可用，请稍后重试”，并记录 ERROR 日志 `redis_unavailable`（字段 operation、error 异常类名）。

## 5. 原子性

- 读改写在一条命令或一个 Lua 脚本内完成，不在 Python 中先读再写。例如验证码校验用 `GETDEL`，保证同一验证码只能被一个请求取走。
- 滑动窗口限流统一用 `app/core/rate_limit.py` 的 `SlidingWindowLimiter`，基于 zset 和 Lua 脚本：
  - `hit(key, limit, window)`：清理窗口外的记录 → 计数 → 未超限则记一次并刷新过期时间 → 返回 None；超限返回需等待的秒数（向上取整）。整个过程在一个脚本内，并发请求不会同时通过最后一个名额。
  - `check(key, limit, window)`、`add(key, window)`：登录失败计数需要“先检查，失败时才记录”，分开提供。`check` 只检查不记录，窗口内已有 limit 条时返回需等待的秒数（倒数第 limit 条移出窗口的时间）；`add` 无条件记一次并刷新过期时间。
  - `hit_or_skip(key_prefix, key_id, limit, window)`：同 `hit`，但 Redis 不可用时放行并记录 WARNING `rate_limit_skipped`。只用于第 4 节中“放行”的用途（发消息、新建会话）；验证码、登录失败计数不能用它。
  - 时间取 Redis 服务端的 `TIME`，多个进程之间没有时钟偏差。
  - zset 的成员为“时间戳 + 随机后缀”，同一微秒的两次记录不会合并。
- Lua 脚本用 `register_script` 注册，按 SHA 调用。

## 6. 安全

- Redis 不对公网开放：本地只映射到 127.0.0.1（WSL 的 Docker 端口转发到 Windows 的 localhost），生产只在 Docker 内部网络中可见，不映射端口。
- 生产环境设置密码，通过 `REDIS_URL` 传入，不写入仓库。
- 日志不记录 Redis 中的值（验证码答案）和含凭据的 `REDIS_URL`。

## 7. 测试

- 测试连接真实的 Redis，不用假实现：`tests/conftest.py` 设置 `REDIS_URL=redis://127.0.0.1:6379/15`，使用 15 号库，与开发用的 0 号库隔离。
- 每个测试开始前 `FLUSHDB`（只清 15 号库）。
- 需要 Redis 的测试与需要 MySQL 的测试一样标记为 `db`；Redis 不可用时这些测试失败而不是跳过，避免误以为通过。
- 故障行为（第 4 节）的测试用一个指向不存在端口的客户端模拟 Redis 不可用。

## 8. 本地与部署

- 本地：`infra/local/compose.yaml` 增加 `redis:8` 服务，命令行参数 `--maxmemory 100mb --maxmemory-policy noeviction`，端口 `127.0.0.1:6379:6379`，不开持久化之外的特殊配置（默认 RDB 快照即可，数据丢失可以接受）。也可以在 WSL 的 Docker 中单独运行同样配置的容器。
- 生产：随部署方案（P1-07）以 Docker Compose 运行，内存预算 < 100 MB（阶段路线第 6 节）。
