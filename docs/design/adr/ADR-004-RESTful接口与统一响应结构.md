# ADR-004：RESTful 接口与统一响应结构

## 状态

已接受（2026-11-04）。规范见 [接口规范](../../engineering/接口规范.md)，落实在 [P1-01 演示登录与认证](../P1-01-演示登录与认证.md) 1.2。

## 背景

P1-01 1.1 按 PRD 3.7 实现了 OAuth 2.0（RFC 6749）风格的认证接口：

- 登录和刷新共用 `POST /api/auth/token`，以表单提交 `grant_type`，响应字段为 snake_case 的 `access_token` 等；退出为 `POST /api/auth/logout`。
- 失败时返回 `{"error": {"code": "invalid_grant", "message": "..."}}`，成功时直接返回资源对象，两者结构不同。
- 错误码是字符串，没有集中定义；分页格式和请求 ID 的返回方式也没有约定。

后续阶段还有会话、消息、商城入口等几十个接口，以及桌面端、移动端两个新客户端。在此之前需要定下全项目统一的接口风格，否则每份方案各写一套。

## 决策

1. **接口按 RESTful 风格设计，资源优先。** 确实不属于资源增删改查的操作（登录、退出、刷新令牌等）允许写成动作接口：一律用 POST，动词作为路径的最后一段，并在接口规范 2.2 节登记。
2. **所有响应使用统一结构 `{code, data, msg, requestId}`。** 成功时 code 为 0；HTTP 状态码照常使用，不是一律返回 200。
3. **错误码为 6 位整数 `HHH M NN`**（HTTP 状态码 + 模块 + 序号），后端 `ErrorCode` 枚举是唯一来源，前端常量由脚本生成。
4. **业务接口加版本前缀 `/api/v1`。** 健康检查和 Socket.IO 不加版本号。
5. **认证接口改为：**

   | 操作 | 接口 |
   |---|---|
   | 登录 | `POST /api/v1/auth/login`，JSON `{username, password}` |
   | 刷新 | `POST /api/v1/auth/refresh`，JSON `{refreshToken}` |
   | 退出 | `POST /api/v1/auth/logout`，JSON `{refreshToken}` |

   令牌对为 camelCase：`{accessToken, tokenType, expiresIn, refreshToken}`。令牌本身的格式、轮换、宽限期、会话表都不变（ADR-001～003 仍然有效）。

6. **OpenAPI 安全方案从 OAuth2 密码模式改为 HTTP Bearer。**

## 影响

### 正面

- 前端只需一套解析逻辑：读 `code` 判断成败，读 `data` 取结果，读 `msg` 展示提示。
- 错误码的前三位就是 HTTP 状态码，后端只传错误码，不会出现状态码与错误码不一致。
- `requestId` 出现在每个响应中，用户报错时可以直接按请求号查日志。
- 版本前缀让桌面端、移动端不必与服务端同步升级。
- 列表统一放在 `rows` 中，以后由不分页改为分页时，响应结构不变。

### 负面

- 不再兼容 OAuth 2.0 令牌接口：第三方 OAuth 客户端库无法直接对接。本项目只有自有的第一方客户端，没有这个需求；以后接入第三方客户端时，按 PRD 3.7 的说明另行实现授权码 + PKCE 端点。
- /api/docs 的 Authorize 不能再一键用户名密码登录：需要先调用登录接口，再把 accessToken 粘贴到 Authorize。
- 与 PRD 3.7 的字面要求冲突，已同步修改 PRD（1.2）。

### 中性

- 不使用 204，DELETE 和退出都返回 200 加 `data: null`。
- 反向代理自身产生的错误页不是统一结构，客户端需要按 HTTP 状态码兜底（接口规范第 9 节）。

## 考虑过的其他方案

**保持 OAuth 2.0 令牌接口，只给其他接口加统一结构**
- 优点：Swagger 的 OAuth2 密码模式可以继续使用，符合 RFC 6749。
- 否决原因：认证接口与业务接口两套格式，前端要写两套解析逻辑；而本项目没有第三方客户端，从 OAuth 兼容性中得不到实际收益。

**认证接口也严格按资源建模（`POST /auth/sessions` 登录、`DELETE /auth/sessions/current` 退出）**
- 优点：完全没有动词路径。
- 否决原因：登录、退出本质上是动作，硬套成“登录会话”资源读起来不直观；`DELETE` 携带请求体在部分代理和客户端中支持不好，改用 access token 识别会话又会让过期时的退出多一次刷新。

**所有响应一律返回 HTTP 200，只用 code 区分成败**
- 优点：部分客户端框架处理起来简单。
- 否决原因：不符合 RESTful；网关、监控、缓存都依赖 HTTP 状态码；客户端的“401 刷新后重试”规则也依赖它。

**错误码使用字符串（如 `invalid_grant`）**
- 优点：在日志中可读性更好。
- 否决原因：整数码可以直接从前三位推出 HTTP 状态码并按模块分段；可读性由常量名和 msg 补足。

## 参考

- [接口规范](../../engineering/接口规范.md)
- [第一阶段 PRD](../../PRD/P1-在线演示版.md) 3.7
- Google API Design Guide：Custom Methods（资源优先、动作例外的做法）
