"""分页的查询参数与查询封装，响应结构见接口规范第 4 节。

页码分页：

    @router.get("")
    async def list_x(
        user: CurrentUserDep, db: SessionDep, page: PageParamsDep
    ) -> ApiResponse[PageData[XOut]]:
        stmt = select(X).where(X.user_id == user.id).order_by(X.id.desc())
        return ApiResponse.ok(await paginate_page(db, stmt, page, out=XOut.model_validate))

游标分页（按 keys 倒序，最后一个 key 必须唯一，通常是 id）：

    @router.get("")
    async def list_x(
        user: CurrentUserDep, db: SessionDep, page: CursorParamsDep
    ) -> ApiResponse[CursorData[XOut]]:
        stmt = select(X).where(X.user_id == user.id)
        return ApiResponse.ok(
            await paginate_cursor(db, stmt, page, keys=[X.used_at, X.id], out=XOut.model_validate)
        )
"""

import base64
import binascii
import json
from collections import namedtuple
from collections.abc import Callable, Sequence
from datetime import datetime
from typing import Annotated, Any
from uuid import UUID

from fastapi import Query
from pydantic import Field
from sqlalchemy import ColumnElement, Select, and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import QueryableAttribute

from app.core.error_codes import ErrorCode
from app.core.errors import AppError
from app.core.responses import CursorData, PageData
from app.core.schemas import ApiModel

MAX_PAGE_SIZE = 100

# 游标分页的排序列：ORM 属性（如 Favorite.id）或 SQL 表达式。
type SortKey = QueryableAttribute[Any] | ColumnElement[Any]


class PageParams(ApiModel):
    """页码分页的查询参数：?page=2&pageSize=20。"""

    page: int = Field(default=1, ge=1, le=10_000, description="页码，从 1 开始")
    page_size: int = Field(default=20, ge=1, le=MAX_PAGE_SIZE, description="每页条数")


class CursorParams(ApiModel):
    """游标分页的查询参数：?cursor=...&limit=20。"""

    cursor: str | None = Field(
        default=None, max_length=512, description="上一页的 nextCursor，首页不传"
    )
    limit: int = Field(default=20, ge=1, le=MAX_PAGE_SIZE, description="每页条数")


# 路由里写 `page: PageParamsDep`，文档中展开为独立的查询参数。
PageParamsDep = Annotated[PageParams, Query()]
CursorParamsDep = Annotated[CursorParams, Query()]


async def paginate_page[T](
    db: AsyncSession,
    stmt: Select[Any],
    params: PageParams,
    *,
    out: Callable[[Any], T] | None = None,
) -> PageData[T]:
    """执行带排序的查询，返回第 params.page 页与总条数。

    stmt 要自己 order_by，且排序要稳定（带上唯一列，如 id），否则翻页时会重复或漏行。
    只选一个实体或一列时每行是该值，否则是 Row；out 把它转换成响应模型。
    """
    total = await db.scalar(select(func.count()).select_from(stmt.order_by(None).subquery())) or 0
    paged = stmt.offset((params.page - 1) * params.page_size).limit(params.page_size)
    items = _unwrap(list((await db.execute(paged)).all()), _width(stmt))
    return PageData(
        rows=_convert(items, out), page=params.page, page_size=params.page_size, total=total
    )


