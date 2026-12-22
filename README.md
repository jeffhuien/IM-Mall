# IM + 商城后端学习项目

这份仓库用于在三周内按自己的节奏学习并规划一个 FastAPI + Vue IM 项目，商城部分以 iframe 接入外部 MKSaas。

- 文档总入口：[docs/README.md](docs/README.md)
- 项目简介、背景与目标：[docs/PRD/00-项目简介.md](docs/PRD/00-项目简介.md)
- 第一阶段开发范围与验收：[docs/PRD/P1-在线演示版.md](docs/PRD/P1-在线演示版.md)
- PRD 与规划索引（阶段路线、多端规划、各阶段 PRD）：[docs/PRD/README.md](docs/PRD/README.md)
- 学习资料：[docs/learning/README.md](docs/learning/README.md)
- 按 docs 知识点组织的 IM + MKSaas 案例：[examples/README.md](examples/README.md)

正式应用在 apps/server（FastAPI，uv 管理）和 apps/web（Vue 3，pnpm workspace 成员），商城 MKSaas 的源码在 apps/mksaas（Next.js 15 + PostgreSQL）。已完成项目基座（配置校验、日志与请求 ID、统一响应结构与错误码、数据库会话、Alembic、健康检查、前端路由）、演示登录与认证（[技术方案](docs/design/P1-01-演示登录与认证.md)）、邮箱注册（[技术方案](docs/design/P1-02-邮箱注册.md)）、好友（[技术方案](docs/design/P1-03-好友.md)）、会话消息与实时通信（[技术方案](docs/design/P1-04-会话消息与实时通信.md)）、MKSaas 用户表同步（[技术方案](docs/design/P1-05-MKSaas用户同步.md)）和商城入口与 iframe SSO（[技术方案](docs/design/P1-06-商城入口与SSO.md)）；examples/ 仍是独立学习案例，不作为正式应用模板。

## 目录

~~~text
apps/server/               FastAPI 模块化单体
  app/core/                配置（pydantic-settings）、日志、统一响应结构（responses.py）、错误码（error_codes.py）
  app/db/                  DeclarativeBase、异步引擎/会话、模型注册（供 Alembic）
  app/api/                 公共依赖与 /api、/api/v1 路由汇总
  app/modules/             领域模块：auth、users、friends、conversations、messages、realtime、integrations、operations
  app/scripts/             命令行脚本，如演示账号种子 seed_demo_users
  alembic/                 数据库迁移
  tests/                   pytest
apps/web/                  Vue 3 + TypeScript + Vite，基于 Vitesse Lite 模板
  src/pages/               文件路由：此目录下的 .vue 文件即页面，路由类型生成到 src/typed-router.d.ts
  src/composables/         组合式函数，导出内容自动引入（vue、@vueuse/core、vue-router 的 API 同样自动引入）
  src/stores/              Pinia store：auth、socket（实时连接）、friends、conversations、messages、shell，导出内容自动引入
  src/platform/            Web 与桌面端不同的部分：接口地址、sessionStorage 令牌存储、重新加载应用、系统通知与角标（Web 端为空实现）
  src/styles/              全局样式；element/ 下为 Element Plus 主题变量覆盖（SCSS）
  test/                    vitest 测试
  uno.config.ts            UnoCSS 配置（Wind4、属性化写法、图标）
apps/desktop/              桌面端（Electron + Vue + TypeScript，electron-vite）：src/main 主进程（托盘、系统通知、角标）、src/preload 暴露给渲染进程的接口；渲染进程直接用 apps/web 的页面和 store 构建，
                           只把 ~/platform 换成 src/renderer/platform.ts（后端绝对地址、经 preload 读写主进程加密保存的令牌）
apps/mobile/               移动端（Expo + React Native + TypeScript，expo-router，目前只支持 Android）：app/ 页面，src/platform.ts 接口地址与 SecureStore 令牌存储；
                           接口层直接 import packages/api-client，不复制。技术方案见 docs/design/P7-01-移动端.md
apps/mksaas/               商城（独立系统）：Next.js 15 + Better Auth + Drizzle + PostgreSQL
  src/integrations/im-mall/ 主站用户同步的契约、验签与 upsert（P1-05）
  src/lib/auth.ts          Better Auth 配置：关闭自助注册，用户只能来自主站同步
  src/db/                  Drizzle schema 与迁移
packages/api-client/       Web 与移动端共用的接口层，纯 TypeScript：生成的类型（src/schema.d.ts）与错误码、Socket.IO 事件类型、
                           axios 请求函数、登录与令牌刷新（auth.ts）、按模块划分的接口函数（api/）。分层见 docs/engineering/前端架构方案.md
infra/local/compose.yaml   本地 MySQL、Redis 与 MinIO（P2 文件存储）
infra/minio/init.sh        MinIO 初始化（存储桶、头像匿名只读、tmp/ 过期、API 专用账号），本地与生产共用
infra/local/mysql-init/    容器首次初始化时执行的 SQL（创建测试库 im_mall_test）
~~~

## 本地运行

前置：uv、Python 3.14（uv 会按 `requires-python` 自动下载）、pnpm 12、Node 24、Docker（可在 WSL 中运行）。

