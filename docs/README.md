# 文档目录

| 目录 | 内容 | 什么时候看 |
|---|---|---|
| [PRD/](PRD/README.md) | 项目简介、阶段路线与中间件选型、多端规划、各阶段业务 PRD | 了解项目做什么、开发某个阶段之前 |
| [design/](design/README.md) | 各阶段的技术方案：协议、表设计、接口与前后端对接、测试计划 | 交给实现 agent 编码之前 |
| [engineering/](engineering/Monorepo目录与集成边界.md) | 仓库结构、工具分工、外部集成边界等工程文档；[接口规范](engineering/接口规范.md)（RESTful、统一响应结构、错误码、分页）；[日志规范](engineering/日志规范.md)（格式、自动附加的 request_id 与 user_id、不得记录的内容）；[Redis 使用规范](engineering/Redis使用规范.md)（键命名、过期、数据丢失与故障时的行为、测试）；[前端主题与样式约定](engineering/前端主题与设计令牌.md)（按 ui-design 原型一比一实现、样式加载顺序、颜色与字体类名）；[前端架构方案](engineering/前端架构方案.md)（api-client、Pinia store、platform 的分层与一条消息的路径） | 新增目录、包或外部集成时；设计或实现任何接口、新增日志、读写 Redis、编写前端页面之前 |
| [learning/](learning/README.md) | 后端学习章节、基础知识与配套案例索引 | 学习某个技术点时 |
| [archive/](archive/IM商城项目完整计划-旧版.md) | 已被取代的旧文档，只保留不再更新 | 对照历史决策时 |

正式应用的范围与技术决策以 PRD/ 为准；learning/ 中的示例用于讲解概念，与 PRD 冲突时以 PRD 为准。

## 架构摘要

- **后端：** FastAPI 模块化单体，Python 依赖由 uv 管理。
- **数据：** MySQL + SQLAlchemy Async（aiomysql）+ Alembic；会话内递增 seq 保证消息顺序与断线补齐。
- **认证：** FastAPI 签发的 JWT access token + 可轮换 refresh token，三端统一使用 Bearer token。
- **接口：** RESTful，业务接口前缀 /api/v1，统一响应结构 {code, data, msg, requestId} 与 6 位整数错误码，见[接口规范](engineering/接口规范.md)。
- **实时通信：** REST + Socket.IO（python-socketio + socket.io-client）；P3 的通知也经 Socket.IO 推送，不使用 SSE。
- **中间件：** Redis（P1 起：图形验证码、登录与发送限流、令牌吊销、Socket.IO 跨进程广播、在线状态；P2：手动在线状态；未读数不加缓存，见 P2 PRD D2）；RabbitMQ + aio-pika worker（P3，Outbox、缩略图、@提及与通知、定时清理、AI 机器人，重试与死信；暂只在本地运行）；MinIO（P2，原定 P3：图片与文件消息、用户头像，预签名直传）；Prometheus + Grafana（P4）。
- **客户端：** Web 为 Vue 3 + TypeScript，基于 Vitesse Lite 模板，UI 使用 Element Plus（通用控件）+ UnoCSS（布局与 IM 核心界面）；状态用 Pinia 管理；后续增加 Electron + Vue 3 桌面端（复用 Web 的页面与 store）和 React Native（Expo）移动端，三端共用纯 TypeScript 的 packages/api-client（类型、错误码、令牌管理、接口函数），见[前端架构方案](engineering/前端架构方案.md)。
- **商城：** 独立 MKSaas（Next.js + PostgreSQL）通过 iframe 嵌入，登录后经一次性签名票据完成 SSO（[P1-06](design/P1-06-商城入口与SSO.md)）；用户表以主站为唯一来源，经 HMAC 签名 HTTP 单向同步（[P1-05](design/P1-05-MKSaas用户同步.md)）；宿主不直接连接其数据库。

## 文档约定

- 目录名使用英文，文件名使用中文。
- 文档之间使用相对路径链接；移动文档时同步更新所有引用。
- 被取代的文档移入 archive/，并在文件开头注明取代它的文档，不直接删除。
