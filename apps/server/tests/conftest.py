import os
import re
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path

# 测试不读开发者本机的 .env（APP_ENV=test 时 get_settings 跳过它），这里设置最小可用配置。
os.environ["APP_ENV"] = "test"
os.environ.setdefault(
    "DATABASE_URL",
    "mysql+aiomysql://im_mall:local-only@127.0.0.1:3307/im_mall_test?charset=utf8mb4",
)
os.environ.setdefault("JWT_SECRET", "test-only-secret-at-least-32-characters-long")

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import create_engine as create_sync_engine  # noqa: E402
from sqlalchemy import text  # noqa: E402
from sqlalchemy.engine import make_url  # noqa: E402
from sqlalchemy.orm import Session, sessionmaker  # noqa: E402
from sqlalchemy.pool import NullPool  # noqa: E402

from app.core.config import get_settings  # noqa: E402
from app.core.mail import MailError, MailMessage  # noqa: E402
from app.db.session import create_engine, create_session_factory  # noqa: E402
from app.main import create_app  # noqa: E402
from app.modules.auth.context import AuthContext, create_auth_context  # noqa: E402
from app.modules.auth.passwords import password_hash  # noqa: E402
from app.modules.users.models import User  # noqa: E402

SERVER_DIR = Path(__file__).resolve().parents[1]
# 先删子表，避免外键阻止删除。
TABLES_IN_DELETE_ORDER = (
    "refresh_tokens",
    "auth_sessions",
    "email_verification_codes",
    "friend_requests",
    "friendships",
    "users",
)


class FakeMailer:
    """记录发出的邮件；fail 为 True 时模拟 SMTP 发送失败。"""

    def __init__(self):
        self.sent: list[MailMessage] = []
        self.fail = False

    async def send(self, message: MailMessage) -> None:
        if self.fail:
            raise MailError("smtp unavailable")
        self.sent.append(message)

    def last_code(self) -> str:
        match = re.search(r"验证码：(\d{6})", self.sent[-1].text)
        assert match, self.sent[-1].text
        return match.group(1)


@pytest.fixture(scope="session")
def anyio_backend():
    return "asyncio"


@pytest.fixture
def client():
    with TestClient(create_app()) as test_client:
        yield test_client


@pytest.fixture(scope="session")
def migrated_database():
    # 在子进程中执行，避免 Alembic 的 logging fileConfig 禁用应用已创建的 logger。
    # check=True：数据库不可用时测试直接失败，而不是静默跳过。
    subprocess.run([sys.executable, "-m", "alembic", "upgrade", "head"], cwd=SERVER_DIR, check=True)


@pytest.fixture(scope="session")
def sync_engine(migrated_database):
    """同步引擎，用于测试数据准备和断言，与应用连接同一个库。"""
    url = make_url(os.environ["DATABASE_URL"]).set(drivername="mysql+pymysql")
    engine = create_sync_engine(
        url, poolclass=NullPool, connect_args={"init_command": "SET time_zone = '+00:00'"}
    )
    yield engine
    engine.dispose()


@pytest.fixture(autouse=True)
def _clean_database(request):
    if request.node.get_closest_marker("db") is None:
        return
    engine = request.getfixturevalue("sync_engine")
    with engine.begin() as conn:
        for table in TABLES_IN_DELETE_ORDER:
            conn.execute(text(f"DELETE FROM {table}"))


@pytest.fixture
def sync_db(sync_engine) -> sessionmaker[Session]:
    """每次检查都新开会话：长期持有的会话会读到过时的快照。"""
    return sessionmaker(sync_engine, expire_on_commit=False)


@pytest.fixture
def create_user(sync_db) -> Callable[..., User]:
    def _create(username: str, password: str, status: str = "active") -> User:
        with sync_db() as db:
            user = User(
                username=username,
                display_name=username.title(),
                password_hash=password_hash.hash(password),
                status=status,
            )
            db.add(user)
            db.commit()
            return user

    return _create


@pytest.fixture
def make_user(sync_db) -> Callable[..., User]:
    """快速建用户：不计算密码哈希，不能用密码登录，配合 tests.helpers.bearer 使用。"""

    def _make(username: str, display_name: str | None = None, status: str = "active") -> User:
        with sync_db() as db:
            user = User(
                username=username,
                display_name=display_name or username.title(),
                password_hash="!",
                status=status,
            )
            db.add(user)
            db.commit()
            return user

    return _make


@pytest.fixture
async def session_factory(migrated_database):
    engine = create_engine(get_settings())
    yield create_session_factory(engine)
    await engine.dispose()


@pytest.fixture
def mailer() -> FakeMailer:
    return FakeMailer()


@pytest.fixture
async def auth_ctx(mailer) -> AuthContext:
    ctx = create_auth_context(get_settings())
    ctx.mailer = mailer
    return ctx
