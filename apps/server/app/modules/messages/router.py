"""历史消息（docs/design/P1-04 6.5 节）与撤回（docs/design/P2-04）接口。

发送只走 Socket.IO 的 message.send。
"""

from datetime import UTC, datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Path, Query

from app.api.deps import AUTH_ERRORS, CurrentUserDep, OptionalStorageDep, RealtimeDep, SessionDep
from app.core.error_codes import ErrorCode
from app.core.errors import AppError
from app.core.responses import ApiResponse, CursorData, error_responses
from app.modules.messages import recall, service
from app.modules.messages.schemas import MessageOut

router = APIRouter(tags=["messages"])


@router.get(
    "/conversations/{conversationId}/messages",
    responses=error_responses(*AUTH_ERRORS, ErrorCode.NOT_FOUND, ErrorCode.VALIDATION_FAILED),
)
async def list_messages(
    conversation_id: Annotated[UUID, Path(alias="conversationId")],
    user: CurrentUserDep,
    db: SessionDep,
    storage: OptionalStorageDep,
    before: Annotated[
        int | None, Query(ge=1, description="读取 seq 小于它的消息（向上翻页）")
    ] = None,
    after: Annotated[
        int | None, Query(ge=0, description="读取 seq 大于它的消息（断线补齐、缺口补齐）")
    ] = None,
    limit: Annotated[int, Query(ge=1, le=service.MESSAGE_PAGE_MAX)] = service.MESSAGE_PAGE_DEFAULT,
) -> ApiResponse[CursorData[MessageOut]]:
    """会话的历史消息，rows 按 seq 升序。

    before、after 都不传时返回最新一页；不能同时传。hasMore 为 true 时，把 nextCursor 原样作为
    下一次的 before（向上翻页、最新一页之后）或 after（补齐）。不是成员时返回 404000。
    """
    if before is not None and after is not None:
        raise AppError(
            ErrorCode.VALIDATION_FAILED,
            data={"fields": [{"field": "before", "msg": "before 与 after 不能同时使用"}]},
        )
    return ApiResponse.ok(
        await service.list_messages(
            db, user.id, conversation_id, before=before, after=after, limit=limit, storage=storage
        )
    )


@router.post(
    "/conversations/{conversationId}/messages/{messageId}/recall",
    responses=error_responses(
        *AUTH_ERRORS,
        ErrorCode.FORBIDDEN,
        ErrorCode.NOT_FOUND,
        ErrorCode.CONFLICT,
        ErrorCode.VALIDATION_FAILED,
    ),
)
async def recall_message(
    conversation_id: Annotated[UUID, Path(alias="conversationId")],
    message_id: Annotated[UUID, Path(alias="messageId")],
    user: CurrentUserDep,
    db: SessionDep,
    realtime: RealtimeDep,
) -> ApiResponse[MessageOut]:
    """撤回一条消息，返回撤回后的形态（content 为空，file 为 null，recall 有值）。

    发送者可以撤回自己 2 分钟内的消息；群聊中群主可以撤回任何消息，管理员可以撤回普通成员的消息，
    不受时间限制；被禁言时不能撤回。超时、无权限或被禁言 403000，已撤回 409000，
    不是成员或消息不存在 404000。全部成员收到 message.recalled。
    """
    return ApiResponse.ok(
        await recall.recall_message(
            db, realtime, user.id, conversation_id, message_id, datetime.now(UTC)
        )
    )
