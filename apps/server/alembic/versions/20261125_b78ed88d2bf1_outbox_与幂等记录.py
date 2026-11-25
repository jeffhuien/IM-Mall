"""outbox 与幂等记录（docs/design/P3-01 第 2 节）：outbox_events、processed_events 两张新表。

只新建表，向前兼容：滚动替换期间旧版本 API 不读写它们（P1-07 9.5 节）。

Revision ID: b78ed88d2bf1
Revises: afaa5c3c5b50
Create Date: 2026-11-25 04:38:57.378506

"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import mysql

from alembic import op

revision: str = "b78ed88d2bf1"
down_revision: str | None = "afaa5c3c5b50"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "outbox_events",
        sa.Column(
            "id",
            mysql.CHAR(length=36, charset="ascii", collation="ascii_bin"),
            nullable=False,
            comment="事件 ID（UUIDv7，由应用生成）；也是 AMQP message_id 与幂等键",
        ),
        sa.Column(
            "event_type",
            sa.String(length=64),
            nullable=False,
            comment="事件类型，同时是 RabbitMQ 路由键，如 message.created",
        ),
        sa.Column(
            "payload",
            sa.JSON(),
            nullable=False,
            comment="事件数据：只放 ID 和少量字段，消费者从 MySQL 读最新状态",
        ),
        sa.Column(
            "request_id",
            sa.String(length=64),
            nullable=True,
            comment="产生事件的请求 ID，串联 API 与 worker 日志",
        ),
        sa.Column("created_at", mysql.DATETIME(fsp=6), nullable=False, comment="写入时间（UTC）"),
        sa.Column(
            "published_at",
            mysql.DATETIME(fsp=6),
            nullable=True,
            comment="收到 broker 确认的时间；NULL 表示未发布",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_outbox_events")),
        comment="待发布到 RabbitMQ 的领域事件（Transactional Outbox）",
    )
    op.create_index(
        "ix_outbox_events_published", "outbox_events", ["published_at", "id"], unique=False
    )
    op.create_table(
        "processed_events",
        sa.Column("task", sa.String(length=64), nullable=False, comment="任务名，如 thumbnail"),
        sa.Column(
            "event_id",
            mysql.CHAR(length=36, charset="ascii", collation="ascii_bin"),
            nullable=False,
            comment="已处理的事件 ID",
        ),
        sa.Column(
            "processed_at", mysql.DATETIME(fsp=6), nullable=False, comment="处理完成时间（UTC）"
        ),
        sa.PrimaryKeyConstraint("task", "event_id", name=op.f("pk_processed_events")),
        comment="各任务已处理的事件，用于幂等消费",
    )
    op.create_index(
        op.f("ix_processed_events_processed_at"), "processed_events", ["processed_at"], unique=False
    )


def downgrade() -> None:
    op.drop_index(op.f("ix_processed_events_processed_at"), table_name="processed_events")
    op.drop_table("processed_events")
    op.drop_index("ix_outbox_events_published", table_name="outbox_events")
    op.drop_table("outbox_events")