async def paginate_cursor[T](
    db: AsyncSession,
    stmt: Select[Any],
    params: CursorParams,
    *,
    keys: Sequence[SortKey],
    out: Callable[[Any], T] | None = None,
) -> CursorData[T]:
    """按 keys 倒序做游标分页，游标是上一页最后一行的 keys 值。

    - 排序由本函数加上，stmt 不要再 order_by。
    - keys 的组合必须唯一（最后一个用 id），且都不能为 NULL；值支持 UUID、datetime、int、str。
    - 用 (k1 < v1) OR (k1 = v1 AND k2 < v2) …，比 OFFSET 稳定：翻页期间插入新行不会重复或漏行。
    """
    if not keys:
        raise ValueError("paginate_cursor requires at least one key")
    width = _width(stmt)
    query = stmt.order_by(None).order_by(*(key.desc() for key in keys))
    if params.cursor is not None:
        query = query.where(_after(keys, _decode(params.cursor, len(keys))))
    # 把 keys 附在每行末尾，生成下一页游标时不用关心 stmt 选了什么。
    query = query.add_columns(*(key.label(f"_cursor_{i}") for i, key in enumerate(keys)))
    rows = list((await db.execute(query.limit(params.limit + 1))).all())
    has_more = len(rows) > params.limit
    rows = rows[: params.limit]
    next_cursor = _encode(list(rows[-1][width:])) if has_more else None
    items = _strip(rows, width)
    return CursorData(rows=_convert(items, out), next_cursor=next_cursor, has_more=has_more)


def _width(stmt: Select[Any]) -> int:
    """select 了几项：一个实体算一项（selected_columns 会把实体展开成所有列）。"""
    return len(stmt.column_descriptions)


def _unwrap(rows: list[Any], width: int) -> list[Any]:
    return [row[0] for row in rows] if width == 1 else rows


def _strip(rows: list[Any], width: int) -> list[Any]:
    """去掉附加的游标列；多项时换成同名字段的 namedtuple，仍能 row.name、row[0] 访问。"""
    if width == 1 or not rows:
        return _unwrap(rows, width)
    shape = namedtuple("Row", rows[0]._fields[:width], rename=True)
    return [shape(*row[:width]) for row in rows]


def _convert[T](items: list[Any], out: Callable[[Any], T] | None) -> list[T]:
    return items if out is None else [out(item) for item in items]


def _after(keys: Sequence[SortKey], values: list[Any]) -> ColumnElement[bool]:
    """倒序时“排在游标之后”：(k1 < v1) OR (k1 = v1 AND k2 < v2) OR …"""
    branches = []
    for i, key in enumerate(keys):
        equal_prefix = [keys[j] == values[j] for j in range(i)]
        branches.append(and_(*equal_prefix, key < values[i]))
    return or_(*branches)


# 游标是 base64url 编码的 JSON 数组；客户端不解析，原样传回（接口规范 4.3 节）。
# datetime 与 UUID 带类型标记，解码后还原成原类型再绑定到 SQL，
# 自定义列类型（UtcDateTime 等）才能正确转换。


def _encode(values: list[Any]) -> str:
    def tag(value: Any) -> Any:
        if isinstance(value, datetime):
            return {"t": value.isoformat()}
        if isinstance(value, UUID):
            return {"u": str(value)}
        if value is None or isinstance(value, bool) or not isinstance(value, (int, str)):
            raise TypeError(f"unsupported cursor value: {type(value).__name__}")
        return value

    raw = json.dumps([tag(value) for value in values], separators=(",", ":"))
    return base64.urlsafe_b64encode(raw.encode()).decode().rstrip("=")


def _decode(cursor: str, width: int) -> list[Any]:
    try:
        raw = base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4))
        values = json.loads(raw)
        if not isinstance(values, list) or len(values) != width:
            raise ValueError
        return [_untag(value) for value in values]
    except binascii.Error, UnicodeDecodeError, ValueError, TypeError:
        raise AppError(
            ErrorCode.VALIDATION_FAILED,
            data={"fields": [{"field": "cursor", "msg": "游标无效"}]},
        ) from None


def _untag(value: Any) -> Any:
    if isinstance(value, dict) and len(value) == 1:
        if "t" in value:
            parsed = datetime.fromisoformat(value["t"])
            if parsed.tzinfo is None:
                raise ValueError
            return parsed
        if "u" in value:
            return UUID(value["u"])
    if isinstance(value, bool) or not isinstance(value, (int, str)):
        raise ValueError
    return value
