# P1 技术方案：MKSaas 商城入口与 iframe SSO

- 版本：1.0
- 日期：2026-11-13
- 状态：已实现，本地已联调并验收（2026-11-24）；线上未启用商城（内存不足，见 P1-07 6.3 节），未验收
- 依据：[第一阶段 PRD](../PRD/P1-在线演示版.md) 3.8、3.3（令牌安全要求）、5.2、第 8 节验收 10～11；[P1-05 用户同步](P1-05-MKSaas用户同步.md)；[ADR-008](adr/ADR-008-用户表以主站为唯一来源.md)
- 读者：实现 agent、代码审阅者
- 变更记录：
  - 1.0（2026-11-13）：首版。商城入口、iframe 嵌入与一次性票据 SSO 一起实现；主站退出不联动商城退出（按需求决定，见第 10 节）。

## 0. 范围

| 覆盖 | 不覆盖 |
|---|---|
| 宿主导航入口与 `/mall` 页面：iframe 嵌入真实 MKSaas，未配置 / 加载失败 / 被禁止嵌入时的回退 | 商城内部页面与业务（商品、订阅、订单、支付） |
| 登录后在 iframe 内自动登录商城：一次性签名票据 → Better Auth 会话 | 主站令牌、密码或长期凭据交给商城 |
| 商城地址、是否嵌入、SSO 启动由环境配置控制 | 跨注册域的顶层兜底（第 10 节） |
| 票据单次使用、过期、错误分支 | 主站退出联动商城退出、商城密码登录策略 |

商城仍是独立系统：自己的数据库、认证与部署；宿主只经 iframe + 已定义的 HTTP / postMessage 契约交互。

## 1. 流程

```mermaid
sequenceDiagram
    autonumber
    participant U as 用户
    participant H as 宿主 /mall（Vue）
    participant A as 主站 API
    participant M as 商城握手页（iframe）
    participant B as 商城 /api/auth

    U->>H: 打开商城
    H->>M: iframe src = <MALL_BASE_URL>/auth/im-sso
    M->>M: 生成 nonce
    M-->>H: postMessage {type:"im-mall:ready", nonce}
    H->>H: 校验 origin / source
    H->>A: POST /api/v1/integrations/mksaas/sso-tickets {nonce}（Bearer）
    A-->>H: 201 {ticket, expiresIn}
    H-->>M: postMessage {type:"im-mall:ticket", ticket, nonce}（精确 targetOrigin）
    M->>B: POST /api/auth/im-mall/sso {ticket, nonce}（同源）
    B->>B: 验签 → 查用户 → jti 单次使用 → 建 Better Auth 会话 + Set-Cookie
    B-->>M: {ok:true, redirect}
    M-->>H: postMessage {type:"im-mall:signed-in"}
    M->>M: location.replace(redirect)
```

关键点：票据只出现在 **postMessage** 与请求体里，不进入 iframe URL、浏览器历史、localStorage/sessionStorage 或日志；宿主令牌与密码始终不离开主站。

## 2. 票据契约

```
ticket = v1.<base64url(payload)>.<base64url(HMAC-SHA256(secret, "v1."+payload))>
```

payload 为按键名排序、无多余空白的 UTF-8 JSON（Python `json.dumps(sort_keys=True, separators=(",", ":"), ensure_ascii=False)` 与 JS 侧无需重新序列化即可验签）：

| 字段 | 说明 |
|---|---|
| `iss` | 固定 `im-mall` |
| `aud` | 固定 `im-mall-sso` |
| `sub` | 主站用户 ID（UUIDv7） |
| `email` | 与同步一致的商城邮箱；演示账号为 `{username}@demo.invalid` |
| `nonce` | 商城握手页生成，兑换时必须一致（绑定发起握手的 iframe） |
| `jti` | 32 位 hex，商城用唯一约束保证单次使用 |
| `iat` / `exp` | 秒级时间戳；有效期 `MALL_SSO_TICKET_TTL_SECONDS`（默认 60，允许 30～300） |

验签规则：版本与格式 → HMAC 常量时间比较 → JSON 结构与字段格式（zod）→ `exp` 未过期、`iat` 不超过当前 +30 秒、TTL 不超过 300 秒 → nonce 一致。密钥为两端共享的 `MALL_SSO_SECRET` / `IM_MALL_SSO_SECRET`（≥32 字符），与同步密钥分开，便于独立轮换。

