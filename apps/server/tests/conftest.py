import os

# Tests must not depend on a developer's .env; set the minimum valid config first.
os.environ.setdefault("APP_ENV", "test")
os.environ.setdefault(
    "DATABASE_URL", "mysql+aiomysql://im_mall:test-only@127.0.0.1:3306/im_mall_test"
)
os.environ.setdefault("SESSION_SECRET", "test-only-secret-at-least-32-characters-long")

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.main import create_app  # noqa: E402


@pytest.fixture
def client():
    with TestClient(create_app()) as test_client:
        yield test_client
