# ADR-006：主键使用 UUIDv7，以 CHAR(36) 存储

## 状态

已接受（2026-11-09）。在实现 [P1-03 好友](../P1-03-好友.md) 之前完成迁移（见“落实”一节）；[P1-01](../P1-01-演示登录与认证.md) 1.6、[P1-02](../P1-02-邮箱注册.md) 1.5 与[接口规范](../../engineering/接口规范.md) 1.2 已按本决策修订。

## 背景

P1-01、P1-02 的主键有三种形式：users、refresh_tokens、email_verification_codes 为 `BIGINT AUTO_INCREMENT`，auth_sessions 为 `uuid4().hex`（`CHAR(32)`）。P1-03 好友开始，用户 ID 会出现在接口路径和查询结果中（`DELETE /friends/{userId}`、查找用户），后续的会话、消息也一样。自增 ID 有几个问题：

- 可被枚举和推测：从自己的 ID 能推出其他用户的 ID 和注册总量。
- 必须先写库才知道 ID：插入子表前要 `flush()`（现在的 `start_session()` 就是这样），以后客户端想预先生成 ID（如离线草稿）也做不到。
- 多环境、多实例合并数据时会冲突。

同时，主键形式不统一，新模块没有可以照搬的约定。

## 决策

1. **所有表的主键**（以及引用它们的外键）使用 UUIDv7，包括现有的 users、auth_sessions、refresh_tokens、email_verification_codes，以及以后的所有表。由多个外键组成的复合主键（如 friendships）不另加 ID 列。
2. **由应用生成**：`app/db/ids.py` 提供 `new_id() -> uuid.UUID`，内部调用 Python 3.14 标准库的 `uuid.uuid7()`。ORM 模型用 `default=new_id`。不使用数据库默认值：MySQL 没有生成 UUIDv7 的函数，`UUID()` 是 v1。
3. **存储为 `CHAR(36) CHARACTER SET ascii COLLATE ascii_bin`**，内容为小写、带连字符的标准形式（如 `01a1bf7e-7247-75b0-af5b-93a377af7f94`）：
   - `ascii` 字符集：每个字符 1 字节，索引键 36 字节；用默认的 utf8mb4 时，索引按每字符 4 字节计算，键长 144 字节。
   - `ascii_bin` 排序规则：按字节比较，比按语言规则比较快；小写十六进制的 ASCII 顺序与数值顺序一致，所以**按字符串排序就是按生成时间排序**。
   - 列类型统一用 `app/db/types.py` 的 `UuidStr`（TypeDecorator）：Python 侧为 `uuid.UUID`，写入时转为小写标准字符串，读出时还原为 `uuid.UUID`；传入非 UUID 时报错。
4. **接口中为字符串**：JSON 中的 ID 字段、路径参数、查询参数都是小写带连字符的 UUID 字符串。路径和查询参数用 `uuid.UUID` 类型声明，格式不对时返回 422000。前端类型由 OpenAPI 生成为 `string`。
5. **JWT**：`sub` 为用户 ID 的 UUID 字符串，`sid` 为登录会话 ID 的 UUID 字符串，校验时两者都必须能解析为 UUID，否则 401002。`jti` 不是主键，仍用 `uuid4().hex`（完全随机）。
6. **排序与游标**：UUIDv7 的前 48 位是毫秒时间戳；Python 的 `uuid7()` 在同一毫秒内用计数器保证同一进程内单调递增。需要“按创建顺序”的列表可以直接按 id 排序，游标分页可以用 id 作为游标。跨进程同一毫秒生成的 ID 之间顺序不确定，但仍然唯一，不影响分页的正确性。
7. **Python 版本**提高到 3.14（`requires-python = ">=3.14"`，ruff `target-version = "py314"`），以使用标准库的 `uuid7()`，不引入第三方库。PRD 4.1 同步修改。

## 影响

### 正面