1. 准备 MySQL（9.x，utf8mb4）。二选一：

   - 新环境：用仓库编排启动（宿主端口 3306，库 im_mall，用户 im_mall / local-only，仅限本地）：

     ~~~bash
     docker compose -f infra/local/compose.yaml up -d --wait
     ~~~

   - 已有 MySQL：创建 im_mall 库（utf8mb4）和只授权该库的专用账号，不要让应用使用 root：

     ~~~sql
     CREATE DATABASE im_mall CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
     CREATE USER 'im_mall'@'%' IDENTIFIED BY '<随机密码>';
     GRANT ALL PRIVILEGES ON im_mall.* TO 'im_mall'@'%';
     ~~~

   后端测试使用独立的 im_mall_test 库。仓库编排在数据卷**首次**初始化时自动创建它（infra/local/mysql-init/）；已有数据卷或使用已有 MySQL 时，手动执行一次：

   ~~~sql
   CREATE DATABASE IF NOT EXISTS im_mall_test CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
   GRANT ALL PRIVILEGES ON im_mall_test.* TO 'im_mall'@'%';
   ~~~

   Docker 跑在 WSL 时，在 WSL 中进入仓库目录（如 /mnt/g/后端学习/im-mall-platform）执行命令；Windows 侧通过 127.0.0.1 加端口访问。WSL 空闲时会自动关闭、数据库随之停止，重新进入 WSL 后设置了 restart 策略的容器会自动启动。

   准备 Redis（8.x，必需依赖，见 docs/engineering/Redis使用规范.md）。仓库编排已包含它（127.0.0.1:6379）；使用已有 MySQL、不用仓库编排时，单独运行一个同样配置的容器：

   ~~~bash
   docker run -d --name im-mall-redis --restart unless-stopped -p 127.0.0.1:6379:6379      redis:8 redis-server --maxmemory 100mb --maxmemory-policy noeviction
   ~~~

   开发使用 0 号库；后端测试使用 15 号库，每个测试开始前清空。

   MinIO（P2 文件存储，见 docs/design/P2-01-文件存储与头像.md）也在仓库编排中：容器名 im-mall-minio，S3 API 127.0.0.1:9000，控制台 http://127.0.0.1:9001，root 账号 admin / admin123（仅限本地；MinIO 要求密码至少 8 位）。数据在卷 im-mall-local_im_mall_minio；改 root 账号只需改 compose 里的环境变量后重新 `up -d`，数据不受影响。API 不使用 root 账号：`minio-init` 在每次 `up` 时执行 [infra/minio/init.sh](infra/minio/init.sh)（幂等），创建 im-mall-files 与测试桶 im-mall-files-test，以及专用账号 im-mall-api / local-only-storage-secret；API 的 `STORAGE_*` 变量见 apps/server/.env.example。浏览器经 Vite 代理 `/im-mall-files/` 访问 MinIO，所以本地要用 http://localhost:5173 打开（不要换成 127.0.0.1，否则预签名 URL 签名不符）。

   RabbitMQ（P3 异步任务，见 docs/design/P3-01-Outbox与worker.md）在仓库编排的 `queue` profile 里：`docker compose -f infra/local/compose.yaml --profile queue up -d --wait`，AMQP 127.0.0.1:5672，管理界面 http://127.0.0.1:15672（im_mall / local-only，仅限本地）。后端测试中标记 mq 的需要它；只开发聊天功能、不跑 worker 时可以不启动。

2. 启动 API：

   ~~~bash
   cd apps/server
   cp .env.example .env        # 按说明替换 JWT_SECRET
   uv sync
   uv run alembic upgrade head
   uv run python -m app.scripts.seed_demo_users   # 创建/重置演示账号并补齐预置好友，可重复执行
   uv run uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
   ~~~

   主键为应用生成的 UUIDv7（见 docs/design/adr/ADR-006）。从更早的版本升级时，迁移 `ef559f58b36f use uuidv7 primary keys` 把现有的整数 ID 换成 UUIDv7，保留全部数据（包括登录会话）；已登录的页面会自动刷新令牌，不需要重新登录。MySQL 的 DDL 不在事务中执行，执行前建议先备份数据库。

   之后启动 API 也可以在仓库根目录执行 `pnpm dev:server`。它用 watchfiles 而不是 `uvicorn --reload` 实现热重载：uvicorn 在 Windows 上重载时会向整个控制台广播 Ctrl+C，经 pnpm 启动时 pnpm 也会随之退出（见 app/scripts/dev_server.py）。

   接口文档：http://127.0.0.1:8000/api/docs（production 环境关闭），调试需要鉴权的接口时，先调用 `POST /api/v1/auth/login` 登录，再把返回的 accessToken 粘贴到右上角 Authorize。

   **可以多进程运行**（如 `uvicorn --workers 2`）：图形验证码、登录失败次数和 access token 吊销记录都保存在 Redis 中，多个进程共用。退出登录、重置密码后，该登录会话已签发的 access token 立即失效。实时通信（Socket.IO，路径 `/api/socket.io`，只用 websocket）同样经 Redis 跨进程广播，连在不同进程上的用户也能互相收到消息。

3. 启动 Web（仓库根目录）：

   ~~~bash
   pnpm install
   pnpm dev:web               # http://127.0.0.1:5173，/api（含 /api/socket.io）代理到 8000
   ~~~

   未登录时进入登录页，点击 Alice、Bob、Carol、Dave 即填入账号和密码，输入图形验证码后登录；首页显示当前用户、修改昵称与退出按钮、带待处理申请角标的“好友”入口，以及 API 存活与依赖（数据库、Redis）就绪状态。

