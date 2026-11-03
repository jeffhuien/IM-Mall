# IM + 商城后端学习项目

这份仓库用于在三周内按自己的节奏学习并规划一个 FastAPI + Vue IM 项目，商城部分以 iframe 接入外部 MKSaas。

- 文档总入口：[docs/README.md](docs/README.md)
- 项目简介、背景与目标：[docs/PRD/00-项目简介.md](docs/PRD/00-项目简介.md)
- 第一阶段开发范围与验收：[docs/PRD/P1-在线演示版.md](docs/PRD/P1-在线演示版.md)
- PRD 与规划索引（阶段路线、多端规划、各阶段 PRD）：[docs/PRD/README.md](docs/PRD/README.md)
- 学习资料：[docs/learning/README.md](docs/learning/README.md)
- 按 docs 知识点组织的 IM + MKSaas 案例：[examples/README.md](examples/README.md)

正式应用在 apps/server（FastAPI，uv 管理）和 apps/web（Vue 3，pnpm workspace 成员）。目前只完成项目基座：配置校验、日志与请求 ID、统一错误结构、数据库会话、Alembic、健康检查、前端路由与请求封装；登录、会话、消息、实时通信和商城入口等业务尚未实现。examples/ 仍是独立学习案例，不作为正式应用模板。

## 目录

~~~text
apps/server/               FastAPI 模块化单体
  app/core/                配置（pydantic-settings）、日志、统一错误结构
  app/db/                  DeclarativeBase、异步引擎/会话、模型注册（供 Alembic）
  app/api/                 公共依赖与 /api 路由汇总
  app/modules/             领域模块：auth、users、conversations、messages、realtime、integrations、operations
  alembic/                 数据库迁移
  tests/                   pytest
apps/web/                  Vue 3 + TypeScript + Vite，基于 Vitesse Lite 模板
  src/pages/               文件路由：此目录下的 .vue 文件即页面，路由类型生成到 src/typed-router.d.ts
  src/composables/         组合式函数，导出内容自动引入（vue、@vueuse/core、vue-router 的 API 同样自动引入）
  src/api/http.ts          唯一 REST 出口：同源 /api、携带 Cookie、解析统一错误
  src/styles/              全局样式；element/ 下为 Element Plus 主题变量覆盖（SCSS）
  test/                    vitest 测试
  uno.config.ts            UnoCSS 配置（Wind4、属性化写法、图标）
packages/api-client/       从 FastAPI OpenAPI 生成的共享类型（src/schema.d.ts 为生成文件）
infra/local/compose.yaml   本地 MySQL（第一阶段唯一基础设施依赖）
~~~

## 本地运行

前置：uv、pnpm 12、Node 24、Docker（可在 WSL 中运行）。

1. 准备 MySQL（9.x，utf8mb4）。二选一：

   - 新环境：用仓库编排启动（宿主端口 3307，库 im_mall，用户 im_mall / local-only，仅限本地）：

     ~~~bash
     docker compose -f infra/local/compose.yaml up -d --wait
     ~~~

   - 已有 MySQL：创建 im_mall 库（utf8mb4）和只授权该库的专用账号，不要让应用使用 root：

     ~~~sql
     CREATE DATABASE im_mall CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
     CREATE USER 'im_mall'@'%' IDENTIFIED BY '<随机密码>';
     GRANT ALL PRIVILEGES ON im_mall.* TO 'im_mall'@'%';
     ~~~

   Docker 跑在 WSL 时，在 WSL 中进入仓库目录（如 /mnt/g/后端学习/im-mall-platform）执行命令；Windows 侧通过 127.0.0.1 加端口访问。WSL 空闲时会自动关闭、数据库随之停止，重新进入 WSL 后设置了 restart 策略的容器会自动启动。

2. 启动 API：

   ~~~bash
   cd apps/server
   cp .env.example .env        # 按说明替换 SESSION_SECRET
   uv sync
   uv run alembic upgrade head
   uv run uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
   ~~~

   接口文档：http://127.0.0.1:8000/api/docs（production 环境关闭）。

3. 启动 Web（仓库根目录）：

   ~~~bash
   pnpm install
   pnpm dev:web               # http://127.0.0.1:5173，/api（含 /api/socket.io）代理到 8000
   ~~~

   首页显示 API 存活与数据库就绪状态，用于确认基座链路。

## 环境变量（apps/server/.env）

| 变量 | 必填 | 说明 |
|---|---|---|
| DATABASE_URL | 是 | 必须是 mysql+aiomysql:// 连接串，建议带 ?charset=utf8mb4；连接建立时会话时区固定为 UTC |
| SESSION_SECRET | 是 | 登录会话签名密钥，至少 32 字符；线上由密钥管理注入 |
| APP_ENV | 否 | local / test / production，默认 local |
| LOG_LEVEL | 否 | 默认 INFO |
| DATABASE_POOL_SIZE / DATABASE_MAX_OVERFLOW / DATABASE_POOL_TIMEOUT_SECONDS | 否 | 连接池上限与超时，默认 5 / 5 / 5 秒 |

缺少必填项或格式错误时进程启动即失败，并指出具体字段。

## 常用命令

| 命令 | 位置 | 作用 |
|---|---|---|
| uv run pytest | apps/server | 后端测试 |
| uv run ruff check . / uv run ruff format . | apps/server | Python lint 与格式化 |
| uv run alembic revision --autogenerate -m "..." | apps/server | 生成迁移（新模型需先登记到 app/db/models.py） |
| pnpm lint / pnpm lint:fix | 根目录 | oxlint 检查前端与 api-client |
| pnpm fmt / pnpm fmt:check | 根目录 | oxfmt 格式化 |
| pnpm gen:api-client | 根目录 | API 运行时，从 /api/openapi.json 重新生成共享类型 |
| pnpm build:web | 根目录 | 构建前端 |
| pnpm typecheck:web | 根目录 | vue-tsc 类型检查 |
| pnpm test:web | 根目录 | vitest 测试（单次运行；在 apps/web 下执行 pnpm test 为监听模式） |

## 约定

- 接口统一在 /api 前缀下；开发期由 Vite 代理，线上建议 Web 与 API 同域反向代理。
- 错误响应统一为 {"error": {"code", "message"}}，不返回内部堆栈。
- 身份只来自服务端签发的会话；正式应用不使用 examples 中的 X-Demo-User 头。
- 日志只记录业务 ID、阶段和耗时，不记录密码、令牌、SSO 票据或完整消息正文。
- 前端使用 TypeScript 6：vue-tsc 依赖 TypeScript 的 JS 编译器 API，TS 7（Go 原生版）不提供。packages/api-client 的代码生成要求 TS 5，通过 pnpm 命名 catalog（codegen）单独锁定。
