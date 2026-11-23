"""历史消息接口（docs/design/P1-04 6.5 节）。发送只走 Socket.IO 的 message.send。"""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Path, Query

from app.api.deps import AUTH_ERRORS, CurrentUserDep, OptionalStorageDep, SessionDep
from app.core.error_codes import ErrorCode
from app.core.errors import AppError
from app.core.responses import ApiResponse, CursorData, error_responses
from app.modules.messages import service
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
