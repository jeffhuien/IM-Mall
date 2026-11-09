from datetime import UTC, datetime

import pytest
from sqlalchemy import func, select

from app.core.config import get_settings
from app.modules.auth import service
from app.modules.auth.demo import DEMO_ACCOUNTS
from app.modules.friends.models import FriendRequest, FriendRequestStatus, Friendship
from app.modules.users.models import User
from app.scripts.seed_demo_users import seed_demo_users
from tests.helpers import known_captcha_answer

pytestmark = [pytest.mark.anyio, pytest.mark.db]


async def test_seed_is_idempotent_and_accounts_can_log_in(session_factory, auth_ctx):
    password = get_settings().demo_password
    async with session_factory() as db:
        assert await seed_demo_users(db, password) == (4, 0, 3)
    async with session_factory() as db:
        assert await seed_demo_users(db, password) == (0, 4, 0)
        assert await db.scalar(select(func.count()).select_from(User)) == 4

    for account in DEMO_ACCOUNTS:
        async with session_factory() as db:
            captcha = await known_captcha_answer(auth_ctx)
            await service.login(
                db, auth_ctx, account.username, password, "127.0.0.1", datetime.now(UTC), captcha
            )


async def test_seed_reactivates_and_renames_existing_user(session_factory, create_user):
    create_user("alice", "old-password", status="disabled")

    async with session_factory() as db:
        await seed_demo_users(db, get_settings().demo_password)
    async with session_factory() as db:
        alice = await db.scalar(select(User).where(User.username == "alice"))

    assert alice.status == "active"
    assert alice.display_name == "Alice"


def _friend_pairs(sync_db) -> set[tuple[str, str]]:
    with sync_db() as db:
        names = dict(db.execute(select(User.id, User.username)).all())
        rows = db.execute(select(Friendship.user_id, Friendship.friend_id)).all()
    return {(names[row.user_id], names[row.friend_id]) for row in rows}


def _mutual(*pairs: tuple[str, str]) -> set[tuple[str, str]]:
    return {pair for a, b in pairs for pair in ((a, b), (b, a))}


async def test_seed_creates_demo_friendships_and_keeps_new_ones(
    session_factory, sync_db, create_user
):
    password = get_settings().demo_password
    async with session_factory() as db:
        await seed_demo_users(db, password)
    demo = _mutual(("alice", "bob"), ("alice", "carol"), ("bob", "carol"))
    assert _friend_pairs(sync_db) == demo

    # 演示中：Alice 删除了 Bob、加了 Dave；Bob 又向 Alice 发了申请。
    with sync_db() as db:
        ids = dict(db.execute(select(User.username, User.id)).all())
        db.query(Friendship).filter(
            Friendship.user_id.in_((ids["alice"], ids["bob"])),
            Friendship.friend_id.in_((ids["alice"], ids["bob"])),
        ).delete()
        db.add_all(
            [
                Friendship(
                    user_id=ids["alice"], friend_id=ids["dave"], created_at=datetime.now(UTC)
                ),
                Friendship(
                    user_id=ids["dave"], friend_id=ids["alice"], created_at=datetime.now(UTC)
                ),
                FriendRequest(
                    requester_id=ids["bob"],
                    addressee_id=ids["alice"],
                    status=FriendRequestStatus.PENDING,
                    created_at=datetime.now(UTC),
                ),
            ]
        )
        db.commit()

    async with session_factory() as db:
        assert (await seed_demo_users(db, password)).friend_pairs_added == 1

    assert _friend_pairs(sync_db) == demo | _mutual(("alice", "dave"))
    # 成为好友后不再保留待处理申请。
    with sync_db() as db:
        assert db.scalars(select(FriendRequest.status)).all() == ["accepted"]
