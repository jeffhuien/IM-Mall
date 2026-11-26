"""通知接口（docs/design/P3-04 第 5 节）。"""

from datetime import UTC, datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Path, Query

from app.api.deps import AUTH_ERRORS, CurrentUserDep, RealtimeDep, SessionDep, SettingsDep
from app.core.error_codes import ErrorCode
from app.core.responses import ApiResponse, CursorData, error_responses
from app.modules.ai.bot import AI_ASSISTANT_ID
from app.modules.notifications import service
from app.modules.notifications.schemas import (
    AiAssistantFeature,
    Features,
    NotificationOut,
    NotificationReadResult,
    UnreadCount,
)

router = APIRouter(tags=["notifications"])

NotificationIdPath = Annotated[UUID, Path(alias="notificationId")]


@router.get("/features")
async def get_features(settings: SettingsDep) -> ApiResponse[Features]:
    """依赖 worker 的功能是否启用；不需要登录。关闭时前端不显示对应入口（通知中心、AI 助手）。"""
    assistant = AiAssistantFeature(user_id=AI_ASSISTANT_ID) if settings.ai_enabled else None
    return ApiResponse.ok(Features(notifications=settings.queue_enabled, ai_assistant=assistant))


@router.get(
    "/notifications",
    responses=error_responses(*AUTH_ERRORS, ErrorCode.VALIDATION_FAILED),
)
async def list_notifications(
    user: CurrentUserDep,
    db: SessionDep,
    cursor: Annotated[UUID | None, Query(description="上一页返回的 nextCursor")] = None,
    limit: Annotated[int, Query(ge=1, le=50)] = 20,
) -> ApiResponse[CursorData[NotificationOut]]:
    """自己的通知，新的在前。显示的文字由客户端按 type 与各字段生成。"""
    return ApiResponse.ok(await service.list_notifications(db, user.id, cursor, limit))


@router.get("/notifications/unread-count", responses=error_responses(*AUTH_ERRORS))
async def get_unread_count(user: CurrentUserDep, db: SessionDep) -> ApiResponse[UnreadCount]:
    return ApiResponse.ok(UnreadCount(count=await service.unread_count(db, user.id)))


@router.post(
    "/notifications/{notificationId}/read",
    responses=error_responses(*AUTH_ERRORS, ErrorCode.NOT_FOUND, ErrorCode.VALIDATION_FAILED),
)
async def mark_read(
    notification_id: NotificationIdPath,
    user: CurrentUserDep,
    db: SessionDep,
    realtime: RealtimeDep,
) -> ApiResponse[NotificationReadResult]:
    """标为已读（幂等）。有变化时向自己的全部连接发 notification.read。"""
    count = await service.mark_read(db, realtime, user.id, notification_id, datetime.now(UTC))
    return ApiResponse.ok(NotificationReadResult(unread_count=count))


@router.post("/notifications/read-all", responses=error_responses(*AUTH_ERRORS))
async def mark_all_read(
    user: CurrentUserDep, db: SessionDep, realtime: RealtimeDep
) -> ApiResponse[NotificationReadResult]:
    """全部标为已读。有变化时向自己的全部连接发 notification.read（ids 为 null）。"""
    count = await service.mark_all_read(db, realtime, user.id, datetime.now(UTC))
    return ApiResponse.ok(NotificationReadResult(unread_count=count))