4. 启动桌面端（可选，仓库根目录）：

   ~~~bash
   # 先在 apps/server/.env 加上 CORS_ALLOWED_ORIGINS=http://127.0.0.1:5174 并重启 API
   pnpm dev:desktop           # 打开 Electron 窗口；渲染进程开发服务器在 http://127.0.0.1:5174
   ~~~

   渲染进程与 API 不同源，直接访问后端地址，默认 http://127.0.0.1:8000；要连别的后端，复制 apps/desktop/.env.example 为 apps/desktop/.env 并修改 `VITE_API_URL`。正式构建（`pnpm build:desktop`、打包命令）读取已提交的 `apps/desktop/.env.production`，里面的 `VITE_API_URL` 指向线上后端 https://im.512800.xyz，不读本地 `.env`；临时连别的后端可在命令行设置环境变量覆盖。refresh token 由主进程用系统级加密（Electron safeStorage）保存在用户数据目录的 `refresh-token.bin`，重启应用后保持登录；Linux 没有密钥环（只能用 basic_text）时不落盘，只在本次运行内有效。可以和 Web 端同时运行，用两个账号互发消息。关闭窗口只会隐藏到系统托盘，要结束进程请用托盘菜单的“退出”；窗口不在前台时收到新消息会弹系统通知，未读总数显示在任务栏（Windows）或 Dock（macOS）角标上。

### 桌面端安装包

桌面端安装包（Windows NSIS、macOS dmg（Intel 和 Apple Silicon 通用）、Linux AppImage x64）连接线上后端（https://im.512800.xyz），由 GitHub Actions 构建并发布到同一个 GitHub Release；Web 登录页的“下载安装包”链接指向仓库的 [Releases 页面](https://github.com/jeffhuien/IM-Mall/releases/latest)。不做自动更新和代码签名，第一次打开的放行方法写在 Release 说明里。应用版本号取自 tag（`desktop-v1.2.3` → `1.2.3`），可在托盘菜单里看到。

1. 发布：推送 `desktop-v*` tag（与部署用的 `v*` tag 分开），如 `git tag desktop-v0.1.0 && git push origin desktop-v0.1.0`。[desktop-release.yml](.github/workflows/desktop-release.yml) 分别在三个系统上构建 `IM-Mall-v{版本}-x64-Setup.exe`、`IM-Mall-{版本}-universal.dmg`、`IM-Mall_{版本}_x64.AppImage`，全部成功后创建 Release；Release 说明里有安装包表格（文件、平台、架构、说明）和首次打开说明。Actions 页面手动运行时不发布，安装包留在 R2 的 `tmp/<run id>/`（见下面的“安装包中转（R2）”）。
2. 后端放行安装版的来源：安装版经 `app://im-mall/` 加载页面（`apps/desktop/src/main/appProtocol.ts`），生产 `infra/prod/.env` 要有 `CORS_ALLOWED_ORIGINS=app://im-mall`，改完后重新部署或重启 api。
3. 本地打包：在仓库根目录运行下表的命令，产物都输出到 `apps/desktop/release/`（配置见 `apps/desktop/electron-builder.yml`）。每个命令只能在对应系统上运行，macOS 的包只能在 macOS 上打；跨系统（如 Linux 上打 Windows 包）需要 Wine，一般交给 CI。版本号默认取 apps/desktop/package.json，要指定就在命令后加 `--config.extraMetadata.version=X.Y.Z`；商城地址默认是本地的，要和线上一致时设置 `VITE_MALL_URL`。

   | 命令 | 运行系统 | 产物 |
   |---|---|---|
   | `pnpm dist:desktop:win` | Windows | `IM-Mall-v{版本}-x64-Setup.exe` |
   | `pnpm dist:desktop:mac` | macOS | `IM-Mall-{版本}-universal.dmg` |
   | `pnpm dist:desktop:linux` | Linux | `IM-Mall_{版本}_x64.AppImage` |

4. 仓库是私有的时，只有有权限的账号能打开 Release 页面；要让演示站的访客下载，仓库（或至少这个 Release）需要公开。

### 安装包中转（R2）

桌面端和移动端的安装包发布在 GitHub Release。构建 job 与发布 job 之间经 Cloudflare R2 中转（[infra/release/r2.sh](infra/release/r2.sh)），不用 GitHub 的构建产物存储：它的免费额度只有 500 MB，按整月平均占用计算，发几个版本就用完。工作流不删除中转文件，也不覆盖已有文件。

第一次配置：

1. Cloudflare 控制台 → R2 新建存储桶 `im-mall-releases`，保持私有，不绑定域名。用别的桶名时设置仓库变量 `R2_BUCKET`。
2. 存储桶 Settings → Object lifecycle rules：前缀 `tmp/`，创建 7 天后删除。没有这条规则时文件会一直累积（免费额度 10 GB，桌面端加移动端一个版本约 0.5 GB）；桶上有锁定规则（Bucket lock rules）时，锁定期内不会被过期规则删除。
3. R2 → Manage API tokens 新建令牌：权限 Object Read & Write，只授权这个存储桶。把 S3 凭证写进 GitHub environment `DEPLOY` 的 secrets：`R2_ENDPOINT`（`https://<账户 ID>.r2.cloudflarestorage.com`）、`R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`。

手动运行的安装包在 R2 控制台的 `tmp/<run id>/` 下载，run id 是运行页面网址末尾的数字。

### 移动端

移动端在 `apps/mobile`（Expo + React Native，目前只出 Android APK），功能与 Web 端一致。范围见 [P7 PRD](docs/PRD/P7-移动端.md)，技术方案见 [P7-01](docs/design/P7-01-移动端.md)。

