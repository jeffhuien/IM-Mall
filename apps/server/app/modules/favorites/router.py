from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Path, Query, status

import app.modules.favorites.service as service
from app.api.deps import AUTH_ERRORS, CurrentUserDep, SessionDep
from app.core.error_codes import ErrorCode
from app.core.pagination import CursorParamsDep
from app.core.responses import ApiResponse, CursorData, ListData, error_responses
from app.modules.favorites.schemas import (
    CreateFavorite,
    CreateFavoriteTag,
    FavoriteOut,
    FavoriteTagOut,
    ReqFavorite,
)
from app.modules.favorites.service import create_tag, delete_tag, list_tags

router = APIRouter(tags=["favorite"], prefix="/favorites")
_V = ErrorCode.VALIDATION_FAILED


@router.get("", name="获取收藏列表", responses=error_responses(*AUTH_ERRORS, _V))
async def list_favorites(
    filters: Annotated[ReqFavorite, Query()],
    user: CurrentUserDep,
    db: SessionDep,
    page: CursorParamsDep,
) -> ApiResponse[CursorData[FavoriteOut]]:
    """当前用户的收藏列表，按收藏时间倒序，游标分页。"""
    rs = await service.list_favorites(db, user.id, filters, page)
    return ApiResponse.ok(rs)


@router.post(
    "",
    name="添加收藏",
    status_code=status.HTTP_201_CREATED,
    responses=error_responses(*AUTH_ERRORS, _V, ErrorCode.NOT_FOUND, ErrorCode.CONFLICT),
)
async def add_favorite(
    body: CreateFavorite, user: CurrentUserDep, db: SessionDep
) -> ApiResponse[FavoriteOut]:
    """收藏一条消息。消息不存在或不是该会话成员都返回 404，已收藏过返回 409。"""
    rs = await service.add_favorite(db, user.id, body)
    return ApiResponse.ok(rs)


################

tag_router = APIRouter(tags=["favorite_tag"], prefix="/favorite-tags")


@tag_router.post(
    "",
    name="添加收藏标签",
    status_code=status.HTTP_201_CREATED,
    responses=error_responses(*AUTH_ERRORS, _V, ErrorCode.CONFLICT),
)
async def add_tag(
    body: CreateFavoriteTag, user: CurrentUserDep, db: SessionDep
) -> ApiResponse[FavoriteTagOut]:
    """添加新的收藏标签。同名（不区分大小写）或数量已达上限时返回 409。"""
    tag = await create_tag(db, user.id, body.name)
    return ApiResponse.ok(FavoriteTagOut.model_validate(tag))


@tag_router.delete("/{tagId}", name="删除收藏标签", responses=error_responses(*AUTH_ERRORS, _V))
async def del_tag(
    tag_id: Annotated[UUID, Path(alias="tagId")], user: CurrentUserDep, db: SessionDep
) -> ApiResponse[None]:
    """删除收藏标签，用到它的收藏变为无标签。不存在或不是自己的同样返回成功。"""
    await delete_tag(db, user.id, tag_id)
    return ApiResponse.ok()


@tag_router.get("", name="获取收藏标签列表", responses=error_responses(*AUTH_ERRORS))
async def get_favorites_tags(
    user: CurrentUserDep, db: SessionDep
) -> ApiResponse[ListData[FavoriteTagOut]]:
    """获取当前用户的收藏标签列表，按创建顺序。"""
    return ApiResponse.ok(ListData(rows=await list_tags(db, user.id)))
