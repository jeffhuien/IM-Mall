"""outbox 与幂等记录（docs/design/P3-01 第 2 节）。"""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import JSON, Index, String
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base
from app.db.ids import new_id
from app.db.types import UtcDateTime, UuidStr


class OutboxEvent(Base):
    __tablename__ = "outbox_events"
    __table_args__ = (
        # 转发器查 published_at IS NULL ORDER BY id；清理查 published_at < ?（P3-05）。
        Index("ix_outbox_events_published", "published_at", "id"),
        {"comment": "待发布到 RabbitMQ 的领域事件（Transactional Outbox）"},
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UuidStr,
        primary_key=True,
        default=new_id,
        comment="事件 ID（UUIDv7，由应用生成）；也是 AMQP message_id 与幂等键",
    )
    event_type: Mapped[str] = mapped_column(
        String(64), comment="事件类型，同时是 RabbitMQ 路由键，如 message.created"
    )
    payload: Mapped[dict[str, Any]] = mapped_column(
        JSON, comment="事件数据：只放 ID 和少量字段，消费者从 MySQL 读最新状态"
    )
    request_id: Mapped[str | None] = mapped_column(
        String(64), comment="产生事件的请求 ID，串联 API 与 worker 日志"
    )
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, comment="写入时间（UTC）")
    published_at: Mapped[datetime | None] = mapped_column(
        UtcDateTime, comment="收到 broker 确认的时间；NULL 表示未发布"
    )


class ProcessedEvent(Base):
    __tablename__ = "processed_events"
    __table_args__ = ({"comment": "各任务已处理的事件，用于幂等消费"},)

    task: Mapped[str] = mapped_column(String(64), primary_key=True, comment="任务名，如 thumbnail")
    event_id: Mapped[uuid.UUID] = mapped_column(
        UuidStr, primary_key=True, comment="已处理的事件 ID"
    )
    processed_at: Mapped[datetime] = mapped_column(
        UtcDateTime, index=True, comment="处理完成时间（UTC）"
    )
