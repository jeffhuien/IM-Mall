"""存活检查不依赖下游服务；就绪检查会检查数据库和 Redis。部署探针只看 HTTP 状态码。"""

import logging

from fastapi import APIRouter
from sqlalchemy import text

from app.api.deps import RedisDep, SessionDep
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
    redis: str


@router.get("/health")
async def health() -> ApiResponse[HealthStatus]:
    return ApiResponse.ok(HealthStatus(status="ok"))


@router.get("/ready", responses=error_responses(ErrorCode.SERVICE_UNAVAILABLE))
async def ready(session: SessionDep, redis: RedisDep) -> ApiResponse[ReadyStatus]:
    checks = {"database": "ok", "redis": "ok"}
    try:
        await session.execute(text("SELECT 1"))
    except Exception as exc:
        logger.warning("readiness_failed dependency=database error=%s", type(exc).__name__)
        checks["database"] = "unavailable"
    try:
        await redis.ping()
    except Exception as exc:
        logger.warning("readiness_failed dependency=redis error=%s", type(exc).__name__)
        checks["redis"] = "unavailable"
    failed = [name for name, state in checks.items() if state != "ok"]
    if failed:
        names = "、".join({"database": "数据库", "redis": "Redis"}[name] for name in failed)
        raise AppError(ErrorCode.SERVICE_UNAVAILABLE, f"依赖服务不可用：{names}", data=checks)
    return ApiResponse.ok(ReadyStatus(status="ready", **checks))
