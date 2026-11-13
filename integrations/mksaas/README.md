# MKSaas 集成边界

宿主与商城（apps/mksaas）之间的集成代码不放在这里，而是按职责放在各自的模块中：

| 内容 | 位置 |
|---|---|
| 主站侧：映射表、HMAC 客户端、同步服务、后台任务 | `apps/server/app/modules/integrations/mksaas/` |
| 主站侧：全量对账与启停账号命令 | `apps/server/app/scripts/sync_mall_users.py`、`set_user_status.py` |
| 商城侧：同步接口、验签、upsert、对账列表 | `apps/mksaas/src/app/api/integrations/im-mall/`、`apps/mksaas/src/integrations/im-mall/` |
| 契约与决策 | [P1-05 技术方案](../../docs/design/P1-05-MKSaas用户同步.md)、[ADR-008](../../docs/design/adr/ADR-008-用户表以主站为唯一来源.md) |

本目录保留给部署与联调时才会用到的配置（例如商城的公开地址、iframe 策略）；不要把两边的代码或数据库连接串放进来。