1. 启动（仓库根目录）：

   ~~~bash
   pnpm install
   pnpm dev:mobile            # 启动 Expo 开发服务器，终端里有二维码
   ~~~

   用手机上的 Expo Go 扫码，或在已装好 Android 模拟器时按 `a` 打开。默认连线上后端 https://im.512800.xyz。以后用到 Expo Go 不带的原生模块时，改用开发构建（`pnpm --filter @im-mall/mobile exec expo run:android`）。

   看接口请求：Expo Go 里 DevTools 的 Network 面板可能提示不可用（应用里注册了多个 React Native host）。开发模式下每个接口请求都会打印到 Console 和启动终端，以 `[api]` 开头；登录、验证码、上传等接口只打印状态码。

2. 连本机后端：手机和电脑在同一个局域网，后端要监听所有网卡，并把 `EXPO_PUBLIC_API_URL` 指向电脑的局域网 IP（模拟器里访问电脑用 `http://10.0.2.2:8000`）：

   ~~~bash
   cd apps/server && uv run uvicorn app.main:app --reload --host 0.0.0.0 --port 8000   # 不要用 pnpm dev:server，它只监听 127.0.0.1
   # 另开终端；也可写进 apps/mobile/.env.local（已被 git 忽略）
   EXPO_PUBLIC_API_URL=http://192.168.1.5:8000 pnpm dev:mobile
   ~~~

   `EXPO_PUBLIC_API_URL` 是构建时变量，只写协议 + 主机 + 端口，不带 `/api`；改了要重启开发服务器（必要时加 `--clear`）。地址以 `http://` 开头时，`app.config.ts` 才允许 Android 明文 HTTP（开发构建用）；默认的 https 线上地址不开放。原生请求不受 CORS 限制，后端不需要改 `CORS_ALLOWED_ORIGINS`。

3. 商城（“我的” → “商城”）：地址取构建时变量 `EXPO_PUBLIC_MALL_URL`，不设置时显示“商城尚未配置”。本地调试时主站和商城按上文开启 SSO，执行 `pnpm dev:mall`，然后二选一：

   - 模拟器或 USB 连接的手机：`adb reverse tcp:3000 tcp:3000`，设置 `EXPO_PUBLIC_MALL_URL=http://127.0.0.1:3000`，商城配置与 Web 端调试相同。
   - 局域网：设置 `EXPO_PUBLIC_MALL_URL=http://<电脑局域网 IP>:3000`，并把 `apps/mksaas/.env` 的 `NEXT_PUBLIC_BASE_URL` 改成同一个地址（商城页面用它请求自己的接口）。

4. 在浏览器里看界面（只用于本地开发，不发布；Web 端产品是 `apps/web`）：

   ~~~bash
   # apps/server/.env 的 CORS_ALLOWED_ORIGINS 里加上 http://localhost:8081（多个用逗号分隔），然后启动本机后端
   pnpm dev:server
   # 另开终端：打开 http://localhost:8081，浏览器开发者工具里切到手机尺寸
   pnpm --filter @im-mall/mobile web
   ~~~

   - 连的是本机后端 http://127.0.0.1:8000；线上后端不允许这个来源，不能直接连。
   - 登录态存 `sessionStorage`，两个标签页可以登录不同账号。
   - 存储用 R2 时，要在存储桶的 CORS 里加上 `http://localhost:8081`，否则上传图片、文件会失败。
   - 商城页依赖原生 WebView，浏览器里不可用。样式和交互以手机上为准。

5. 检查：`pnpm check`（含 `@im-mall/mobile` 的 oxlint、tsc、vitest；移动端没有 `build`，`ci.yml` 不构建 APK）、`pnpm fmt:check`。

6. 本地构建 APK（不经过 GitHub Actions；需要 JDK 17 与 Android SDK，做法和签名与 mobile-release.yml 相同）：

   ~~~bash
   pnpm build:android                # 仓库根目录；等同于 apps/mobile 里的 pnpm android:apk
   cd apps/mobile
   pnpm android:apk                  # prebuild 后构建 release APK；Gradle 参数接在后面，如 pnpm android:apk --max-workers=4
   pnpm android:aab                  # release AAB（上架 Google Play 用）
   pnpm android:prebuild:clean       # 改了 app.config.ts 的插件或原生依赖后，重新生成 android/
   ~~~

   正式签名读下面 4 个环境变量（与第 8 步的 secrets 同名，是同一个 keystore）；都没设置时用 debug 签名，只能试装：

   | 环境变量 | 内容 |
   |---|---|
   | `ANDROID_KEYSTORE_FILE` | keystore 文件路径；也可以改设 `ANDROID_KEYSTORE_BASE64`（文件的 base64，与 CI secret 相同），换机器时只要设环境变量 |
   | `ANDROID_KEYSTORE_PASSWORD` | keystore 密码 |
   | `ANDROID_KEY_ALIAS` | 密钥别名 |
   | `ANDROID_KEY_PASSWORD` | 密钥密码 |

   值用 `eas credentials -p android` 查看（第 8 步）。写进 shell 启动文件或系统环境变量，不要放进仓库（`*.jks` 已被 git 忽略）。直接执行 `./gradlew assembleRelease` 不读这些变量，打出来的是 debug 签名。

