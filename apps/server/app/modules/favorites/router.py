from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Path, Query, status

import app.modules.favorites.service as service
from app.api.deps import AUTH_ERRORS, CurrentUserDep, OptionalStorageDep, SessionDep
from app.core.error_codes import ErrorCode
from app.core.pagination import CursorParamsDep
from app.core.responses import ApiResponse, CursorData, ListData, error_responses
from app.modules.favorites.schemas import (
    AffectedCount,
    CreateFavorite,
    CreateFavoriteTag,
    CreateNote,
    FavoriteIdsBody,
    FavoriteOut,
    FavoriteSummary,
    FavoriteTagOut,
    ReqFavorite,
    SetFavoriteTag,
    UpdateNote,
)
from app.modules.favorites.service import create_tag, delete_tag, list_tags

router = APIRouter(tags=["favorite"], prefix="/favorites")
_V = ErrorCode.VALIDATION_FAILED
_NF = ErrorCode.NOT_FOUND
FavoriteIdPath = Annotated[UUID, Path(alias="favoriteId")]


@router.get("", name="获取收藏列表", responses=error_responses(*AUTH_ERRORS, _V))
async def list_favorites(
    filters: Annotated[ReqFavorite, Query()],
    user: CurrentUserDep,
    db: SessionDep,
    storage: OptionalStorageDep,
    page: CursorParamsDep,
) -> ApiResponse[CursorData[FavoriteOut]]:
    """当前用户的收藏列表，按收藏时间（sort=saved）或最近使用时间（sort=used）倒序，游标分页。"""
    rs = await service.list_favorites(db, user.id, filters, page, storage)
    return ApiResponse.ok(rs)


@router.post(
    "",
    name="添加收藏",
    status_code=status.HTTP_201_CREATED,
    responses=error_responses(*AUTH_ERRORS, _V, _NF, ErrorCode.CONFLICT),
)
async def add_favorite(
    body: CreateFavorite, user: CurrentUserDep, db: SessionDep, storage: OptionalStorageDep
) -> ApiResponse[FavoriteOut]:
    """收藏一条消息。消息不存在、已撤回或不是该会话成员都返回 404；已收藏、数量或容量已满、
    这类消息不能收藏时返回 409。"""
    rs = await service.add_favorite(db, user.id, body, storage)
    return ApiResponse.ok(rs)


@router.post(
    "/notes",
    name="新建笔记",
    status_code=status.HTTP_201_CREATED,
    responses=error_responses(*AUTH_ERRORS, _V, _NF, ErrorCode.CONFLICT),
)
async def create_note(
    body: CreateNote, user: CurrentUserDep, db: SessionDep, storage: OptionalStorageDep
) -> ApiResponse[FavoriteOut]:
    """新建笔记；标签不存在时 404，收藏数量已满时 409。"""
    return ApiResponse.ok(await service.create_note(db, user.id, body, storage))


@router.get("/summary", name="收藏汇总", responses=error_responses(*AUTH_ERRORS))
async def get_summary(user: CurrentUserDep, db: SessionDep) -> ApiResponse[FavoriteSummary]:
    """各类型数量、标签及使用数、已用容量与上限。"""
    return ApiResponse.ok(await service.summary(db, user.id))


@router.put("/tag", name="批量设置标签", responses=error_responses(*AUTH_ERRORS, _V, _NF))
async def set_tag(
    body: SetFavoriteTag, user: CurrentUserDep, db: SessionDep
) -> ApiResponse[AffectedCount]:
    """覆盖这些收藏的标签，tagId 为 null 时清除；标签不是自己的返回 404。"""
    return ApiResponse.ok(
        AffectedCount(count=await service.set_tag(db, user.id, body.ids, body.tag_id))
    )


@router.post("/batch-delete", name="批量删除收藏", responses=error_responses(*AUTH_ERRORS, _V))
async def batch_delete(
    body: FavoriteIdsBody, user: CurrentUserDep, db: SessionDep
) -> ApiResponse[AffectedCount]:
    """删除收藏本身，不影响原消息和原文件；不是自己的忽略。"""
    return ApiResponse.ok(
        AffectedCount(count=await service.delete_favorites(db, user.id, body.ids))
    )


@router.get("/{favoriteId}", name="收藏详情", responses=error_responses(*AUTH_ERRORS, _V, _NF))
async def get_favorite(
    favorite_id: FavoriteIdPath, user: CurrentUserDep, db: SessionDep, storage: OptionalStorageDep
) -> ApiResponse[FavoriteOut]:
    """详情；图片、文件的地址重新签发，只签给收藏者本人。原消息已撤回时不返回内容和地址。"""
    return ApiResponse.ok(await service.get_favorite(db, user.id, favorite_id, storage))


@router.patch(
    "/{favoriteId}",
    name="编辑笔记",
    responses=error_responses(*AUTH_ERRORS, _V, _NF, ErrorCode.CONFLICT),
)
async def update_note(
    favorite_id: FavoriteIdPath,
    body: UpdateNote,
    user: CurrentUserDep,
    db: SessionDep,
    storage: OptionalStorageDep,
) -> ApiResponse[FavoriteOut]:
    """编辑笔记的标题与正文；不是笔记时 409。"""
    return ApiResponse.ok(await service.update_note(db, user.id, favorite_id, body, storage))


@router.delete("/{favoriteId}", name="删除收藏", responses=error_responses(*AUTH_ERRORS, _V))
async def delete_favorite(
    favorite_id: FavoriteIdPath, user: CurrentUserDep, db: SessionDep
) -> ApiResponse[None]:
    """删除一条收藏；不存在或不是自己的同样返回成功。"""
    await service.delete_favorites(db, user.id, [favorite_id])
    return ApiResponse.ok()


@router.post("/{favoriteId}/use", name="记录使用", responses=error_responses(*AUTH_ERRORS, _V, _NF))
async def mark_used(
    favorite_id: FavoriteIdPath, user: CurrentUserDep, db: SessionDep
) -> ApiResponse[None]:
    """打开详情、复制、下载、查看原图时调用，用于“最近使用”排序；原消息已撤回时 404。"""
    await service.mark_used(db, user.id, favorite_id)
    return ApiResponse.ok()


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
