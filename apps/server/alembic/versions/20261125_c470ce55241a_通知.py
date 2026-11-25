"""通知（docs/design/P3-04 第 3 节）：新表 notifications。

只新建表，向前兼容：滚动替换期间旧版本 API 不读写它（P1-07 9.5 节）。

Revision ID: c470ce55241a
Revises: 1c9146ec692f
Create Date: 2026-11-25 07:53:46.879052

"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import mysql

from alembic import op

revision: str = "c470ce55241a"
down_revision: str | None = "1c9146ec692f"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "notifications",
        sa.Column(
            "id",
            mysql.CHAR(length=36, charset="ascii", collation="ascii_bin"),
            nullable=False,
            comment="通知 ID（UUIDv7）；列表按它倒序分页",
        ),
        sa.Column(
            "user_id",
            mysql.CHAR(length=36, charset="ascii", collation="ascii_bin"),
            nullable=False,
            comment="接收者",
        ),
        sa.Column(
            "type",
            sa.Enum(
                "mention",
                "group_invited",
                "group_removed",
                "group_admin_set",
                "group_admin_unset",
                "group_owner_transferred",
                "group_muted",
                "group_unmuted",
                name="notificationtype",
            ),
            nullable=False,
            comment="通知类型",
        ),
        sa.Column(
            "conversation_id",
            mysql.CHAR(length=36, charset="ascii", collation="ascii_bin"),
            nullable=False,
            comment="相关的群聊",
        ),
        sa.Column(
            "actor_id",
            mysql.CHAR(length=36, charset="ascii", collation="ascii_bin"),
            nullable=False,
            comment="触发者：@ 的发送者，或执行群管理操作的人",
        ),
        sa.Column(
            "message_id",
            mysql.CHAR(length=36, charset="ascii", collation="ascii_bin"),
            nullable=True,
            comment="@ 所在的消息；其他类型为 NULL",
        ),
        sa.Column(
            "created_at",
            mysql.DATETIME(fsp=6),
            nullable=False,
            comment="生成时间（UTC），取事件的发生时间",
        ),
        sa.Column(
            "read_at", mysql.DATETIME(fsp=6), nullable=True, comment="已读时间；NULL 表示未读"
        ),
        sa.CheckConstraint(
            "(type = 'mention') = (message_id IS NOT NULL)", name=op.f("ck_notifications_message")
        ),
        sa.ForeignKeyConstraint(
            ["actor_id"], ["users.id"], name=op.f("fk_notifications_actor_id_users")
        ),
        sa.ForeignKeyConstraint(
            ["conversation_id"],
            ["conversations.id"],
            name=op.f("fk_notifications_conversation_id_conversations"),
        ),
        sa.ForeignKeyConstraint(
            ["message_id"], ["messages.id"], name=op.f("fk_notifications_message_id_messages")
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name=op.f("fk_notifications_user_id_users")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_notifications")),
        comment="通知：只存 ID 与类型，显示的文字在读取时生成",
    )
    op.create_index("ix_notifications_user_id", "notifications", ["user_id", "id"], unique=False)
    op.create_index(
        "ix_notifications_user_unread", "notifications", ["user_id", "read_at"], unique=False
    )


def downgrade() -> None:
    op.drop_index("ix_notifications_user_unread", table_name="notifications")
    op.drop_index("ix_notifications_user_id", table_name="notifications")
    op.drop_table("notifications")