7. 发布 APK：推送 `mobile-vX.Y.Z` tag（与部署用的 `v*`、桌面端的 `desktop-v*` 分开），[mobile-release.yml](.github/workflows/mobile-release.yml) 在 GitHub Actions 上分别构建两个包，都成功后创建 GitHub Release：

   ~~~bash
   git tag mobile-v0.1.0 && git push origin mobile-v0.1.0     # X.Y.Z 必须等于 app.config.ts 的 version，否则构建失败
   ~~~

   | 文件 | 架构 |
   |---|---|
   | `im-mall-0.1.0-arm64-v8a.apk` | 64 位，近几年的手机 |
   | `im-mall-0.1.0-armeabi-v7a.apk` | 32 位老手机 |

   - 连接线上后端 https://im.512800.xyz（写在工作流的 env 里）；商城线上未启用，没有设置 `EXPO_PUBLIC_MALL_URL`，启用后加到同一处。
   - Release 标题是 `IM Mall Android X.Y.Z`（登录页的“Android 版下载”按 Android 筛选），并且不标记为 latest（登录页的桌面端下载链接指向 `releases/latest`）。
   - Actions 页面手动运行（Run workflow）时不发布，安装包留在 R2 的 `tmp/<run id>/`（见“安装包中转（R2）”）；没有配置签名 secrets 时用 debug 签名，只能用来试装。
   - 仓库是私有的，只有能访问仓库的 GitHub 账号能打开下载页（桌面端下载链接相同）。

   发新版本：先改 `apps/mobile/app.config.ts` 的 `version`，并把 `android.versionCode` 加 1，合并到 main 后打 tag。真机验收按 [P7 真机验收清单](docs/PRD/P7-真机验收清单.md)。

8. 签名密钥（第一次）：手机上要能覆盖安装，所有版本必须用同一个 keystore。用 EAS 已经生成并托管的那份，放进 environment `DEPLOY` 的 secrets（Settings → Environments → DEPLOY；工作流的构建 job 声明了这个 environment，放在别处读不到）：

   ~~~bash
   cd apps/mobile
   eas credentials -p android     # 选 preview → Keystore → Download existing keystore，得到 .jks 文件，终端会显示密码与别名
   gh secret set ANDROID_KEYSTORE_BASE64 --env DEPLOY < <(base64 -w0 <下载的文件>.jks)
   gh secret set ANDROID_KEYSTORE_PASSWORD --env DEPLOY   # 按提示粘贴
   gh secret set ANDROID_KEY_ALIAS --env DEPLOY
   gh secret set ANDROID_KEY_PASSWORD --env DEPLOY
   ~~~

   keystore 文件和密码不要提交进仓库。没有装过 EAS 构建的 APK 时也可以用 `keytool -genkeypair -v -keystore release.jks -keyalg RSA -keysize 2048 -validity 10000 -alias im-mall` 新建一份，但之后就不能再换。构建日志的“校验签名”一步会打印证书 SHA-256，可以和 `eas credentials` 显示的指纹核对。

9. 备用：EAS 云端构建（需要 Expo 账号，免费档排队慢，只含 arm64-v8a）：`cd apps/mobile && eas build -p android --profile preview`，配置在 `apps/mobile/eas.json`。产物要手动改名后用 `gh release create ... --latest=false` 上传。

### 演示账号

| 用户名 | 展示名 | 用途 |
|---|---|---|
| alice / bob / carol | Alice / Bob / Carol | 预置为两两互为好友，用于三人群聊 |
| dave | Dave | 默认没有好友，用于演示添加好友和“非成员无法访问” |

四个账号共用公开的演示密码 `im-mall-demo`（DEMO_PASSWORD 可改，改后重新执行种子命令）。演示密码会在登录页明文展示，不是机密，演示数据中不得包含真实信息。

种子命令只补齐 Alice、Bob、Carol 之间缺少的好友关系，不删除演示中新加的好友，也不处理 Dave。

### 演示：添加好友

1. Alice 登录后进入“好友”，好友列表中有 Bob、Carol。
2. 新开标签页登录 Dave，在“添加好友”中搜索“ali”（昵称包含即可；用户名需完整输入）找到 Alice，填写验证消息后发送。
3. 切换回 Alice 的标签页：导航栏“联系人”的角标已实时变为 1（经实时连接推送，不用刷新）；在“新的朋友”中同意后，双方好友列表都出现对方，Dave 的标签页也实时看到新好友。
4. Dave 在首页“修改昵称”，Alice 刷新好友页后看到新昵称。
5. 还原：Alice 在好友列表中删除 Dave，双方列表中都不再有对方。

### 演示：聊天

先在 `apps/server` 下执行 `uv run alembic upgrade head`（新增了会话与消息三张表）。

1. 同一浏览器两个标签页分别登录 Alice 和 Bob（演示账号已是好友）。
2. Alice 在“联系人”选中 Bob，点“发消息”：进入聊天页，此时 Bob 的会话列表里还没有这个私聊（私聊发出第一条消息后才出现）。Alice 发一条消息，Bob 的会话列表立即出现该私聊，双方实时互发，支持多行。
3. Alice 在会话列表右上角“+”选“发起群聊”，选 Bob、Carol（第三个标签页登录 Carol）并创建，三人实时收发；群名称必填，也可以不选好友，只建一个人的群。
4. 刷新页面或重新登录，历史消息仍在；Dave 看不到别人的会话。
5. 断线：在 Bob 的标签页用开发者工具切到离线，超过 2 秒后顶部出现“连接已断开”，此时发送立即显示失败；恢复网络后自动重连并补齐断线期间的消息，点“重试”不会产生重复消息。
6. 退出登录或在服务端重置密码（`uv run python -m app.scripts.reset_password bob -p <新密码>`）后，对应标签页的连接立即断开并回到登录页，其他人不受影响。
7. 未读：Alice 停在别的会话时，Bob 发来的消息在会话列表上显示红色未读数，导航“消息”上显示总数；打开会话后清零，Alice 的其他标签页同步清零，刷新页面后未读数仍在。
8. 在线状态：Bob 登录后，Alice 的联系人列表和与 Bob 的私聊里 Bob 显示“在线”（头像上有绿点）；关闭 Bob 的标签页，约 5 秒后变为“离线”。

