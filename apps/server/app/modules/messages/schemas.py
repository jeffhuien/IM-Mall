import re
import unicodedata
from typing import Annotated, Any
from uuid import UUID

from pydantic import AfterValidator, BeforeValidator
from pydantic_core import PydanticCustomError

from app.core.schemas import ApiModel, UtcDatetime
from app.modules.users.schemas import UserBrief

CONTENT_MAX = 2000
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


def _parse_conversation_id(value: Any) -> Any:
    if isinstance(value, UUID):
        return value
    try:
        return UUID(value)
    except TypeError, ValueError, AttributeError:
        raise PydanticCustomError("conversation_id_format", "会话 ID 格式不正确") from None


MessageContent = Annotated[str, AfterValidator(_check_content)]
ClientMessageId = Annotated[str, AfterValidator(_check_client_message_id)]
ConversationId = Annotated[UUID, BeforeValidator(_parse_conversation_id)]


class MessageOut(ApiModel):
    """一条消息。历史接口返回它，message.send 的 ack 与 message.created 事件也使用同一结构。"""

    id: UUID
    conversation_id: UUID
    # 会话内序号，从 1 开始连续；消息顺序以它为准，不按时间。
    seq: int
    sender: UserBrief
    client_message_id: str
    content: str
    created_at: UtcDatetime
