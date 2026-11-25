"""消息提及（docs/design/P3-03 第 1 节）：新表 message_mentions。

只新建表，向前兼容：滚动替换期间旧版本 API 不读写它（P1-07 9.5 节）。

Revision ID: 1c9146ec692f
Revises: 97888efe93e8
Create Date: 2026-11-25 06:55:14.573418

"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import mysql

from alembic import op

revision: str = "1c9146ec692f"
down_revision: str | None = "97888efe93e8"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "message_mentions",
        sa.Column(
            "message_id",
            mysql.CHAR(length=36, charset="ascii", collation="ascii_bin"),
            nullable=False,
            comment="提及所在的消息",
        ),
        sa.Column(
            "user_id",
            mysql.CHAR(length=36, charset="ascii", collation="ascii_bin"),
            nullable=False,
            comment="被提及的成员",
        ),
        sa.Column(
            "conversation_id",
            mysql.CHAR(length=36, charset="ascii", collation="ascii_bin"),
            nullable=False,
            comment="冗余：消息所在会话，用于按会话查未读的提及",
        ),
        sa.Column(
            "seq", sa.BigInteger(), nullable=False, comment="冗余：消息的 seq，与已读位置比较"
        ),
        sa.ForeignKeyConstraint(
            ["message_id"], ["messages.id"], name=op.f("fk_message_mentions_message_id_messages")
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name=op.f("fk_message_mentions_user_id_users")
        ),
        sa.PrimaryKeyConstraint("message_id", "user_id", name=op.f("pk_message_mentions")),
        comment="消息中的 @提及：每个被提及的成员一行",
    )
    op.create_index(
        "ix_message_mentions_user_conversation_seq",
        "message_mentions",
        ["user_id", "conversation_id", "seq"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("ix_message_mentions_user_conversation_seq", table_name="message_mentions")
    op.drop_table("message_mentions")
