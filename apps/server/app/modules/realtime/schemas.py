"""Socket.IO 事件的载荷（docs/design/P1-04 3.4、3.5 节）。

OpenAPI 不覆盖 Socket.IO 事件，前端在 packages/api-client 的 events.ts 中手写对应类型（PRD 5.2）。
"""

from typing import Any

from app.core.error_codes import ErrorCode
from app.core.schemas import ApiModel
from app.modules.messages.schemas import ClientMessageId, ConversationId, MessageContent


class SendMessageEvent(ApiModel):
    """客户端发出的 message.send。"""

    conversation_id: ConversationId
    client_message_id: ClientMessageId
    content: MessageContent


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
