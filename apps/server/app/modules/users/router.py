from typing import Annotated

from fastapi import APIRouter, Query
from pydantic import StringConstraints

from app.api.deps import AUTH_ERRORS, CurrentUserDep, SessionDep, SettingsDep
from app.core.error_codes import ErrorCode
from app.core.responses import ApiResponse, PageData, error_responses
from app.modules.users import service
from app.modules.users.schemas import CurrentUser, UpdateProfileRequest, UserSearchResult

router = APIRouter(prefix="/users", tags=["users"])

Keyword = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=32)]


@router.get("", responses=error_responses(*AUTH_ERRORS, ErrorCode.VALIDATION_FAILED))
async def search_users(
    user: CurrentUserDep,
    db: SessionDep,
    keyword: Annotated[Keyword, Query(description="昵称包含它，或用户名与它完全相同")],
    page: Annotated[int, Query(ge=1, le=10_000)] = 1,
    page_size: Annotated[int, Query(alias="pageSize", ge=1, le=100)] = 20,
) -> ApiResponse[PageData[UserSearchResult]]:
    """查找用户，附带当前用户与每个结果的关系。不返回邮箱、状态与注册时间。"""
    return ApiResponse.ok(await service.search_users(db, user.id, keyword, page, page_size))


@router.get("/me", responses=error_responses(*AUTH_ERRORS))
async def me(user: CurrentUserDep) -> ApiResponse[CurrentUser]:
    return ApiResponse.ok(CurrentUser.model_validate(user))


@router.patch("/me", responses=error_responses(*AUTH_ERRORS, ErrorCode.VALIDATION_FAILED))
async def update_me(
    body: UpdateProfileRequest, user: CurrentUserDep, db: SessionDep, settings: SettingsDep
) -> ApiResponse[CurrentUser]:
    """修改昵称，返回更新后的当前用户。"""
    updated = await service.update_display_name(db, user, body.display_name, settings)
    return ApiResponse.ok(CurrentUser.model_validate(updated))
