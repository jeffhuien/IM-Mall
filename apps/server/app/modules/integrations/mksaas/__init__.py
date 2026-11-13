"""MKSaas 集成：商城入口、SSO 与用户同步的适配边界。

对外只暴露 client、schemas、service；商城地址与密钥来自配置，接口契约见
docs/design/P1-05-MKSaas用户同步.md。主站不直接连接商城的 PostgreSQL。
"""
