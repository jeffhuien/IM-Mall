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
    OutboxDep,
    RateLimiterDep,
    RealtimeDep,
    SessionDep,
    SettingsDep,
)
from app.core.error_codes import ErrorCode
from app.core.responses import ApiResponse, ListData, error_responses
from app.modules.conversations import groups, service
from app.modules.conversations.schemas import (
    AddMembers,
    ConversationDetail,
    ConversationSummary,
    CreateConversation,
    CreateDirect,
    MarkRead,
    MemberOut,
    ReadState,
    UpdateConversation,
    UpdateMember,
)

router = APIRouter(tags=["conversations"])

ConversationIdPath = Annotated[UUID, Path(alias="conversationId")]
UserIdPath = Annotated[UUID, Path(alias="userId")]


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
    outbox: OutboxDep,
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
        db, limiter, realtime, settings, user, body.title, body.member_ids, now, outbox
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


# ---- 群管理（docs/design/P2-03） ----


@router.patch(
    "/conversations/{conversationId}",
    responses=error_responses(
        *AUTH_ERRORS, ErrorCode.FORBIDDEN, ErrorCode.NOT_FOUND, ErrorCode.VALIDATION_FAILED
    ),
)
async def update_conversation(
    conversation_id: ConversationIdPath,
    body: UpdateConversation,
    user: CurrentUserDep,
    db: SessionDep,
    realtime: RealtimeDep,
) -> ApiResponse[ConversationDetail]:
    """修改群名：群主、管理员可以修改。私聊返回 403000。

    其他成员收到 conversation.updated。与原名相同时不修改、不推送。
    """
    return ApiResponse.ok(await groups.rename(db, realtime, user.id, conversation_id, body.title))


@router.post(
    "/conversations/{conversationId}/members",
    status_code=status.HTTP_201_CREATED,
    responses=error_responses(
        *AUTH_ERRORS, ErrorCode.FORBIDDEN, ErrorCode.NOT_FOUND, ErrorCode.VALIDATION_FAILED
    ),
)
async def add_members(
    conversation_id: ConversationIdPath,
    body: AddMembers,
    user: CurrentUserDep,
    db: SessionDep,
    realtime: RealtimeDep,
    outbox: OutboxDep,
    settings: SettingsDep,
) -> ApiResponse[ListData[MemberOut]]:
    """邀请好友入群：任何成员都可以邀请自己的好友，被邀请者直接入群。

    rows 只含本次新加入的成员，自己和已在群里的人被忽略。人数含群主不超过上限（默认 100）。
    新成员收到 conversation.created，原有成员收到 conversation.updated。
    """
    rows = await groups.add_members(
        db,
        realtime,
        settings,
        user.id,
        conversation_id,
        body.user_ids,
        datetime.now(UTC),
        outbox,
    )
    return ApiResponse.ok(ListData(rows=rows))


@router.patch(
    "/conversations/{conversationId}/members/{userId}",
    responses=error_responses(
        *AUTH_ERRORS, ErrorCode.FORBIDDEN, ErrorCode.NOT_FOUND, ErrorCode.VALIDATION_FAILED
    ),
)
async def update_member(
    conversation_id: ConversationIdPath,
    target_id: UserIdPath,
    body: UpdateMember,
    user: CurrentUserDep,
    db: SessionDep,
    realtime: RealtimeDep,
    outbox: OutboxDep,
) -> ApiResponse[MemberOut]:
    """修改成员的角色或禁言状态。

    - role 为 admin、member：设置或取消管理员，只有群主可以。
    - role 为 owner：把群主转让给对方，自己变为普通成员。
    - muted：禁言或解除，群主、管理员可以，只能针对普通成员；设为管理员时自动解除禁言。

    任一权限不满足时整个请求返回 403000。全部成员收到 conversation.updated。
    """
    return ApiResponse.ok(
        await groups.update_member(db, realtime, user.id, conversation_id, target_id, body, outbox)
    )


@router.delete(
    "/conversations/{conversationId}/members/{userId}",
    responses=error_responses(
        *AUTH_ERRORS,
        ErrorCode.FORBIDDEN,
        ErrorCode.NOT_FOUND,
        ErrorCode.CONFLICT,
        ErrorCode.VALIDATION_FAILED,
    ),
)
async def remove_member(
    conversation_id: ConversationIdPath,
    target_id: UserIdPath,
    user: CurrentUserDep,
    db: SessionDep,
    realtime: RealtimeDep,
    outbox: OutboxDep,
) -> ApiResponse[None]:
    """移除成员；userId 是自己时为退出群聊。

    群主可以移除管理员和普通成员，管理员只能移除普通成员。群主退群返回 409000，须先转让。
    对方已不是成员时返回 200。被移除者收到 conversation.removed，其余成员收到 conversation.updated。
    """
    await groups.remove_member(db, realtime, user.id, conversation_id, target_id, outbox)
    return ApiResponse.ok()
