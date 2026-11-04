"""存活检查不依赖下游服务；就绪检查会检查数据库。部署探针只看 HTTP 状态码。"""

import logging

from fastapi import APIRouter
from sqlalchemy import text

from app.api.deps import SessionDep
from app.core.error_codes import ErrorCode
from app.core.errors import AppError
from app.core.responses import ApiResponse, error_responses
from app.core.schemas import ApiModel

logger = logging.getLogger("im_mall.operations")

router = APIRouter(tags=["operations"])


class HealthStatus(ApiModel):
    status: str


class ReadyStatus(ApiModel):
    status: str
    database: str


@router.get("/health")
async def health() -> ApiResponse[HealthStatus]:
    return ApiResponse.ok(HealthStatus(status="ok"))


@router.get("/ready", responses=error_responses(ErrorCode.SERVICE_UNAVAILABLE))
async def ready(session: SessionDep) -> ApiResponse[ReadyStatus]:
    try:
        await session.execute(text("SELECT 1"))
    except Exception as exc:
        logger.warning("readiness_failed dependency=database error=%s", type(exc).__name__)
        raise AppError(
            ErrorCode.SERVICE_UNAVAILABLE, "数据库不可用", data={"database": "unavailable"}
        ) from exc
    return ApiResponse.ok(ReadyStatus(status="ready", database="ok"))
