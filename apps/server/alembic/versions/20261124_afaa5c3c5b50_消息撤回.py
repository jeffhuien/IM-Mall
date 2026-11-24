"""消息撤回（docs/design/P2-04 第 3 节）：撤回时间与撤回者两列，已有消息都为 NULL。

只加可空列，向前兼容：滚动替换期间旧版本 API 不读写这两列，照常运行（P1-07 9.5 节）。

Revision ID: afaa5c3c5b50
Revises: bbae6afed7f3
Create Date: 2026-11-24 08:03:18.501124

"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import mysql

from alembic import op

revision: str = "afaa5c3c5b50"
down_revision: str | None = "bbae6afed7f3"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "messages",
        sa.Column(
            "recalled_at",
            mysql.DATETIME(fsp=6),
            nullable=True,
            comment="撤回时间（UTC）；未撤回为 NULL。撤回后正文与文件保留，但不再返回给客户端",
        ),
    )
    op.add_column(
        "messages",
        sa.Column(
            "recalled_by",
            mysql.CHAR(length=36, charset="ascii", collation="ascii_bin"),
            nullable=True,
            comment="撤回操作者：发送者本人，或群主、管理员；未撤回为 NULL",
        ),
    )
    op.create_foreign_key(
        op.f("fk_messages_recalled_by_users"), "messages", "users", ["recalled_by"], ["id"]
    )
    # autogenerate 不比较 CHECK 约束，手动添加。已有消息两列都为 NULL，满足约束。
    op.create_check_constraint(
        op.f("ck_messages_recalled"), "messages", "(recalled_at IS NULL) = (recalled_by IS NULL)"
    )


def downgrade() -> None:
    op.drop_constraint(op.f("ck_messages_recalled"), "messages", type_="check")
    op.drop_constraint(op.f("fk_messages_recalled_by_users"), "messages", type_="foreignkey")
    op.drop_column("messages", "recalled_by")
    op.drop_column("messages", "recalled_at")