当前版本聊天界面只支持文字消息；原型里的通话、语音、图片文件、商品卡、撤回转发、置顶免打扰和机器人尚无后端，界面里没有提供。

### 演示：用户表同步（主站 → 商城）

商城在 apps/mksaas，使用独立的 PostgreSQL 与 Better Auth；用户表以主站为唯一来源，双向不合并。实现与契约见 [P1-05](docs/design/P1-05-MKSaas用户同步.md)。

1. 准备 PostgreSQL，在 apps/mksaas 下复制 `env.example` 为 `.env`，至少配置 `DATABASE_URL`、`BETTER_AUTH_SECRET`，执行 `pnpm db:migrate`，再在仓库根目录 `pnpm dev:mall`（http://127.0.0.1:3000）。
2. 两端配置同一个密钥：主站 `MALL_SYNC_ENABLED=true`、`MALL_BASE_URL`、`MALL_SYNC_SECRET`；商城 `IM_MALL_SYNC_SECRET`。修改后重启两个开发服务。
   单点登录再配置一对独立密钥：主站 `MALL_SSO_ENABLED=true`、`MALL_SSO_SECRET`，商城 `IM_MALL_SSO_SECRET`（两者相同，≥32 字符）；商城的 `IM_MALL_SSO_REDIRECT` 默认 `/dashboard`，`IM_MALL_TRUSTED_ORIGINS` 填商城的实际 origin（如 `http://127.0.0.1:3000`）以通过 Better Auth 的 Origin 校验。
3. 全量对账一次：`cd apps/server && uv run python -m app.scripts.sync_mall_users --check`。主站用户在商城生成（ID 与主站相同），只存在于商城的账号只报告、不修改。
4. 之后注册、改昵称、启停账号都会自动同步：事件写入 `mall_user_links`，后台任务每 5 秒推送，失败按指数退避重试。停用账号：`uv run python -m app.scripts.set_user_status alice disabled`。
5. 商城自助注册已关闭（返回 400 `EMAIL_PASSWORD_SIGN_UP_DISABLED`）。登录主站后进入“商城”即自动登录商城（iframe SSO，见 P1-06）：两端配置同一个 `MALL_SSO_SECRET` / `IM_MALL_SSO_SECRET`，并在商城配置 `IM_MALL_SSO_REDIRECT`；票据一次性、60 秒有效，不进 iframe URL 或浏览器存储。主站退出不会联动商城退出。商城已删除登录/注册/找回密码页面：未登录访问商城受保护页面（或旧的 `/auth/login` 等链接）会跳转商城自己的 SSO 页 `/auth/im-sso`；SSO 页在顶层打开（没有宿主 iframe）或握手失败时，原地显示“自动登录失败，请尝试刷新页面”和刷新按钮，不自动跳转。

除演示账号外，也可以在注册页用邮箱注册（用户名 + 邮箱验证码 + 密码），注册后可用用户名或邮箱登录。本地开发时验证码不真正发出，而是打印在 API 的日志中（MAIL_BACKEND=console）；线上需配置 SMTP，见下方环境变量。

登录态按标签页隔离（refresh token 存在 sessionStorage）：同一浏览器的两个标签页可以分别登录不同账号，刷新页面保持登录，关闭标签页后需重新登录。要以另一个账号登录，请**新开标签页**，不要用浏览器的“复制标签页”：复制会连同 refresh token 一起复制，两个标签页轮流刷新会被判定为令牌复用，双双退出登录。

## 生产部署

单机 Docker Compose + Caddy 的主站与商城部署步骤见 [P1-07 部署方案](docs/design/P1-07-部署.md)，部署文件在 [infra/prod/](infra/prod/)。需要服务器、域名和 SMTP；域名就绪前只能做 HTTP/IP 冒烟测试。

## 环境变量（apps/server/.env）

