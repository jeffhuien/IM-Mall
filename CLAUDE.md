# 项目交接（新会话先读这里）

IM + MKSaas 演示项目：FastAPI 主站（MySQL）+ Vue Web + 独立商城 MKSaas（Next.js + PostgreSQL）。
新会话不需要全量扫描仓库；按下面的顺序读文档和少量代码即可。

## 读什么

1. [README.md](README.md)：目录、本地运行、环境变量、演示步骤、常用命令。
2. [docs/README.md](docs/README.md)：文档索引与架构摘要。
3. [docs/PRD/P1-在线演示版.md](docs/PRD/P1-在线演示版.md)：第一阶段范围与验收的权威来源。
4. [docs/design/README.md](docs/design/README.md)：各技术方案与 ADR 索引；按任务读对应方案。
5. 本次用户表同步：[docs/design/P1-05-MKSaas用户同步.md](docs/design/P1-05-MKSaas用户同步.md) 与 [ADR-008](docs/design/adr/ADR-008-用户表以主站为唯一来源.md)。

不要扫描 `node_modules/`、`apps/server/.venv/`、`.next/`、`apps/mksaas/node_modules/`。

## 当前状态（2026-12-05）

- 已完成：项目基座、演示登录与认证（P1-01）、邮箱注册（P1-02）、好友（P1-03）、会话/消息/Socket.IO 实时通信（P1-04）、MKSaas 用户表同步（P1-05）、商城入口与 iframe SSO（P1-06）。
- P1 已完成：部署（P1-07）已上线：https://im.512800.xyz（Cloudflare 代理，Origin Rule 回源 8088，见 P1-07 4.4 节），https://153.75.245.12:8088 仍可访问。服务器仓库在 `/root/IM-Mall`（root）；内存只有 1.6GB，商城与 PostgreSQL 放在 compose 的 `mall` profile 里，暂不运行（见 P1-07 第 6.3 节）。发版：推 `main` 后打 tag（如 `v26.1124.01`，当天序号递增）并推送 → GitHub Actions（`.github/workflows/ci.yml`）先跑后端与前端检查，通过后构建镜像到 GHCR（私有）→ 配置了 secret `DEPLOY_SSH_KEY` 时自动 SSH 部署，否则在服务器手动 `bash /root/IM-Mall/infra/prod/deploy.sh <tag>`；API 滚动替换（P1-07 第 9 节）。推 main 和 PR 只跑检查不构建；迁移必须向前兼容（第 9.5 节）。
- P2 已完成，范围与验收以 [P2 PRD](docs/PRD/P2-水平扩展、在线体验与文件存储.md) 为准（3.1、3.2 文件与头像已验收；3.4 群管理已验收，见 [P2-03](docs/design/P2-03-群管理.md)；3.5 消息撤回已验收，见 [P2-04](docs/design/P2-04-消息撤回.md)；3.3 已读与正在输入、3.6 手动在线状态、3.7 双实例部署 2026-12-03 决定**不做**，P2 其余部分已完成）。
- P3 已完成并上线（[P3 PRD](docs/PRD/P3-异步任务、通知与AI机器人.md)，3.1～3.7 全部验收）。RabbitMQ 与 worker 在 compose 的 `queue` profile；2026-11-25 起线上也启用（P3 PRD 1.1 修改 D1，rabbitmq/worker 限制 300m/200m 内存）。MinIO 与图片/文件消息由 P3 提前到 P2，并加入用户头像上传（见 [阶段路线](docs/PRD/01-阶段路线与中间件选型.md) P2 节），缩略图仍在 P3；MinIO 的基础设施已就绪：本地与生产 compose 的 `minio`/`minio-init`（[infra/minio/init.sh](infra/minio/init.sh)）、Caddy 与 Vite 的 `/im-mall-files/` 转发、`STORAGE_*` 配置；业务代码（`app/modules/files` 等）由用户自己实现。2026-11-25 起存储可在 MinIO 与 Cloudflare R2 之间切换（P2-01 1.1，7.6、7.7 节）：本地开发 `.env` 用 R2，测试仍用本地 MinIO；生产 `.env` 有没有 `STORAGE_ENDPOINT` 决定用哪个。
- AI 助手（P3-06，已验收）：worker 经 LangChain 调用 DeepSeek（`AI_API_KEY` 为空时不启用）；内置账号 `ai_assistant`（迁移插入，固定 ID）。本地 Python 固定 3.14（`apps/server/.python-version`）。改 `.env` 后要手动重启 worker（watchfiles 只监听 `.py`）。P3-07 智能体（[方案](docs/design/P3-07-AI助手智能体.md)，手写 LangGraph 图 + 自己实现的 MySQL 检查点）已实现并随 `v26.1130.01` 上线（线上迁移 bd07054c0f15 已执行，AI_API_KEY 与队列已启用），自动化测试与真实模型评估（`cd apps/server && uv run python -m app.scripts.ai_eval`，用测试库，会产生少量费用）通过，界面手动验收已完成（2026-11-30），P3 全部验收。注意：aiomysql 0.3.2 不能绑定 bytes 参数（方案 5.3 节），需要二进制数据时存 base64 文本。
- P4（可观测与工程化）2026-11-30 暂停，2026-12-03 决定**不做**：[P4 PRD](docs/PRD/P4-可观测与工程化.md) 1.1 与 [P4-01 方案](docs/design/P4-01-指标与面板.md) 0.2 已写好、未实现。服务器实测（P4-01 9.1 节）：1 核、内存 1.6 GB、可用约 600 MB、swap 已用约 80%（主要是 MySQL 的冷页）、磁盘剩余 26 GB；另有一个非本项目的 `3xui_app` 容器。线上没有定时备份，只在 deploy.sh 发版时备份到本机；2026-12-03 开发者决定不加定时备份，不要再建议。SSH 用 `~/.ssh/id_ed25519_im_mall_server`。
- 收藏（[F01 PRD](docs/PRD/F01-收藏.md) 1.0、[F01-01 方案](docs/design/F01-01-收藏.md) 1.1）：2026-12-02 按精简方案完成后端与前端（F01-01 第 7 节：独立标签表、每条收藏一个标签、不做转发），已合并并随 `v26.1203.01` 上线（线上迁移 b48e0e9c6c56 已执行），2026-12-03 验收通过；收藏转发决定不做。撤回的消息在收藏中不能再查看（任何类型）。
- P6 桌面端（[P6 PRD](docs/PRD/P6-桌面端.md)）2026-12-05 完成：apps/desktop（Electron + electron-vite），渲染进程直接复用 apps/web 的页面和 store，只换一套 platform（`apps/desktop/src/renderer/platform.ts`），没有抽 packages/ui-vue。前端检查统一用 Turborepo（`pnpm check`，和 CI 一致）。桌面端发版推 `desktop-vX.Y.Z` tag（和部署用的 `v*` tag 分开），由 `.github/workflows/desktop-release.yml` 构建三平台安装包并发布到 GitHub Release（桌面端和移动端的 job 之间都经 Cloudflare R2 中转，不用 GitHub 构建产物，见 README“安装包中转（R2）”）。安装版经 `app://im-mall/` 加载页面，生产 `.env` 要有 `CORS_ALLOWED_ORIGINS=app://im-mall`。下一阶段未定：P7 移动端未开始，P5 音视频因服务器资源不足暂不做。
- 商城入口与 SSO：登录后 `/mall` 用 iframe 嵌入商城，一次性签名票据经 postMessage 交给商城握手页，兑换 Better Auth 会话；票据不进 URL/存储/日志。主站退出不联动商城（按需求决定）。
- 演示数据每天重置：服务器 root 的 crontab 每天 UTC 20:00 运行 `infra/prod/reset-demo.sh`（即 `app.scripts.reset_demo_data`），删除四个演示账号参与的全部会话（含与其他用户的）并写入预置对话，见 P1-07 第 6 节。
- 商城自助注册已关闭（`IM_MALL_ALLOW_SELF_SIGNUP=false`）；不要为了让商城能注册而打开它，除非明确要单独运行商城。

