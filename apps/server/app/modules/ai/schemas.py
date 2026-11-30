"""确认卡片的接口形态（docs/design/P3-07 4.5 节）。"""

from datetime import datetime
from enum import StrEnum
from uuid import UUID

from app.core.schemas import ApiModel, UtcDatetime
from app.modules.ai.models import AiAction, AiActionStatus, AiActionTool


class AiActionState(StrEnum):
    """返回给客户端的状态：在库里的状态之外，多一个按读取时间算出的 expired。"""

    PENDING = "pending"
    EXPIRED = "expired"
    CONFIRMED = "confirmed"
    CANCELLED = "cancelled"
    EXECUTING = "executing"
    SUCCEEDED = "succeeded"
    FAILED = "failed"


class AiActionItem(ApiModel):
    label: str
    value: str


class AiActionOut(ApiModel):
    id: UUID
    tool: AiActionTool
    # pending 且已过 expiresAt 时为 expired。
    status: AiActionState
    expires_at: UtcDatetime
    # 卡片上显示的条目，由服务端生成；前端不需要知道各工具的参数结构。
    items: list[AiActionItem]
    # 执行结果或取消原因；还没有结果时为 null。
    result_text: str | None
    # 建群成功时为新群，卡片上显示“打开群聊”。
    result_conversation_id: UUID | None


def action_state(action: AiAction, now: datetime) -> AiActionState:
    if action.status == AiActionStatus.PENDING and now >= action.expires_at:
        return AiActionState.EXPIRED
    return AiActionState(action.status.value)


def action_out(action: AiAction, now: datetime) -> AiActionOut:
    return AiActionOut(
        id=action.id,
        tool=action.tool,
        status=action_state(action, now),
        expires_at=action.expires_at,
        items=[AiActionItem.model_validate(item) for item in action.items],
        result_text=action.result_text,
        result_conversation_id=action.result_conversation_id,
    )
