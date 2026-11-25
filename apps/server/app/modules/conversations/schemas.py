from typing import Annotated, Any, Literal, Self
from uuid import UUID

from pydantic import AfterValidator, BeforeValidator, Field, model_validator
from pydantic_core import PydanticCustomError

from app.core.schemas import ApiModel, UtcDatetime
from app.modules.conversations.models import ConversationType, MemberRole
from app.modules.messages.models import MessageType
from app.modules.users.schemas import UserBrief, UserId, has_line_breaking_chars

GROUP_TITLE_MAX = 32
# 在去重之前限制数组长度，避免超大请求体；人数上限另由 GROUP_MAX_MEMBERS 检查。
MEMBER_IDS_MAX_ITEMS = 1000
# 一次邀请的人数；群人数上限另由 GROUP_MAX_MEMBERS 检查。
GROUP_MAX_INVITE = 100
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
    # 文字消息为正文前 60 个字符，换行替换为空格；图片为“[图片]”，文件为“[文件]”；已撤回为空字符串。
    content: str
    created_at: UtcDatetime
    # 已撤回时为撤回者及其昵称，客户端据此显示“某某撤回了一条消息”（docs/design/P2-04 4.1 节）。
    recalled_by: UUID | None
    recalled_by_name: str | None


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
    # 私聊：双方仍是好友；群聊：自己没有被禁言。
    can_send: bool
    # 当前用户的未读数：last_seq - 自己的已读位置。自己发的消息不计入。
    unread_count: int
    # 自己在群里的角色；私聊为 member（docs/design/P2-03 4.1 节）。
    my_role: MemberRole
    # 有未读、未撤回的消息 @ 了我（docs/design/P3-03 3.2 节）；读到那条消息后为 false。
    mentioned_me: bool


class MemberOut(UserBrief):
    """会话成员：用户的公开字段，加上群角色与禁言状态。"""

    role: MemberRole
    muted: bool
    joined_at: UtcDatetime


class ConversationDetail(ConversationSummary):
    # 只表示创建者；群主以成员的 role 为准（P2-03 2.5 节）。
    creator_id: UUID
    # 群主 → 管理员 → 普通成员，同级按加入时间、id；群聊最多 100 人，不分页。
    members: list[MemberOut]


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


class UpdateConversation(ApiModel):
    title: GroupTitle = Field(description="新群名，去除首尾空白后 1～32 个字符")


class AddMembers(ApiModel):
    user_ids: list[UserId] = Field(
        min_length=1,
        max_length=GROUP_MAX_INVITE,
        description="被邀请者的用户 ID，都必须是自己的好友；自己和已在群里的人会被忽略",
    )


class UpdateMember(ApiModel):
    """至少传一个字段（docs/design/P2-03 2.5 节）。"""

    role: MemberRole | None = Field(
        default=None,
        description="admin、member：设置或取消管理员（群主）；owner：把群主转让给对方（群主）",
    )
    muted: bool | None = Field(
        default=None, description="禁言或解除（群主、管理员；只能针对普通成员）"
    )

    @model_validator(mode="after")
    def _not_empty(self) -> Self:
        if self.role is None and self.muted is None:
            raise PydanticCustomError("update_member_empty", "请指定要修改的内容")
        return self


class MarkRead(ApiModel):
    seq: int = Field(ge=0, description="读到的消息 seq；大于会话 last_seq 时按 last_seq 处理")


class ReadState(ApiModel):
    """已读位置；也是实时事件 conversation.read 的载荷（同步到自己的其他连接）。"""

    conversation_id: UUID
    last_read_seq: int
    unread_count: int
