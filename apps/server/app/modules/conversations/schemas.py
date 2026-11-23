from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import AfterValidator, BeforeValidator, Field
from pydantic_core import PydanticCustomError

from app.core.schemas import ApiModel, UtcDatetime
from app.modules.conversations.models import ConversationType
from app.modules.messages.models import MessageType
from app.modules.users.schemas import UserBrief, UserId, has_line_breaking_chars

GROUP_TITLE_MAX = 32
# 在去重之前限制数组长度，避免超大请求体；人数上限另由 GROUP_MAX_MEMBERS 检查。
MEMBER_IDS_MAX_ITEMS = 1000
PREVIEW_LENGTH = 60


def _check_title(value: str) -> str:
    value = value.strip()
    if not 1 <= len(value) <= GROUP_TITLE_MAX:
        raise PydanticCustomError("group_title_length", "群名称为 1～32 个字符")
    if has_line_breaking_chars(value):
        raise PydanticCustomError("group_title_control", "群名称不能包含换行等控制字符")
    return value


GroupTitle = Annotated[str, AfterValidator(_check_title)]


def _parse_conversation_id(value: Any) -> Any:
    if isinstance(value, UUID):
        return value
    try:
        return UUID(value)
    except TypeError, ValueError, AttributeError:
        raise PydanticCustomError("conversation_id_format", "会话 ID 格式不正确") from None


# 请求体中的会话 ID：格式错误时提示“会话 ID 格式不正确”。
ConversationId = Annotated[UUID, BeforeValidator(_parse_conversation_id)]


class MessagePreview(ApiModel):
    """会话列表中最近一条消息的摘要。"""

    seq: int
    sender_id: UUID
    sender_name: str
    type: MessageType
    # 文字消息为正文前 60 个字符，换行替换为空格；图片为“[图片]”，文件为“[文件]”。
    content: str
    created_at: UtcDatetime


class ConversationSummary(ApiModel):
    id: UUID
    type: ConversationType
    # 群名；私聊为 null，显示对方的昵称。
    title: str | None
    # 私聊的对方；群聊为 null。
    peer: UserBrief | None
    member_count: int
    last_seq: int
    last_message: MessagePreview | None
    last_message_at: UtcDatetime | None
    created_at: UtcDatetime
    # 私聊：双方仍是好友；群聊：总是 true。
    can_send: bool
    # 当前用户的未读数：last_seq - 自己的已读位置。自己发的消息不计入。
    unread_count: int


class ConversationDetail(ConversationSummary):
    creator_id: UUID
    # 按加入时间、id 排序，创建者在第一个；群聊最多 100 人，不分页。
    members: list[UserBrief]


class CreateDirect(ApiModel):
    type: Literal["direct"]
    user_id: UserId = Field(description="对方的用户 ID；必须是好友，不能是自己")


class CreateGroup(ApiModel):
    type: Literal["group"]
    title: GroupTitle = Field(description="群名称，去除首尾空白后 1～32 个字符")
    member_ids: list[UserId] = Field(
        default_factory=list,
        max_length=MEMBER_IDS_MAX_ITEMS,
        description="成员 ID，都必须是自己的好友；可以为空（只有自己）。重复与自己会被忽略",
    )


CreateConversation = Annotated[CreateDirect | CreateGroup, Field(discriminator="type")]


class MarkRead(ApiModel):
    seq: int = Field(ge=0, description="读到的消息 seq；大于会话 last_seq 时按 last_seq 处理")


class ReadState(ApiModel):
    """已读位置；也是实时事件 conversation.read 的载荷（同步到自己的其他连接）。"""

    conversation_id: UUID
    last_read_seq: int
    unread_count: int
