"""会话接口（docs/design/P1-04 第 6 节）。

发送消息只走 Socket.IO 的 message.send，不提供 REST 接口。
"""

from datetime import UTC, datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Path, Response, status

from app.api.deps import (
    AUTH_ERRORS,
    CurrentUserDep,
    RateLimiterDep,
    RealtimeDep,
    SessionDep,
    SettingsDep,
)
from app.core.error_codes import ErrorCode
from app.core.responses import ApiResponse, ListData, error_responses
from app.modules.conversations import service
from app.modules.conversations.schemas import (
    ConversationDetail,
    ConversationSummary,
    CreateConversation,
    CreateDirect,
    MarkRead,
    ReadState,
)

router = APIRouter(tags=["conversations"])

ConversationIdPath = Annotated[UUID, Path(alias="conversationId")]


@router.get("/conversations", responses=error_responses(*AUTH_ERRORS))
async def list_conversations(
    user: CurrentUserDep, db: SessionDep
) -> ApiResponse[ListData[ConversationSummary]]:
    """当前用户的会话：全部群聊，加上至少有一条消息的私聊。

    按最近消息时间倒序，还没有消息的按创建时间。不分页。
    """
    return ApiResponse.ok(ListData(rows=await service.list_conversations(db, user.id)))


@router.post(
    "/conversations",
    status_code=status.HTTP_201_CREATED,
    responses={
        200: {"description": "私聊已存在，返回原来的会话"},
        **error_responses(
            *AUTH_ERRORS,
            ErrorCode.FORBIDDEN,
            ErrorCode.NOT_FOUND,
            ErrorCode.VALIDATION_FAILED,
            ErrorCode.TOO_MANY_REQUESTS,
        ),
    },
)
async def create_conversation(
    body: CreateConversation,
    response: Response,
    user: CurrentUserDep,
    db: SessionDep,
    limiter: RateLimiterDep,
    realtime: RealtimeDep,
    settings: SettingsDep,
) -> ApiResponse[ConversationDetail]:
    """创建或获取私聊（type=direct），或创建群聊（type=group）。

    - 私聊只能与好友发起；同一对用户只有一个私聊，已存在时返回 200 和原会话。私聊有第一条消息后
      才出现在双方的会话列表中，新建时不通知对方。
    - 群聊成员从自己的好友中选，可以为空（只有自己）；人数含自己不超过上限（默认 100）。创建后
      其他成员收到 conversation.created。
    - 新建会话（私聊与群聊合计）每小时最多 30 个，发起已存在的私聊不计。
    """
    now = datetime.now(UTC)
    if isinstance(body, CreateDirect):
        detail, created = await service.create_direct(db, limiter, user, body.user_id, now)
        if not created:
            response.status_code = status.HTTP_200_OK
        return ApiResponse.ok(detail)
    detail = await service.create_group(
        db, limiter, realtime, settings, user, body.title, body.member_ids, now
    )
    return ApiResponse.ok(detail)


@router.get(
    "/conversations/{conversationId}",
    responses=error_responses(*AUTH_ERRORS, ErrorCode.NOT_FOUND, ErrorCode.VALIDATION_FAILED),
)
async def get_conversation(
    conversation_id: ConversationIdPath, user: CurrentUserDep, db: SessionDep
) -> ApiResponse[ConversationDetail]:
    """会话详情与全部成员。不是成员时返回 404000。"""
    return ApiResponse.ok(await service.get_conversation(db, user.id, conversation_id))


@router.post(
    "/conversations/{conversationId}/read",
    responses=error_responses(*AUTH_ERRORS, ErrorCode.NOT_FOUND, ErrorCode.VALIDATION_FAILED),
)
async def mark_read(
    conversation_id: ConversationIdPath,
    body: MarkRead,
    user: CurrentUserDep,
    db: SessionDep,
    realtime: RealtimeDep,
) -> ApiResponse[ReadState]:
    """把已读位置推进到 seq，返回新的已读位置与未读数。

    只前进不后退，超过会话最新 seq 时按最新 seq 处理。有变化时向自己的全部连接发送
    conversation.read，其他标签页和设备同步清掉未读。
    """
    return ApiResponse.ok(await service.mark_read(db, realtime, user.id, conversation_id, body.seq))