- ID 不可枚举：UUIDv7 除时间戳外有 74 位随机数，无法从一个 ID 推出别的 ID。
- 插入前就有 ID：构造子表行时直接引用父表的 ID，不依赖数据库回填。
- 与 UUIDv4 不同，UUIDv7 按时间递增，新行总是追加在 InnoDB 聚簇索引的末尾，不会造成页分裂和随机写。
- 全项目只有一种主键形式，新模块照搬即可。

### 负面

- 主键从 8 字节变为 36 字节。InnoDB 的二级索引都包含主键，每个二级索引条目也随之变大。选择 CHAR(36) 而不是 BINARY(16)（16 字节）是为了在数据库客户端里直接可读、可复制，接受这部分空间代价。P1 的数据量下差异可以忽略；数据量大时可以再评估迁移到 BINARY(16)。
- ID 暴露了创建时间（精确到毫秒）。用户 ID 暴露注册时间，可以接受。
- 需要 Python 3.14。部署镜像使用对应版本即可。
- 迁移时 MySQL 的 DDL 不在事务中执行，中途失败时表可能停在中间状态，执行前需要备份。

## 落实

作为独立的一步，在 P1-03 之前完成，完成后 ruff、pytest、前端 lint、typecheck、test 全部通过：

| 位置 | 改动 |
|---|---|
| apps/server/pyproject.toml | `requires-python = ">=3.14"`，ruff `target-version = "py314"` |
| app/db/ids.py | 新增 `new_id()` |
| app/db/types.py | 新增 `UuidStr` |
| users、auth、模型 | 四张表的主键与外键改为 `UuidStr`，`default=new_id`；列注释写明“UUIDv7” |
| alembic | 新迁移 `use uuidv7 primary keys`，保留数据：每张表新增 UUID 列，按 (created_at, 旧 id) 顺序生成 UUIDv7（时间戳取自 created_at，严格递增），用 JOIN 映射外键，再删旧列、改名、重建主键和外键。登录会话和 refresh token 一并保留，旧 access token 失效后客户端自动刷新即可。downgrade 同样保留数据 |
| app/modules/auth/tokens.py | `sub`、`sid` 按 UUID 生成与校验；`AccessClaims.user_id`、`session_id` 改为 `uuid.UUID` |
| app/modules/auth/service.py | 会话 ID 改用 `new_id()` |
| app/modules/users/schemas.py | `CurrentUser.id` 为 `UUID` |
| 日志 | `user_id`、`session_id` 等字段输出 UUID 字符串 |
| 测试 | 依赖整数 ID 的断言和构造数据改为 UUID；新增 `UuidStr` 往返与非法值用例、`new_id()` 单调性用例、`sub` 不是 UUID 时 401002 的用例 |
| packages/api-client | 重新生成 OpenAPI 类型 |
| README | Python 3.14；本地库需要执行迁移并重新执行种子脚本 |

## 考虑过的其他方案

**保持 BIGINT 自增**
- 优点：最小、最快，不需要迁移。
- 否决原因：可枚举，插入前拿不到 ID，见“背景”。

**UUIDv4**
- 优点：完全随机，不暴露时间。
- 否决原因：随机插入导致 InnoDB 聚簇索引页分裂和随机写；不能按 ID 排序代替按时间排序。

**UUIDv7 存为 BINARY(16)**
- 优点：16 字节，索引最小、比较最快。
- 否决原因：数据库客户端中显示为二进制，查看和手动维护数据都要 `BIN_TO_UUID()`。P1 的数据量下，可读性比空间更重要。

**雪花算法（64 位整数）**
- 优点：8 字节，有序。
- 否决原因：需要分配和协调机器号；超过 2^53 后在 JavaScript 中丢失精度，接口里仍要输出为字符串。

## 参考

- RFC 9562：Universally Unique IDentifiers（UUID Version 7）
- Python 3.14 文档：`uuid.uuid7()`
- MySQL 9 参考手册：The CHAR and VARCHAR Types；Character Sets and Collations（ascii、ascii_bin）
- [ADR-001](ADR-001-登录会话表与sid声明.md)（sid 声明）
