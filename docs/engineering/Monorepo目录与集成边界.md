# 12｜Monorepo 目录与集成边界

## pnpm workspace 可行吗？

可行，但 pnpm 只管理 JavaScript/TypeScript 包。Vue 前端、共享 TypeScript API client 和商城 MKSaas 都可以加入 pnpm workspace；FastAPI 的 Python 依赖由 uv 管理。

pnpm workspace 通过仓库根目录的 pnpm-workspace.yaml 声明成员；当前注册了正式 Vue 应用 apps/web、商城 apps/mksaas、共享类型包 packages/api-client 和独立学习示例 examples/vue-client。正式 FastAPI 应用 apps/server 由 uv 管理，不需要 pnpm 包清单。

MKSaas 的源码在 apps/mksaas（Next.js 15 + Better Auth + Drizzle + PostgreSQL），放在仓库内是为了维护集成边界和本地联调，它仍是独立系统：有自己的数据库、认证、依赖与部署方式。宿主只通过已定义的 HTTP 接口、iframe 和 SSO 与它交互，不直接连接它的 PostgreSQL（见 [P1-05](../design/P1-05-MKSaas用户同步.md) 与 [ADR-008](../design/adr/ADR-008-用户表以主站为唯一来源.md)）。

参考：[pnpm Workspaces](https://pnpm.io/workspaces) · [uv Workspaces](https://docs.astral.sh/uv/concepts/projects/workspaces/)。

## 当前目录结构

文档按用途分为 PRD、工程、学习资料和归档四个子目录，入口见 docs/README.md。正式应用与商城都在仓库内，各自使用独立的数据库与依赖；宿主侧的 MKSaas 适配代码在 apps/server/app/modules/integrations/mksaas。

~~~text
im-mall-platform/
├── .git/                       # Git 仓库
├── .gitignore
├── README.md                   # 项目入口
├── package.json                # pnpm workspace 根包与 oxlint/oxfmt 脚本
├── .oxlintrc.json / .oxfmtrc.json  # 前端 lint 与格式化配置
├── pnpm-workspace.yaml         # 注册 apps/web、apps/mksaas、共享包与 Vue 学习示例
├── pnpm-lock.yaml              # pnpm 生成的 workspace lockfile
├── apps/
│   ├── server/                 # FastAPI 基座（uv、Alembic、按领域划分的 app/modules）
│   ├── mksaas/                 # 商城：Next.js 15 + Better Auth + Drizzle + PostgreSQL
│   └── web/                    # Vue 3 + Vite 基座（已注册 workspace）
├── packages/
│   └── api-client/
│       ├── package.json        # openapi-typescript 生成脚本
│       └── src/                # index.ts 与生成的 schema.d.ts
├── examples/
│   ├── README.md               # 示例启动说明
│   ├── compose.yaml            # 本地 PostgreSQL、Redis、RabbitMQ
│   ├── backend/                # 独立 Python/FastAPI 学习示例
│   └── vue-client/             # 已注册 pnpm workspace 的 Vue 学习客户端
├── integrations/
│   └── mksaas/                 # 预留：宿主侧 MKSaas adapter 的配置文件位置（代码在 server 的模块目录）
├── infra/
│   └── local/compose.yaml      # 第一阶段本地 MySQL（端口 3306）与 Redis
└── docs/
    ├── README.md               # 文档总入口与架构摘要
    ├── PRD/                    # 项目简介、阶段路线、多端规划、各阶段业务 PRD（P1…）
    ├── engineering/            # 工程文档（本文）
    ├── learning/               # 学习章节 00–10、backend-foundations
    └── archive/                # 已被取代的旧文档
~~~

## pnpm 配置分工

- 根 `package.json` 标记仓库为 private，记录项目名和当前 pnpm 版本。
- `pnpm-workspace.yaml` 设置 `nodeLinker: hoisted`：依赖安装为 npm 式的扁平 node_modules，不使用 `.pnpm` 虚拟仓库的软链接（`node_modules/.pnpm` 中只剩 pnpm 的安装记录）。版本冲突的依赖会嵌套在使用它的包下，例如 `packages/api-client/node_modules/typescript` 是 TS 5，根目录是 TS 6。从软链接结构切换时需删除所有 `node_modules` 后重新安装，否则残留的 `.bin` 入口会指向不存在的路径。
- `pnpm-workspace.yaml` 包含 `apps/web`、`apps/mksaas`、`packages/api-client` 和 `examples/vue-client`；默认 catalog 的 TypeScript 为 6（vue-tsc 依赖 JS 编译器 API，TS 7 不提供），`codegen` 命名 catalog 为代码生成单独锁定 TypeScript 5（openapi-typescript 要求 ^5）。
- `pnpm-workspace.yaml` 还沿用 Vitesse Lite 模板的两项设置：`trustPolicy: no-downgrade`（依赖新版本的发布可信度低于历史版本时安装失败，已核实的误报写入 `trustPolicyExclude` 并注明原因）和 `shellEmulator: true`（脚本跨平台一致）。
- `apps/web` 基于 Vitesse Lite 模板合并而来：保留文件路由、自动引入、UnoCSS 预设、vitest 与 vue-tsc；模板自带的 `pnpm-workspace.yaml`（`packages: []`，只用于存放 catalog 和设置）已拆解并入根目录，不在子包中保留，否则 pnpm 会把子包识别为独立的 workspace 根。ESLint、Git 钩子和 unplugin-vue-macros 未引入，代码规范沿用 oxlint 与 oxfmt。
- `packages/api-client` 用 openapi-typescript 从 FastAPI `/api/openapi.json` 生成类型，前端通过 `@im-mall/api-client` 引用，接口结构不在前后端重复维护。
- `examples/vue-client` 是教学用 Vue 客户端，可以运行和调用配套 FastAPI 示例；不等同于未来的 `apps/web`。
- `apps/web` 有自己的 `package.json`，已加入 workspace；前端 lint/格式化使用 oxc 系列（oxlint、oxfmt），配置在仓库根目录。
- `examples/backend` 是独立教学项目，以自己的 `pyproject.toml` 管理 Python 依赖；正式 FastAPI 应用在 `apps/server` 使用 `pyproject.toml` 和 `uv.lock`，Python lint 使用 ruff。
- FastAPI 的 Python 依赖集中放在 `apps/server`（FastAPI、SQLAlchemy/aiomysql/Alembic、pydantic-settings、httpx 等），不注册进 pnpm workspace。
- `apps/mksaas` 是独立商城：自己的 `package.json`、`.env`、Drizzle 迁移与 PostgreSQL，Next.js 开发服务器由 `pnpm dev:mall` 单独启动。它不参与根目录的 `pnpm lint` / `pnpm fmt`（使用自带的 Biome），也不被 Web 构建引用；唯一的联系是同步接口的 HTTP 契约，见 [P1-05](../design/P1-05-MKSaas用户同步.md)。

## 多端目标结构

后续会增加 Electron + Vue 3 桌面端和 React Native（Expo）移动端，三端与后端都放在本仓库中。目标结构如下，新目录在对应阶段创建，不提前建空壳：

~~~text
apps/
  server/       FastAPI（uv）
  web/          Vue 3 Web 端
  desktop/      Electron + Vue 3（P6）
  mobile/       React Native + Expo（P7）
packages/
  api-client/   三端共用的接口层，纯 TypeScript：生成的类型与错误码、事件类型、令牌管理、接口函数（已有）
  ui-vue/       可选：P6 时桌面端与 Web 差异较大，才把 store 和通用组件从 apps/web 抽出
~~~

- api-client 不依赖任何 UI 框架和平台 API，是三端共用的部分；状态用 Pinia 写在 apps/web/src/stores，桌面端复用，移动端用 React 的写法另外实现。分层见[前端架构方案](前端架构方案.md)。
- Turborepo 在 P6 引入，届时有多个前端应用和共享包；在此之前只使用 pnpm 的 --filter 与 -r。
- workspace 使用 nodeLinker: hoisted（扁平 node_modules），兼容 Electron 打包工具和 Expo Metro。

代码共享分层、认证差异、各端平台能力与验收标准见 [多端规划](../PRD/02-多端规划.md)。

## MKSaas 的集成边界与已确认契约

MKSaas 是 Next.js 商城（PostgreSQL + Better Auth），通过 iframe 嵌入、目标是用 SSO 免登录；宿主需要维护用户表。仓库内已有它的源码，因此宿主侧的接口契约由我们自己在两端同时定义并实现，不再等待第三方提供：

| 集成点 | 状态 | 说明 |
|---|---|---|
| 用户表同步 | 已实现 | 主站 → 商城，HMAC 签名 HTTP，幂等 upsert；映射、重试与对账见 [P1-05](../design/P1-05-MKSaas用户同步.md)，决策见 [ADR-008](../design/adr/ADR-008-用户表以主站为唯一来源.md) |
| 数据库隔离 | 已约定 | 宿主不连接商城 PostgreSQL；两库各自迁移、各自备份 |
| 商城自助注册 | 已关闭 | 用户只能来自主站同步；单独运行商城时用 `IM_MALL_ALLOW_SELF_SIGNUP=true` 恢复 |
| iframe 入口与地址 | 已实现 | 商城 URL 由构建配置给出，未配置/加载失败/被禁止嵌入都有回退，见 [P1-06](../design/P1-06-商城入口与SSO.md) |
| SSO 交接 | 已实现 | 一次性签名票据经 postMessage 交付，商城兑换 Better Auth 会话；票据不进 iframe URL、存储或日志，见 [P1-06](../design/P1-06-商城入口与SSO.md) |
| postMessage / Cookie | 已实现 | 握手页只接受精确 origin；Better Auth 会话 Cookie 要求主站与商城同一注册域 |
| 订单 API / 事件 | 不需要 | MVP 不依赖订单同步；需要时按新的契约单独加接口 |

原则不变：不猜测未定义的协议；新增集成点先在技术方案中写清契约，再在两端实现。宿主不直接连接 MKSaas PostgreSQL，不向 iframe URL 放长期宿主访问令牌。

## 后续落地顺序

1. ✓ 初始化 Vue app package 并注册到 pnpm workspace。
2. ✓ 在 `apps/server` 初始化 FastAPI 项目，并配置 uv。
3. ✓ 完成 IM 数据模型、历史 REST 和消息幂等写入。
4. ✓ 实现 Socket.IO 私聊/群聊（前端分层见[前端架构方案](前端架构方案.md)），再增加队列和调度（P3，通知经 Socket.IO 推送，不使用 SSE）。
5. ✓ 用户表同步（P1-05）；✓ 商城入口与 iframe SSO（P1-06）；下一步部署方案（P1-07）。
6. P6 建立 apps/desktop（按需抽出 packages/ui-vue）并引入 Turborepo；P7 建立 apps/mobile。

## 本章案例

将根目录 [pnpm workspace](../../pnpm-workspace.yaml)、[根 package.json](../../package.json)、[Python backend 包配置](../../examples/backend/pyproject.toml) 与本章目录图逐项对照。例子展示工具与代码边界，不重复创建一个平行 monorepo。
