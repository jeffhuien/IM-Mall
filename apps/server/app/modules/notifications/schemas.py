"""通知接口的结构（docs/design/P3-04 第 5 节）。"""

from uuid import UUID

from pydantic import Field

from app.core.schemas import ApiModel, UtcDatetime
from app.modules.notifications.models import NotificationType
from app.modules.users.schemas import UserBrief


class NotificationConversation(ApiModel):
    id: UUID
    # 群名取当前值。
    title: str | None


class NotificationMessage(ApiModel):
    """@ 所在的消息；按当前状态返回，撤回后不再返回正文。"""

    id: UUID
    seq: int
    preview: str = Field(description="正文的前 60 个字符；已撤回时为空字符串")
    recalled: bool


class NotificationOut(ApiModel):
    id: UUID
    type: NotificationType
    conversation: NotificationConversation
    actor: UserBrief
    message: NotificationMessage | None = Field(description="只有 mention 有，其他类型为 null")
    created_at: UtcDatetime
    read_at: UtcDatetime | None


class UnreadCount(ApiModel):
    count: int


class NotificationReadResult(ApiModel):
    unread_count: int


class AiAssistantFeature(ApiModel):
    user_id: UUID = Field(description="AI 助手的用户 ID：打开私聊、邀请进群时使用")


class Features(ApiModel):
    """前端据此显示或隐藏依赖 worker 的功能（docs/design/P3-04 5.4 节）。"""

    notifications: bool = Field(description="通知中心：QUEUE_ENABLED 打开时为 true")
    ai_assistant: AiAssistantFeature | None = Field(
        default=None,
        description="AI 助手（docs/design/P3-06 第 5 节）：启用时给出它的用户 ID，未启用时为 null",
    )
