"""add last_read_seq

会话成员增加已读位置（docs/design/P1-04 2.10 节）。已有成员按“全部已读”初始化，
升级后不会因为历史消息突然出现大量未读。

Revision ID: 5f0c3a9d7e21
Revises: 98d28dd4f5b2
Create Date: 2026-11-11 19:40:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "5f0c3a9d7e21"
down_revision: str | None = "98d28dd4f5b2"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "conversation_members",
        sa.Column(
            "last_read_seq",
            sa.BigInteger(),
            server_default=sa.text("0"),
            nullable=False,
            comment="已读到的消息序号；未读数 = 会话 last_seq - 它。发消息时推进到自己这条",
        ),
    )
    op.execute(
        "UPDATE conversation_members m JOIN conversations c ON c.id = m.conversation_id "
        "SET m.last_read_seq = c.last_seq"
    )


def downgrade() -> None:
    op.drop_column("conversation_members", "last_read_seq")
