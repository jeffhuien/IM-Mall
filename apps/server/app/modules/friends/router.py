"""好友与好友申请接口（docs/design/P1-03 第 5 节），全部是资源接口。

处理申请是“修改申请资源的状态”（PATCH），不写成 /accept 动作接口（接口规范 2.1 节）。
"""

from datetime import UTC, datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Path, Query, status

from app.api.deps import AUTH_ERRORS, CurrentUserDep, PresenceDep, RealtimeDep, SessionDep
from app.core.error_codes import ErrorCode
from app.core.responses import ApiResponse, CursorData, ListData, error_responses
from app.modules.friends import service
from app.modules.friends.models import FriendRequestStatus
from app.modules.friends.schemas import (
    Friend,
    FriendRequestOut,
    HandleFriendRequest,
    PendingCount,
    SendFriendRequest,
)

router = APIRouter(tags=["friends"])

_V = ErrorCode.VALIDATION_FAILED


@router.get("/friends", responses=error_responses(*AUTH_ERRORS))
async def list_friends(
    user: CurrentUserDep, db: SessionDep, presence: PresenceDep
) -> ApiResponse[ListData[Friend]]:
    """当前用户的全部好友，按昵称排序，带在线状态。不分页：好友数最多 500。

    在线状态之后的变化经 Socket.IO 的 presence.changed 推送。
    """
    return ApiResponse.ok(ListData(rows=await service.list_friends(db, presence, user.id)))


@router.delete("/friends/{userId}", responses=error_responses(*AUTH_ERRORS, _V))
async def remove_friend(
    user_id: Annotated[UUID, Path(alias="userId")], user: CurrentUserDep, db: SessionDep
) -> ApiResponse[None]:
    """删除好友，双方关系同时解除，不通知对方。本来就不是好友时同样返回成功。"""
    await service.remove_friend(db, user, user_id)
    return ApiResponse.ok()


@router.get("/friend-requests", responses=error_responses(*AUTH_ERRORS, _V))
async def list_requests(
    user: CurrentUserDep,
    db: SessionDep,
    direction: Annotated[service.Direction, Query(description="received 收到的；sent 发出的")],
    cursor: Annotated[UUID | None, Query(description="上一页的 nextCursor，首页不传")] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
) -> ApiResponse[CursorData[FriendRequestOut]]:
    """好友申请列表，最新的在前，包含所有状态。"""
    return ApiResponse.ok(await service.list_requests(db, user.id, direction, cursor, limit))


@router.get("/friend-requests/pending-count", responses=error_responses(*AUTH_ERRORS))
async def pending_count(user: CurrentUserDep, db: SessionDep) -> ApiResponse[PendingCount]:
    """收到的待处理申请数，用于导航上的角标。"""
    return ApiResponse.ok(PendingCount(count=await service.pending_count(db, user.id)))


@router.post(
    "/friend-requests",
    status_code=status.HTTP_201_CREATED,
    responses=error_responses(
        *AUTH_ERRORS,
        ErrorCode.NOT_FOUND,
        ErrorCode.CONFLICT,
        _V,
        ErrorCode.TOO_MANY_REQUESTS,
    ),
)
async def send_request(
    body: SendFriendRequest, user: CurrentUserDep, db: SessionDep, realtime: RealtimeDep
) -> ApiResponse[FriendRequestOut]:
    """发送好友申请。对方已向自己申请时直接成为好友，返回的 status 为 accepted。"""
    result = await service.send_request(
        db, realtime, user, body.to_user_id, body.message, datetime.now(UTC)
    )
    return ApiResponse.ok(result)


@router.patch(
    "/friend-requests/{requestId}",
    responses=error_responses(*AUTH_ERRORS, ErrorCode.NOT_FOUND, ErrorCode.CONFLICT, _V),
)
async def handle_request(
    request_id: Annotated[UUID, Path(alias="requestId")],
    body: HandleFriendRequest,
    user: CurrentUserDep,
    db: SessionDep,
    realtime: RealtimeDep,
) -> ApiResponse[FriendRequestOut]:
    """接收方同意（accepted）或拒绝（rejected）一条待处理申请。"""
    result = await service.handle_request(
        db, realtime, user, request_id, FriendRequestStatus(body.status), datetime.now(UTC)
    )
    return ApiResponse.ok(result)
