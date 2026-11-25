"""Socket.IO 事件的载荷（docs/design/P1-04 3.4、3.5 节）。

OpenAPI 不覆盖 Socket.IO 事件，前端在 packages/api-client 的 events.ts 中手写对应类型（PRD 5.2）。
"""

from typing import Annotated, Any
from uuid import UUID

from pydantic import BeforeValidator, Field
from pydantic_core import PydanticCustomError

from app.core.error_codes import ErrorCode
from app.core.schemas import ApiModel
from app.modules.messages.models import MessageType
from app.modules.messages.schemas import (
    MENTIONS_MAX,
    ClientMessageId,
    ConversationId,
    MessageContent,
)

# 图片宽高只用于排版，范围放宽到常见相机与长截图。
IMAGE_DIMENSION_MAX = 20_000


def _parse_file_id(value: Any) -> Any:
    if isinstance(value, UUID):
        return value
    try:
        return UUID(value)
    except TypeError, ValueError, AttributeError:
        raise PydanticCustomError("file_id_format", "文件 ID 格式不正确") from None


FileId = Annotated[UUID, BeforeValidator(_parse_file_id)]
Dimension = Annotated[int, Field(ge=1, le=IMAGE_DIMENSION_MAX)]


class SendMessageEvent(ApiModel):
    """客户端发出的 message.send。

    type 缺省为 text，规则与 P1-04 相同；image、file 引用 POST /uploads 申请并已上传的文件
    （docs/design/P2-01 5.2 节）。字段之间的约束由 field_errors() 检查，错误标在对应字段上。
    """

    conversation_id: ConversationId
    client_message_id: ClientMessageId
    type: MessageType = MessageType.TEXT
    content: MessageContent | None = None
    file_id: FileId | None = None
    width: Dimension | None = None
    height: Dimension | None = None
    # 被 @ 的成员（docs/design/P3-03 2.1 节）：只用于文字消息，最多 20 个；服务端按当时的成员过滤。
    mentions: list[UUID] | None = Field(default=None, max_length=MENTIONS_MAX)

    def field_errors(self) -> list[dict[str, str]]:
        """按 type 检查字段组合，返回接口规范 5.3 节的 data.fields；没有错误时为空列表。"""
        errors: list[dict[str, str]] = []

        def error(field: str, msg: str) -> None:
            errors.append({"field": field, "msg": msg})

        if self.mentions and self.type != MessageType.TEXT:
            error("mentions", "只有文字消息可以 @成员")
        if self.type == MessageType.TEXT:
            if self.content is None:
                error("content", "消息不能为空")
            if self.file_id is not None:
                error("fileId", "文字消息不能引用文件")
            if self.width is not None or self.height is not None:
                error("width", "文字消息没有宽高")
            return errors
        if self.content is not None:
            error("content", "图片和文件消息不能附带文字")
        if self.file_id is None:
            error("fileId", "请先上传文件")
        if self.type == MessageType.IMAGE:
            if self.width is None:
                error("width", "请提供图片宽度")
            if self.height is None:
                error("height", "请提供图片高度")
        elif self.width is not None or self.height is not None:
            error("width", "文件消息没有宽高")
        return errors


def ack(
    code: ErrorCode,
    request_id: str,
    *,
    data: Any = None,
    msg: str | None = None,
) -> dict[str, Any]:
    """ack 与 REST 的统一响应结构相同：{code, data, msg, requestId}，客户端复用同一套错误处理。"""
    return {
        "code": int(code),
        "data": data,
        "msg": msg or code.default_msg,
        "requestId": request_id,
    }


def error_event(code: ErrorCode, msg: str | None = None) -> dict[str, Any]:
    """与具体请求无关的错误（令牌过期、会话被吊销），通过 error 事件发给单个连接。"""
    return {"code": int(code), "msg": msg or code.default_msg}
