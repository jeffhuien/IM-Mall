"""业务代码写事件的唯一入口（docs/design/P3-01 3.1 节）。

add() 只把一行加进调用方的会话：随业务数据一起提交、一起回滚，不单独提交。
QUEUE_ENABLED=false 时什么也不做（P3 PRD D11）：线上没有 worker，事件不会无限积压。
"""

from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.request_context import current_request_id
from app.db.ids import new_id
from app.events.models import OutboxEvent
from app.events.types import EventType, dump_payload


class Outbox:
    def __init__(self, enabled: bool):
        self.enabled = enabled

    def add(
        self,
        db: AsyncSession,
        event_type: EventType,
        payload: BaseModel | dict[str, Any],
        *,
        now: datetime | None = None,
    ) -> UUID | None:
        """在调用方的事务里加一条事件，返回事件 ID；关闭时返回 None。"""
        if not self.enabled:
            return None
        request_id = current_request_id()
        event = OutboxEvent(
            id=new_id(),
            event_type=event_type.value,
            payload=dump_payload(event_type, payload),
            request_id=None if request_id == "-" else request_id,
            created_at=now or datetime.now(UTC),
        )
        db.add(event)
        return event.id
