"""演示账号的唯一来源，种子脚本和登录页的账号列表都从这里读取。

演示账号就是普通账号，登录、限流、验证码等规则与其他账号完全相同；
区别只在于它们由种子脚本创建，初始密码通过公开的演示账号接口展示。
"""

from dataclasses import dataclass


@dataclass(frozen=True)
class DemoAccount:
    username: str
    display_name: str


# Alice、Bob、Carol 预置为互相好友，用于建三人群；
# Dave 默认没有好友，用于演示添加好友和“非成员无法访问”。
DEMO_ACCOUNTS: tuple[DemoAccount, ...] = (
    DemoAccount(username="alice", display_name="Alice"),
    DemoAccount(username="bob", display_name="Bob"),
    DemoAccount(username="carol", display_name="Carol"),
    DemoAccount(username="dave", display_name="Dave"),
)

# 种子脚本补齐这几对好友关系（每对两行，已存在则跳过），不删除演示中新加的好友，也不处理 Dave。
DEMO_FRIEND_PAIRS: tuple[tuple[str, str], ...] = (
    ("alice", "bob"),
    ("alice", "carol"),
    ("bob", "carol"),
)
