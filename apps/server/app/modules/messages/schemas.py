import re
import unicodedata
from typing import Annotated
from uuid import UUID

from pydantic import AfterValidator
from pydantic_core import PydanticCustomError

from app.core.schemas import ApiModel, UtcDatetime
from app.modules.ai.schemas import AiActionOut

# ConversationId 定义在 conversations.schemas，这里重新导出，供原有的引用继续使用。
from app.modules.conversations.schemas import ConversationId
from app.modules.files.schemas import FileOut
from app.modules.messages.models import MessageType
from app.modules.users.schemas import UserBrief

__all__ = ["ConversationId"]

CONTENT_MAX = 2000
# 一条消息最多 @ 的成员数（docs/design/P3-03 2.1 节）。
MENTIONS_MAX = 20
_CLIENT_MESSAGE_ID = re.compile(r"[A-Za-z0-9_-]{1,64}")
# 正文允许换行和制表符，其他控制字符（Unicode 类别 Cc）不允许。
_ALLOWED_CONTROL = frozenset("\n\t")


def _check_content(value: str) -> str:
    """换行统一为 \\n，去除首尾空白后 1～2000 个字符（按码点，与 VARCHAR(2000) 一致）。"""
    value = value.replace("\r\n", "\n").replace("\r", "\n").strip()
    if not value:
        raise PydanticCustomError("content_empty", "消息不能为空")
    if len(value) > CONTENT_MAX:
        raise PydanticCustomError("content_too_long", "消息最多 2000 个字符")
    if any(unicodedata.category(char) == "Cc" and char not in _ALLOWED_CONTROL for char in value):
        raise PydanticCustomError("content_control", "消息不能包含控制字符")
    return value


def _check_client_message_id(value: str) -> str:
    if not _CLIENT_MESSAGE_ID.fullmatch(value):
        raise PydanticCustomError(
            "client_message_id_format", "clientMessageId 为 1～64 位字母、数字、下划线或连字符"
        )
    return value


MessageContent = Annotated[str, AfterValidator(_check_content)]
ClientMessageId = Annotated[str, AfterValidator(_check_client_message_id)]


class MessageRecall(ApiModel):
    """消息的撤回信息（docs/design/P2-04 4.1 节）。"""

    # 撤回者：发送者本人，或群主、管理员。
    by: UserBrief
    at: UtcDatetime


class MessageOut(ApiModel):
    """一条消息。历史接口返回它，message.send 的 ack 与 message.created 事件也使用同一结构。"""

    id: UUID
    conversation_id: UUID
    # 会话内序号，从 1 开始连续；消息顺序以它为准，不按时间。
    seq: int
    sender: UserBrief
    client_message_id: str
    type: MessageType
    # 文字消息的正文；图片、文件消息与已撤回的消息为空字符串。
    content: str
    # 图片、文件消息引用的文件（docs/design/P2-01 5.3 节）；文字消息与已撤回的消息为 null。
    file: FileOut | None
    created_at: UtcDatetime
    # 已撤回时有值（docs/design/P2-04）；type 保持原值。
    recall: MessageRecall | None
    # 被 @ 的成员 ID，按发送时的顺序（docs/design/P3-03 3.1 节）；没有提及、已撤回时为 []。
    mentions: list[UUID]
    # AI 助手的确认卡片（type 为 ai_action，docs/design/P3-07 4.5 节）；其他类型为 null。
    action: AiActionOut | None = None
