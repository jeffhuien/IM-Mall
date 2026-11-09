from datetime import UTC, datetime

import pytest
from sqlalchemy import func, select

from app.core.config import get_settings
from app.modules.auth import service
from app.modules.auth.demo import DEMO_ACCOUNTS
from app.modules.users.models import User
from app.scripts.seed_demo_users import seed_demo_users
from tests.helpers import known_captcha_answer

pytestmark = [pytest.mark.anyio, pytest.mark.db]


async def test_seed_is_idempotent_and_accounts_can_log_in(session_factory, auth_ctx):
    password = get_settings().demo_password
    async with session_factory() as db:
        assert await seed_demo_users(db, password) == (4, 0)
    async with session_factory() as db:
        assert await seed_demo_users(db, password) == (0, 4)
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
