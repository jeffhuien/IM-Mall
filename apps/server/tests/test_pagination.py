"""分页封装：app/core/pagination.py（接口规范第 4 节）。"""

from datetime import UTC, datetime, timedelta

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.core.error_codes import ErrorCode
from app.core.errors import AppError, register_exception_handlers
from app.core.pagination import (
    CursorParams,
    CursorParamsDep,
    PageParams,
    PageParamsDep,
    paginate_cursor,
    paginate_page,
)
from app.db.ids import new_id
from app.modules.users.models import User

T0 = datetime(2026, 12, 1, 8, 0, tzinfo=UTC)


@pytest.fixture
def users(sync_db) -> list[User]:
    """5 个用户，其中 3 个 created_at 相同，用来验证游标在排序值相同时不重复也不漏。"""
    times = [
        T0,
        T0 + timedelta(minutes=1),
        T0 + timedelta(minutes=1),
        T0 + timedelta(minutes=1),
        T0,
    ]
    created = []
    with sync_db() as db:
        for i, at in enumerate(times):
            user = User(
                id=new_id(),
                username=f"page_{i}",
                display_name=f"Page {i}",
                password_hash="!",
                created_at=at,
                updated_at=at,
            )
            db.add(user)
            created.append(user)
        db.commit()
    return created


def _ours():
    return select(User).where(User.username.startswith("page_"))


@pytest.mark.db
@pytest.mark.anyio
async def test_cursor_walks_all_rows_in_order_across_ties(session_factory, users):
    expected = [u.id for u in sorted(users, key=lambda u: (u.created_at, u.id), reverse=True)]
    seen, cursor, pages = [], None, 0
    async with session_factory() as db:
        while True:
            page = await paginate_cursor(
                db, _ours(), CursorParams(cursor=cursor, limit=2), keys=[User.created_at, User.id]
            )
            pages += 1
            seen += [user.id for user in page.rows]
            if not page.has_more:
                assert page.next_cursor is None
                break
            assert page.next_cursor is not None
            cursor = page.next_cursor
    assert seen == expected
    assert pages == 3


@pytest.mark.db
@pytest.mark.anyio
async def test_cursor_exact_multiple_has_no_empty_last_page(session_factory, users):
    async with session_factory() as db:
        page = await paginate_cursor(db, _ours(), CursorParams(limit=5), keys=[User.id])
    assert len(page.rows) == 5
    assert page.has_more is False and page.next_cursor is None


@pytest.mark.db
@pytest.mark.anyio
async def test_cursor_with_columns_and_out(session_factory, users):
    stmt = select(User.id, User.username).where(User.username.startswith("page_"))
    async with session_factory() as db:
        page = await paginate_cursor(
            db, stmt, CursorParams(limit=2), keys=[User.id], out=lambda row: row.username
        )
    newest = sorted(users, key=lambda u: u.id, reverse=True)
    assert page.rows == [u.username for u in newest[:2]]


@pytest.mark.db
@pytest.mark.anyio
@pytest.mark.parametrize("cursor", ["%%%", "bm90LWpzb24", "WzFd", "W3sidCI6IjIwMjYtMTItMDEifSwxXQ"])
async def test_bad_cursor_is_validation_error(session_factory, cursor):
    # 依次是：不是 base64、不是 JSON、个数不对、时间不带时区。
    async with session_factory() as db:
        with pytest.raises(AppError) as caught:
            await paginate_cursor(
                db, _ours(), CursorParams(cursor=cursor), keys=[User.created_at, User.id]
            )
    assert caught.value.code == ErrorCode.VALIDATION_FAILED
    assert caught.value.data == {"fields": [{"field": "cursor", "msg": "游标无效"}]}


@pytest.mark.db
@pytest.mark.anyio
async def test_page_returns_slice_and_total(session_factory, users):
    stmt = _ours().order_by(User.username)
    async with session_factory() as db:
        second = await paginate_page(
            db, stmt, PageParams(page=2, page_size=2), out=lambda user: user.username
        )
        beyond = await paginate_page(db, stmt, PageParams(page=9, page_size=2))
    assert second.rows == ["page_2", "page_3"]
    assert (second.page, second.page_size, second.total) == (2, 2, 5)
    assert beyond.rows == [] and beyond.total == 5


def _params_app() -> TestClient:
    app = FastAPI()
    register_exception_handlers(app)

    @app.get("/page")
    async def page(params: PageParamsDep):
        return params.model_dump(by_alias=True)

    @app.get("/cursor")
    async def cursor(params: CursorParamsDep):
        return params.model_dump(by_alias=True)

    return TestClient(app)


def test_query_params_use_camel_case_and_defaults():
    client = _params_app()
    assert client.get("/page").json() == {"page": 1, "pageSize": 20}
    assert client.get("/page", params={"page": 3, "pageSize": 50}).json() == {
        "page": 3,
        "pageSize": 50,
    }
    assert client.get("/cursor").json() == {"cursor": None, "limit": 20}


def test_query_params_out_of_range():
    client = _params_app()
    response = client.get("/page", params={"pageSize": 101})
    assert response.status_code == 422
    body = response.json()
    assert body["code"] == ErrorCode.VALIDATION_FAILED
    assert [f["field"] for f in body["data"]["fields"]] == ["pageSize"]
    assert client.get("/cursor", params={"limit": 0}).status_code == 422
