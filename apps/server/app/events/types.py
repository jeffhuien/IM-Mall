"""事件类型与载荷（docs/design/P3-01 3.1、3.2 节）。

新增事件类型只改这里：在 EventType 加一项，在 PAYLOADS 登记载荷模型。写入前和消费时用同一个
模型校验，两边的字段不会对不上。outbox 事件与 Socket.IO 事件是两套名字，可以同名，互不相干。
"""

from enum import StrEnum
from typing import Any
from uuid import UUID

from pydantic import BaseModel

from app.core.schemas import ApiModel, UtcDatetime
from app.modules.messages.models import MessageType


class EventType(StrEnum):
    # 诊断任务（P3-01）：只写日志，可以按要求失败，用来验收转发、重试和死信。
    OPS_PING = "ops.ping"
    # 新消息（P3-02）：所有类型都写；缩略图、提及（P3-03）、AI 机器人（P3-06）共用。
    MESSAGE_CREATED = "message.created"


class EventPayload(ApiModel):
    """载荷只放 ID 和少量字段；消费者从 MySQL 读最新状态。"""


class PingPayload(EventPayload):
    # 设置时，ping 任务在这个时间之前一直失败（queue ping --fail-for）。
    fail_until: UtcDatetime | None = None


class MessageCreated(EventPayload):
    """只有 ID 和类型，正文不进 outbox 和 RabbitMQ。"""

    message_id: UUID
    conversation_id: UUID
    sender_id: UUID
    type: MessageType


PAYLOADS: dict[EventType, type[EventPayload]] = {
    EventType.OPS_PING: PingPayload,
    EventType.MESSAGE_CREATED: MessageCreated,
}


class Envelope(ApiModel):
    """AMQP 消息正文：{"id", "type", "occurredAt", "requestId", "payload"}。"""

    id: UUID
    type: EventType
    occurred_at: UtcDatetime
    request_id: str | None = None
    payload: dict[str, Any]

    def parsed_payload(self) -> EventPayload:
        return PAYLOADS[self.type].model_validate(self.payload)


def dump_payload(event_type: EventType, payload: BaseModel | dict[str, Any]) -> dict[str, Any]:
    """按事件类型的模型校验并转为 JSON 可写的 dict（camelCase）。"""
    model = PAYLOADS[event_type]
    if not isinstance(payload, model):
        payload = model.model_validate(payload)
    return payload.model_dump(mode="json", by_alias=True)