| 变量 | 必填 | 说明 |
|---|---|---|
| DATABASE_URL | 是 | 必须是 mysql+aiomysql:// 连接串，建议带 ?charset=utf8mb4；连接建立时会话时区固定为 UTC |
| REDIS_URL | 是 | `redis://[:密码@]主机:端口/库号`，本地为 redis://127.0.0.1:6379/0；生产环境必须带密码。存放图形验证码等临时数据，见 docs/engineering/Redis使用规范.md |
| JWT_SECRET | 是 | access token（JWT，HS256）签名密钥，至少 32 字符；线上由密钥管理注入。更换后已签发的 access token 失效，客户端会用 refresh token 无感恢复 |
| DEMO_PASSWORD | 否 | 演示账号共用的公开密码，默认 im-mall-demo，至少 8 字符 |
| ACCESS_TOKEN_TTL_SECONDS / REFRESH_TOKEN_TTL_DAYS / AUTH_SESSION_MAX_DAYS | 否 | access token、refresh token、登录会话（绝对）有效期，默认 900 秒（`APP_ENV=local` 时 7 天）/ 7 天 / 30 天 |
| REFRESH_REUSE_GRACE_SECONDS | 否 | 已轮换 refresh token 的复用宽限期，默认 30 秒；0 表示关闭（见 ADR-002） |
| APP_ENV | 否 | local / test / production，默认 local |
| LOG_LEVEL | 否 | 默认 INFO |
| LOG_FORMAT | 否 | text（默认）或 json；生产环境建议 json。日志规则见[日志规范](docs/engineering/日志规范.md) |
| LOG_FILE / LOG_FILE_MAX_MB / LOG_FILE_BACKUP_COUNT | 否 | 设置 LOG_FILE 后同时写入文件，按大小轮转，默认 50 MB、保留 5 个；不设置只输出到标准错误 |
| DATABASE_POOL_SIZE / DATABASE_MAX_OVERFLOW / DATABASE_POOL_TIMEOUT_SECONDS | 否 | 连接池上限与超时，默认 5 / 5 / 5 秒 |
| MAIL_BACKEND | 否 | 注册验证码邮件的发送方式：console（默认，只写入日志，供本地开发）或 smtp。生产环境必须为 smtp |
| SMTP_HOST / SMTP_PORT / SMTP_SECURITY | smtp 时 | 邮箱服务商的 SMTP 服务器。SMTP_SECURITY 为 ssl（默认，通常 465 端口）或 starttls（通常 587 端口）；SMTP_PORT 默认 465 |
| SMTP_USERNAME / SMTP_PASSWORD | smtp 时 | 发信邮箱账号与密码。个人邮箱（QQ、163、Gmail 等）需在邮箱设置中开启 SMTP 服务，密码填其生成的授权码（应用专用密码），不是登录密码 |
| MAIL_FROM / MAIL_FROM_NAME | 否 | 发件地址（默认同 SMTP_USERNAME，个人邮箱通常要求两者一致）与发件人名称（默认 IM Mall） |
| MALL_SYNC_ENABLED | 否 | 开启主站 → 商城的用户表同步，默认关闭。关闭时注册、改昵称不写映射行，也不连接商城 |
| MALL_BASE_URL | 开启时 | 商城地址，如 http://127.0.0.1:3000 |
| MALL_SYNC_SECRET | 开启时 | 与商城 `IM_MALL_SYNC_SECRET` 相同的 HMAC 密钥，至少 32 字符；只从环境变量读取，不写日志 |
| MALL_SYNC_TIMEOUT_SECONDS / MALL_SYNC_BATCH_SIZE / MALL_SYNC_INTERVAL_SECONDS | 否 | 单次请求超时（5 秒）、每批条数（50）、后台检查间隔（5 秒） |
| MALL_SYNC_MAX_ATTEMPTS / MALL_SYNC_RETRY_BASE_SECONDS / MALL_SYNC_RETRY_MAX_SECONDS | 否 | 自动重试上限（8）、退避起点（10 秒）、退避上限（1800 秒） |
| MALL_DEMO_EMAIL_DOMAIN | 否 | 演示账号没有邮箱，同步时合成 `{username}@{该域名}`，默认 demo.invalid（保留域名，不会投递） |
| MALL_SSO_ENABLED | 否 | 开启商城 iframe 单点登录，默认关闭；开启后 `/mall` 自动登录商城 |
| MALL_SSO_SECRET | 开启时 | 与商城 `IM_MALL_SSO_SECRET` 相同的 HMAC 密钥，至少 32 字符；与同步密钥分开，便于独立轮换 |
| MALL_SSO_TICKET_TTL_SECONDS | 否 | SSO 票据有效期，默认 60 秒（30～300）；商城兑换成功后按 jti 作废 |

缺少必填项或格式错误时进程启动即失败，并指出具体字段。

## 常用命令

