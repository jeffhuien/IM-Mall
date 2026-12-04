import os
import re
import subprocess
import sys
from collections.abc import AsyncIterator, Callable
from pathlib import Path

from dotenv import load_dotenv

SERVER_DIR = Path(__file__).resolve().parents[1]

# 测试不读开发者本机的 .env（APP_ENV=test 时 get_settings 跳过它）。本机连接与默认值不同时写在
# .env.test（不提交，可选）；override=False：命令行设置的环境变量优先。没配置的项用下面的默认值。
load_dotenv(SERVER_DIR / ".env.test", override=False)
os.environ["APP_ENV"] = "test"
os.environ.setdefault(
    "DATABASE_URL",
    "mysql+aiomysql://im_mall:local-only@127.0.0.1:3306/im_mall_test?charset=utf8mb4",
)
os.environ.setdefault("JWT_SECRET", "test-only-secret-at-least-32-characters-long")
# 15 号库只给测试用，与开发用的 0 号库隔离；每个 db 测试开始前清空（Redis 使用规范第 7 节）。
os.environ.setdefault("REDIS_URL", "redis://127.0.0.1:6379/15")
# MinIO 测试桶与开发桶隔离，由 infra/local 的 minio-init 创建并授权给本地专用账号。
# 测试固定用这个桶，不跟随 .env.test 改桶名，避免误清开发数据。
os.environ["STORAGE_BUCKET"] = "im-mall-files-test"
os.environ.setdefault("STORAGE_ENABLED", "true")
os.environ.setdefault("STORAGE_ENDPOINT", "http://127.0.0.1:9000")
os.environ.setdefault("STORAGE_PUBLIC_URL", "http://localhost:5173")
os.environ.setdefault("STORAGE_ACCESS_KEY", "im-mall-api")
os.environ.setdefault("STORAGE_SECRET_KEY", "local-only-storage-secret")
os.environ.setdefault("STORAGE_REGION", "us-east-1")
# RabbitMQ（docs/design/P3-01）：只有标记 mq 的测试连接；每个测试用随机前缀隔离队列，结束时删除。
os.environ.setdefault("RABBITMQ_URL", "amqp://im_mall:local-only@127.0.0.1:5672/")

import pytest  # noqa: E402
import redis  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import create_engine as create_sync_engine  # noqa: E402
from sqlalchemy import text  # noqa: E402
from sqlalchemy.engine import make_url  # noqa: E402
from sqlalchemy.orm import Session, sessionmaker  # noqa: E402
from sqlalchemy.pool import NullPool  # noqa: E402

from app.core.config import get_settings  # noqa: E402
from app.core.mail import MailError, MailMessage  # noqa: E402
from app.core.redis import Redis, create_redis  # noqa: E402
from app.db.session import create_engine, create_session_factory  # noqa: E402
from app.main import create_app  # noqa: E402
from app.modules.auth.context import AuthContext, create_auth_context  # noqa: E402
from app.modules.auth.passwords import password_hash  # noqa: E402
from app.modules.users.models import User  # noqa: E402

# 先删子表，避免外键阻止删除。
TABLES_IN_DELETE_ORDER = (
    "ai_checkpoint_writes",
    "ai_checkpoints",
    "ai_actions",
    "outbox_events",
    "processed_events",
    "refresh_tokens",
    "auth_sessions",
    "email_verification_codes",
    "friend_requests",
    "friendships",
    "favorites",
    "favorite_tags",
    "notifications",
    "message_mentions",
    "messages",
    "files",
    "conversation_members",
    "conversations",
    "mall_user_links",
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
    """db 标记的测试需要 MySQL 和 Redis：开始前清空业务表和测试用的 Redis 库。

    Redis 不可用时这些测试失败而不是跳过，避免误以为通过。
    """
    if request.node.get_closest_marker("db") is None:
        return
    engine = request.getfixturevalue("sync_engine")
    with engine.begin() as conn:
        # users 与 files 互相引用（头像、上传者）：先断开头像引用，再按顺序删除。
        conn.execute(text("UPDATE users SET avatar_file_id = NULL"))
        for table in TABLES_IN_DELETE_ORDER:
            conn.execute(text(f"DELETE FROM {table}"))
    with redis.Redis.from_url(os.environ["REDIS_URL"]) as sync_redis:
        sync_redis.flushdb()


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
def ai_assistant(sync_db) -> User:
    """内置机器人账号（迁移插入，但每个 db 测试开始时会清空 users 表，所以这里补建）。"""
    from app.modules.ai.bot import AI_ASSISTANT_ID, AI_ASSISTANT_NAME, AI_ASSISTANT_USERNAME

    with sync_db() as db:
        bot = User(
            id=AI_ASSISTANT_ID,
            username=AI_ASSISTANT_USERNAME,
            display_name=AI_ASSISTANT_NAME,
            password_hash="!",
            is_bot=True,
        )
        db.add(bot)
        db.commit()
        db.refresh(bot)
        db.expunge(bot)
        return bot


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
async def redis_client() -> AsyncIterator[Redis]:
    """与应用相同配置的 Redis 客户端（测试库），在测试自己的事件循环中创建，结束时关闭。"""
    client = create_redis(get_settings())
    yield client
    await client.aclose()


@pytest.fixture
def live_server_factory(migrated_database):
    """启动真实服务（随机端口），测试结束时全部停止。可以启动多个，模拟多个 API 进程。"""
    from tests.live_server import LiveServer

    servers: list[LiveServer] = []

    def start(settings=None) -> LiveServer:
        server = LiveServer(settings).start()
        servers.append(server)
        return server

    yield start
    for server in servers:
        server.stop()


@pytest.fixture
def live_server(live_server_factory):
    return live_server_factory()


@pytest.fixture
async def auth_ctx(mailer, redis_client) -> AuthContext:
    ctx = create_auth_context(get_settings(), redis_client)
    ctx.mailer = mailer
    return ctx


@pytest.fixture
async def mq(tmp_path):
    """需要 RabbitMQ 的测试（标记 mq）：随机前缀的设置、启动的 worker；结束时停止并删除队列。"""
    from tests.mq import MqEnv

    env = MqEnv(tmp_path)
    yield env
    await env.cleanup()