## 3. 主站实现

| 位置 | 职责 |
|---|---|
| `app/core/config.py` | `MALL_SSO_ENABLED`、`MALL_SSO_SECRET`、`MALL_SSO_TICKET_TTL_SECONDS`；开启时缺密钥启动失败 |
| `app/modules/integrations/mksaas/sso.py` | 票据载荷与签名 |
| `app/modules/integrations/mksaas/schemas.py` | `MallSsoTicketRequest`（nonce 16～64 位 `[A-Za-z0-9_-]`）、`MallSsoTicket` |
| `app/modules/integrations/mksaas/router.py` | `POST /api/v1/integrations/mksaas/sso-tickets` |
| `app/api/router.py` | 注册 integrations 路由 |

接口：需登录（`CurrentUserDep`），成功 201，`Cache-Control: no-store`，`data = {ticket, expiresIn}`；未开启 SSO 返回 503000，参数错误 422000，未登录 401xxx。日志只记录 `user_id`，不记录票据。

## 4. 商城实现

| 位置 | 职责 |
|---|---|
| `src/integrations/im-mall/sso-ticket.ts` | 票据验签（Node crypto、常量时间比较、zod 校验） |
| `src/integrations/im-mall/sso-plugin.ts` | Better Auth 插件端点 `POST /api/auth/im-mall/sso`：验签、查用户、单次使用、建会话 |
| `src/lib/auth.ts` | 注册插件；`trustedOrigins` 来自 `IM_MALL_TRUSTED_ORIGINS` |
| `src/components/auth/im-sso-client.tsx` | 握手页客户端：生成 nonce、收发 postMessage、调用兑换、跳转 |
| `src/app/[locale]/auth/im-sso/page.tsx` | 握手页路由（公开，不在 protectedRoutes 中） |
| `src/db/schema.ts` + `migrations/0007_*` | `im_mall_sso_ticket(jti PK, user_id, used_at)` |

兑换顺序：校验配置 → 验签 → 按 `sub` 查用户，找不到再按 `email` 查（邮箱关联账号）→ 已停用返回 403 → `INSERT jti`（唯一冲突即重放）→ 清理一天前的记录 → `internalAdapter.createSession()` + `setSessionCookie()`。

用户不存在时返回 `user_not_synced`，**不在商城创建用户**：用户表唯一来源仍是主站，同步通常数秒内到达。

## 5. 宿主前端实现

- `VITE_MALL_URL` 提供商城地址（`platform/index.ts`）；iframe 指向 `<地址>/auth/im-sso`。
- `mall.vue` 状态：`pending → signed-in / unavailable`；只接受 `event.origin === 商城 origin` 且 `event.source === iframe.contentWindow` 的消息；每次 ready 只签一张票。
- 页面展示“正在登录商城…”→ 成功后绿色“已登录 · 昵称”，失败后黄色“游客浏览”并提示（停用、未同步、Cookie 被拦等）。
- 商城握手页 5 秒没等到票据，或宿主签发失败时，原地显示失败状态与重试按钮，不在 iframe 内跳转（避免破坏宿主的嵌入状态）；宿主 8 秒兜底把状态切为游客态。
- 新窗口打开商城时没有宿主 iframe，SSO 页按失败处理，显示刷新提示，不自动跳转。

## 6. 配置

主站 `apps/server/.env`：

| 变量 | 默认 | 说明 |
|---|---|---|
| `MALL_SSO_ENABLED` | false | 开启 iframe SSO |
| `MALL_SSO_SECRET` | 无 | 与商城 `IM_MALL_SSO_SECRET` 相同，≥32 字符 |
| `MALL_SSO_TICKET_TTL_SECONDS` | 60 | 票据有效期（30～300 秒） |
| `MALL_BASE_URL` | 无 | 商城地址，entry/iframe 由前端构建变量给出，同步与联调仍使用它 |

商城 `apps/mksaas/.env`：

| 变量 | 默认 | 说明 |
|---|---|---|
| `IM_MALL_SSO_SECRET` | 无 | 与主站 `MALL_SSO_SECRET` 相同；缺失时兑换返回 503 |
| `IM_MALL_SSO_REDIRECT` | `/dashboard` | 兑换成功后的落点 |
| `IM_MALL_TRUSTED_ORIGINS` | 空 | 额外允许的 Origin（逗号分隔）；本地把 `http://127.0.0.1:3000` 加入，避免 `NEXT_PUBLIC_BASE_URL` 与 iframe 地址不一致时 Origin 校验失败 |

