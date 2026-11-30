"""AI 助手确认卡片的接口（docs/design/P3-07 4.4 节）：确认、取消。"""

from datetime import UTC, datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Path

from app.api.deps import (
    AUTH_ERRORS,
    CurrentUserDep,
    OutboxDep,
    RealtimeDep,
    SessionDep,
    SettingsDep,
)
from app.core.error_codes import ErrorCode
from app.core.errors import AppError
from app.core.responses import ApiResponse, error_responses
from app.modules.ai import actions
from app.modules.ai.schemas import AiActionOut

router = APIRouter(tags=["ai"])

ActionIdPath = Annotated[UUID, Path(alias="actionId")]

_ERRORS = error_responses(
    *AUTH_ERRORS, ErrorCode.NOT_FOUND, ErrorCode.CONFLICT, ErrorCode.VALIDATION_FAILED
)


async def _decide(
    decision: actions.Decision,
    action_id: UUID,
    user_id: UUID,
    db: SessionDep,
    realtime: RealtimeDep,
    outbox: OutboxDep,
    settings: SettingsDep,
) -> AiActionOut:
    if not settings.ai_enabled:
        raise AppError(ErrorCode.NOT_FOUND, "操作不存在")
    return await actions.decide(
        db, realtime, outbox, user_id, action_id, decision, datetime.now(UTC)
    )


@router.post("/ai/actions/{actionId}/confirm", responses=_ERRORS)
async def confirm_action(
    action_id: ActionIdPath,
    user: CurrentUserDep,
    db: SessionDep,
    realtime: RealtimeDep,
    outbox: OutboxDep,
    settings: SettingsDep,
) -> ApiResponse[AiActionOut]:
    """确认卡片上的操作，由 AI 助手以你的身份执行。只有发起人能确认；重复确认返回当前状态。

    已过期、已取消或已处理时返回 409000，data.action 是卡片的当前状态。
    """
    out = await _decide("confirm", action_id, user.id, db, realtime, outbox, settings)
    return ApiResponse.ok(out)


@router.post("/ai/actions/{actionId}/cancel", responses=_ERRORS)
async def cancel_action(
    action_id: ActionIdPath,
    user: CurrentUserDep,
    db: SessionDep,
    realtime: RealtimeDep,
    outbox: OutboxDep,
    settings: SettingsDep,
) -> ApiResponse[AiActionOut]:
    """取消卡片上的操作。只有发起人能取消；重复取消返回当前状态；已确认的不能取消（409000）。"""
    out = await _decide("cancel", action_id, user.id, db, realtime, outbox, settings)
    return ApiResponse.ok(out)