## 关键约束

- 主站是用户表的唯一事实来源；商城只接收主站推送，不反向修改主站。
- 不直接连接商城的 PostgreSQL；两边只通过签名 HTTP 接口（`/api/integrations/im-mall/...`）交互。
- 同步字段只有：id、展示名、邮箱、邮箱验证标记、停用状态；不同步密码、收货地址、商品、订单、积分等商城业务数据。
- 商城的 `user.id` 默认等于主站用户 ID（UUIDv7）；同邮箱已有商城账号时沿用商城 ID，映射记录在 `mall_user_links`。
- 商城有自己的 `.env`、Drizzle 迁移和数据库，改它时遵循 `apps/mksaas/CLAUDE.md`（Biome、Drizzle）。
- 新增接口/错误码先看 [docs/engineering/接口规范.md](docs/engineering/接口规范.md)；改数据模型要写 Alembic 迁移并登记到 `app/db/models.py`。

## Git 规则

- 只有开发新模块时才新建分支；文档修改、小修复、已有模块的调整直接在 `main` 上编辑和提交。

## 前端与移动端的检查（web、desktop、mobile、api-client）

- 提交前执行 `pnpm fmt:check && pnpm check --force`。`pnpm check` 不含格式检查；不加 `--force` 时，turbo 可能回放其他工作目录的缓存，本地显示通过而 CI 失败。
- 推送或合并到 `main` 后确认这次提交的 CI 结果（`gh run list --branch main`，要等到 `completed success`）；失败就先修复，不要在红的 `main` 上继续合并。

## 本地依赖与命令

- 端口：MySQL 3306（库 `im_mall`，测试库 `im_mall_test`）、PostgreSQL 5432（商城库也叫 `im_mall`）、Redis 6379（测试用 15 号库）、API 8000、商城 3000、Web 5173。
- 主站：`pnpm dev:server`；测试 `cd apps/server && uv run pytest`；迁移 `pnpm db:migrate`，生成迁移 `pnpm db:revision "说明"`（根目录或 apps/server 下均可；另有 `db:rollback`、`db:current`、`db:history`、`db:check`）。
- 商城：`pnpm dev:mall`；本地数据库迁移 `cd apps/mksaas && pnpm db:migrate`。
- 同步：`cd apps/server && uv run python -m app.scripts.sync_mall_users --check`（全量推送 + 对账）；`uv run python -m app.scripts.set_user_status <用户名> disabled`（停用并同步）。
- 两端同步密钥：主站 `MALL_SYNC_SECRET` 与商城 `IM_MALL_SYNC_SECRET` 必须相同，至少 32 字符，只放 `.env`，不要提交。

## 已知注意点

- 停用用户会覆盖商城后台的封禁（主站为准）；商城 `session.cookieCache` 为 1 小时，已登录页可能延迟感知封禁。
- 商城的“忘记密码”会给没有 credential 记录的账号新建本地密码；SSO 已完成，是否对同步账号禁用密码登录/找回仍待决定。
- 商城侧多余账号（主站没有映射）只在对账里报告，不自动删除或禁用。
- `apps/mksaas/CLAUDE.md` 与 `ui-design/CLAUDE.md` 是模板/设计工具自带说明，与主站 PRD 冲突时以 PRD 为准。