| 命令 | 位置 | 作用 |
|---|---|---|
| uv run pytest | apps/server | 后端测试；需要 im_mall_test 库（默认连接 im_mall:local-only@127.0.0.1:3306）和 Redis（默认 redis://127.0.0.1:6379/15，测试会清空该库）；标记 mq 的测试还需要 RabbitMQ（默认 amqp://im_mall:local-only@127.0.0.1:5672/，每个测试用随机前缀的队列，结束时删除）。本机连接不同时，在 apps/server 下新建 .env.test 写入 DATABASE_URL、REDIS_URL（不提交，只在测试时读取，不影响 .env）；命令行环境变量优先于 .env.test。数据库或 Redis 不可用时测试失败而不是跳过 |
| uv run python -m app.scripts.seed_demo_users | apps/server | 创建或重置演示账号，补齐预置好友关系（幂等） |
| uv run python -m app.scripts.reset_demo_data | apps/server | 恢复演示数据：删除四个演示账号参与的全部会话（含与其他用户的）、消息、文件、收藏、通知、好友申请和预置以外的好友，再写入预置对话（每个会话不超过 10 条，内容在脚本的 DEMO_CONVERSATIONS）；可重复执行。线上用法见 P1-07 第 6 节 |
| uv run python -m app.scripts.dev_add_user <用户名> | apps/server | 开发调试用：直接创建用户，不走邮箱验证码。密码交互输入或 `-p`，邮箱选填 `-e`，昵称选填 `-n`（默认与用户名相同），按注册规则校验；用户名或邮箱已占用时报错；生产环境拒绝执行 |
| uv run python -m app.scripts.reset_password <用户名或邮箱> | apps/server | 开发调试用：重置用户密码（交互输入或 `-p`），默认吊销其登录会话，`--keep-sessions` 保留；生产环境拒绝执行 |
| uv run python -m app.scripts.sync_mall_users [--check] | apps/server | 把主站用户全量推送到商城：`--pending` 只推待同步、`--dry-run` 只看载荷、`--check` 顺带对账并列出商城的孤立账号；需要开启 MALL_SYNC_ENABLED |
| uv run python -m app.scripts.set_user_status <用户名> active\|disabled | apps/server | 启用或停用账号，并登记同步（商城侧变为 banned） |
| uv run python -m app.scripts.queue status\|dead list\|dead replay\|dead drop\|ping | apps/server | 异步任务运维：积压与各队列消息数；查看、重新投递、删除死信；`ping [--fail-for 秒]` 写一条诊断事件（P3-01 第 9 节） |
| pnpm --filter @im-mall/mksaas dev-admin-link <用户名> | 根目录 | 开发调试用：为商城用户生成直接进入后台（`/admin/users`）的链接，5 分钟内有效、票据一次性；用户按 `{用户名}@demo.invalid` 或邮箱查找，找不到再按显示名；生成时把该用户设为 admin。需要商城 `.env` 的 `IM_MALL_SSO_SECRET` |
| uv run ruff check . / uv run ruff format . | apps/server | Python lint 与格式化 |
| pnpm db:revision "说明" | 根目录或 apps/server | 生成迁移（alembic revision --autogenerate；新模型需先登记到 app/db/models.py，生成后检查文件内容） |
| pnpm db:migrate | 根目录或 apps/server | 本地库迁移到最新（alembic upgrade head）；测试库由 pytest 自动迁移 |
| pnpm db:rollback | 根目录或 apps/server | 回退一个迁移（alembic downgrade -1） |
| pnpm db:current / pnpm db:history / pnpm db:check | 根目录或 apps/server | 当前版本 / 最近 5 个迁移 / 模型与库是否还有未生成迁移的差异 |
| pnpm check | 根目录 | 与 CI 相同的前端检查：Turborepo 按依赖顺序对 web、desktop、api-client 执行 lint、typecheck、build、test，结果缓存在 `.turbo/cache`，代码没变的任务直接命中缓存（配置见 turbo.json） |
| pnpm lint / pnpm lint:fix | 根目录 | 经 Turborepo 在 web、desktop、api-client 下执行 oxlint（配置在根目录 .oxlintrc.json；api-client 要给移动端复用，禁止使用 window、document、location、Web Storage） |
| pnpm fmt / pnpm fmt:check | 根目录 | oxfmt 格式化 |
| pnpm dev:server | 根目录 | 启动 API（watchfiles 监视 app 目录热重载，127.0.0.1:8000） |
| pnpm dev:worker | 根目录 | 启动 worker（转发 outbox、处理异步任务，watchfiles 热重载）；需要 apps/server/.env 中 QUEUE_ENABLED=true 与 RABBITMQ_URL，以及运行中的 RabbitMQ |
| pnpm gen:api-client | 根目录 | API 运行时，从 /api/openapi.json 重新生成共享类型 |
| pnpm gen:error-codes | 根目录 | 修改 app/core/error_codes.py 后，重新生成前端错误码常量（后端测试会检查两者一致） |
| pnpm build:web | 根目录 | 构建前端 |
| pnpm typecheck:web | 根目录 | vue-tsc 类型检查。`src/auto-imports.d.ts` 不入库，新克隆后先运行一次 `pnpm dev:web`、`pnpm build:web` 或 `pnpm test:web` 生成它 |
| pnpm test:web | 根目录 | vitest 测试（单次运行；在 apps/web 下执行 pnpm test 为监听模式） |
| pnpm typecheck:api-client / pnpm test:api-client | 根目录 | packages/api-client 的类型检查与测试 |
| pnpm dev:desktop / pnpm build:desktop / pnpm typecheck:desktop | 根目录 | 桌面端开发（打开 Electron 窗口，渲染进程开发服务器在 5174）/ 构建到 apps/desktop/out / 类型检查（主进程，以及用桌面端 platform 检查 apps/web 的源码；与 typecheck:web 一样需要先构建一次，生成 auto-imports.d.ts）。也可用 `pnpm --filter desktop dev`。Linux（含 WSL）需要系统库 libasound2 等 Electron 依赖 |
| pnpm dev:mobile | 根目录 | 启动移动端的 Expo 开发服务器，见“移动端” |
| pnpm dist:desktop:win / dist:desktop:mac / dist:desktop:linux | 根目录 | 打对应系统的桌面端安装包（连接线上后端），要在对应系统上运行，见“桌面端安装包” |

## 约定

- 接口统一在 /api 前缀下；开发期由 Vite 代理，线上建议 Web 与 API 同域反向代理。
- 接口设计遵循[接口规范](docs/engineering/接口规范.md)：RESTful（资源优先，登录等动作接口例外）、业务接口前缀 /api/v1、所有响应为 {code, data, msg, requestId}、错误码为 6 位整数且前三位即 HTTP 状态码，不返回内部堆栈。
- 身份只来自服务端签发的 access token（`Authorization: Bearer`），后端只有 `identity.resolve_user()` 一处校验，业务路由只依赖 `CurrentUserDep`；正式应用不使用 examples 中的 X-Demo-User 头。
- 请求与响应 JSON 一律使用 camelCase（模型继承 `app.core.schemas.ApiModel`）；时间为带 `Z` 的 ISO 8601 UTC。
- 401 只表示认证失败：客户端收到 401 会刷新令牌并重试一次，授权失败（如不是会话成员）应返回 403 或 404。
- 前端所有 REST 调用经 `~/api/client` 的 `http.get` / `http.post` 等（或 `request`），返回值即统一响应结构中的 data；不直接使用 fetch 或新建 axios 实例。
- 日志按[日志规范](docs/engineering/日志规范.md)：每条自动带 request_id 和 user_id；只记录业务 ID、阶段和耗时，不记录密码、令牌、SSO 票据或完整消息正文。
- 前端使用 TypeScript 6：vue-tsc 依赖 TypeScript 的 JS 编译器 API，TS 7（Go 原生版）不提供。packages/api-client 的代码生成要求 TS 5，通过 pnpm 命名 catalog（codegen）单独锁定。