前端 `apps/web/.env`：`VITE_MALL_URL=http://127.0.0.1:3000`（只作为商城根地址，不要带路径）。

## 7. Cookie 与部署前提

- Better Auth 会话 Cookie 为 `SameSite=Lax`：主站与商城必须**同一注册域**（如 `im.example.com` + `mall.example.com`，本地同为 `127.0.0.1`），iframe 内才会携带；不同域会被浏览器的第三方 Cookie 策略拦截，表现为“兑换成功但一刷新又退出”。
- 兑换后握手页直接跳转；若浏览器拦截 Cookie，商城的会话检查会让页面回到登录页，宿主显示游客态。跨注册域的场景需要顶层窗口 + `window.opener` 的兜底流程，P1 不做。
- 生产必须 HTTPS；Cookie 的 `Secure` / `__Secure-` 前缀由 Better Auth 处理。

## 8. 错误约定

| 场景 | 商城响应 | 宿主表现 |
|---|---|---|
| 票据格式 / 签名 / 过期 / 重放 / nonce 不符 | 400/401 `invalid_ticket`、`invalid_signature`、`ticket_expired`、`ticket_replayed`、`invalid_nonce` | 游客态，提示可重试 |
| 主站用户尚未同步 | 404 `user_not_synced` | 提示稍后重试 |
| 商城账号已停用 | 403 `account_disabled` | 提示账号停用 |
| 商城未配置密钥 | 503 `sso_not_configured` | 游客浏览 |
| 主站未开启 SSO | 503000 | 握手页显示失败并可重试 |

## 9. 测试与联调记录（2026-11-13）

自动化：

- 后端 `tests/test_mall_sso.py`：载荷字段、签名、TTL 边界、未开启配置、端点鉴权、503、nonce 校验（8 个用例）；全量 `uv run pytest` 297 passed。
- 商城侧无测试框架，用 `tsc --noEmit`、Biome 与真实接口联调；验签的错误分支用 Python 构造票据覆盖。
- 前端 `pnpm typecheck:web`、`pnpm test:web`（56 passed）、api-client 测试 25 passed。

联调（MySQL / PostgreSQL / Redis、API 8000、商城 dev 3000、Web 5174）：

1. 登录 alice → `/mall`：iframe 自动进入 `/dashboard`，右上角显示“已登录 · Alice 商城演示”，确认会话 Cookie 写入。
2. 同一票据第二次兑换：401 `ticket_replayed`。
3. 过期票据：401 `ticket_expired`；篡改签名：401 `invalid_signature`；nonce 不符：401 `invalid_nonce`。
4. 未知用户：404 `user_not_synced`。
5. 首次打开约 2.5 秒（Next dev 首次编译占大部分）；预热后握手 + 兑换 < 300ms。

## 10. 未实现与后续

- **主站退出不联动商城**（按需求决定）：商城会话独立，7 天后自然过期；需要时增加签名 `sessions/revoke` 接口，在主站退出后调用。
- **跨注册域**：需要顶层窗口 + opener postMessage 的兜底，复用同一票据与兑换端点。
- **商城密码登录**：同步账号没有密码，SSO 是主要入口；是否禁用“忘记密码”给同步账号设本地密码，仍按 P1-05 的取舍留待后续决定。
- **重复打开会新增会话**：每次握手都创建新商城会话，未做会话复用；会话量大时可优化。

## 11. 验收清单

1. 未开启 `MALL_SSO_ENABLED` 时，`/mall` 以游客身份打开商城，不出现 5xx，宿主提示“游客浏览”。
2. 开启后登录任一主站账号，进入 `/mall` 数秒内显示“已登录 · 昵称”，商城内为对应账号。
3. 刷新页面或重新登录后仍能自动登录。
4. 同一票据重复兑换失败；过期、签名错误、nonce 不符均被拒绝。
5. 停用账号、未同步账号有明确提示，不会在商城创建新用户。
6. 票据不出现在 iframe URL、浏览器存储、日志与错误信息中；消息监听校验 origin 与 source。
7. 商城不可达或禁止嵌入时，宿主显示失败原因并可新窗口打开。
