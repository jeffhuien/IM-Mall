"""事件类型与载荷（docs/design/P3-01 3.1、3.2 节）。

新增事件类型只改这里：在 EventType 加一项，在 PAYLOADS 登记载荷模型。写入前和消费时用同一个
模型校验，两边的字段不会对不上。outbox 事件与 Socket.IO 事件是两套名字，可以同名，互不相干。
"""

from enum import StrEnum
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel

from app.core.schemas import ApiModel, UtcDatetime
from app.modules.conversations.models import MemberRole
from app.modules.messages.models import MessageType


class EventType(StrEnum):
    # 诊断任务（P3-01）：只写日志，可以按要求失败，用来验收转发、重试和死信。
    OPS_PING = "ops.ping"
    # 定时清理（P3-05）：调度器每天写一条，或由 queue cleanup 手动写入。
    OPS_CLEANUP = "ops.cleanup"
    # 新消息（P3-02）：所有类型都写；缩略图、提及（P3-03）、AI 机器人（P3-06）共用。
    MESSAGE_CREATED = "message.created"
    # 群管理（P3-04）：生成通知。
    GROUP_MEMBERS_ADDED = "group.members_added"
    GROUP_MEMBER_REMOVED = "group.member_removed"
    GROUP_MEMBER_UPDATED = "group.member_updated"
    # AI 助手的确认卡片被确认或取消（P3-07）：worker 恢复智能体。
    AI_ACTION_DECIDED = "ai.action.decided"


class EventPayload(ApiModel):
    """载荷只放 ID 和少量字段；消费者从 MySQL 读最新状态。"""


class PingPayload(EventPayload):
    # 设置时，ping 任务在这个时间之前一直失败（queue ping --fail-for）。
    fail_until: UtcDatetime | None = None


class CleanupPayload(EventPayload):
    # schedule：调度器每天投递；manual：queue cleanup 手动触发。
    trigger: Literal["schedule", "manual"] = "schedule"
    # 只统计每类会删除多少条，不删除。
    dry_run: bool = False


class MessageCreated(EventPayload):
    """只有 ID 和类型，正文不进 outbox 和 RabbitMQ。"""

    message_id: UUID
    conversation_id: UUID
    sender_id: UUID
    type: MessageType


class GroupMembersAdded(EventPayload):
    """被拉进群：邀请，或建群时的初始成员（不含创建者）。"""

    conversation_id: UUID
    operator_id: UUID
    user_ids: list[UUID]


class GroupMemberRemoved(EventPayload):
    """被他人移出群；自己退群不写。"""

    conversation_id: UUID
    operator_id: UUID
    user_id: UUID


class GroupMemberUpdated(EventPayload):
    """角色或禁言有变化；没变的字段为 None。"""

    conversation_id: UUID
    operator_id: UUID
    user_id: UUID
    role: MemberRole | None = None
    muted: bool | None = None


class AiActionDecided(EventPayload):
    """确认或取消；决定本身从 ai_actions 读取。"""

    action_id: UUID


PAYLOADS: dict[EventType, type[EventPayload]] = {
    EventType.OPS_PING: PingPayload,
    EventType.OPS_CLEANUP: CleanupPayload,
    EventType.MESSAGE_CREATED: MessageCreated,
    EventType.GROUP_MEMBERS_ADDED: GroupMembersAdded,
    EventType.GROUP_MEMBER_REMOVED: GroupMemberRemoved,
    EventType.GROUP_MEMBER_UPDATED: GroupMemberUpdated,
    EventType.AI_ACTION_DECIDED: AiActionDecided,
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
