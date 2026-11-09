"""演示账号的唯一来源，种子脚本和登录页的账号列表都从这里读取。"""

from dataclasses import dataclass


@dataclass(frozen=True)
class DemoAccount:
    username: str
    display_name: str


# Alice、Bob、Carol 用于建三人群；Dave 用于演示“非成员无法访问”。
DEMO_ACCOUNTS: tuple[DemoAccount, ...] = (
    DemoAccount(username="alice", display_name="Alice"),
    DemoAccount(username="bob", display_name="Bob"),
    DemoAccount(username="carol", display_name="Carol"),
    DemoAccount(username="dave", display_name="Dave"),
)
DEMO_USERNAMES = frozenset(account.username for account in DEMO_ACCOUNTS)
