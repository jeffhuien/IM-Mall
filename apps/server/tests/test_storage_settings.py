"""文件存储配置的校验（docs/design/P2-01 7.1 节）。"""

import pytest
from pydantic import ValidationError

from app.core.config import Settings


def make_settings(**overrides) -> Settings:
    # 必填项和 STORAGE_* 默认值来自 tests/conftest.py 设置的环境变量；这里只覆盖要测的字段。
    return Settings(_env_file=None, **overrides)  # pyright: ignore[reportCallIssue]


def test_disabled_storage_needs_no_credentials():
    settings = make_settings(
        storage_enabled=False,
        storage_public_url=None,
        storage_access_key=None,
        storage_secret_key=None,
    )
    assert settings.storage_enabled is False


def test_enabled_storage_requires_public_url_and_credentials():
    with pytest.raises(ValidationError) as exc_info:
        make_settings(
            storage_enabled=True,
            storage_public_url=None,
            storage_access_key=None,
            storage_secret_key=None,
        )
    message = str(exc_info.value)
    assert "STORAGE_PUBLIC_URL" in message
    assert "STORAGE_ACCESS_KEY" in message
    assert "STORAGE_SECRET_KEY" in message


def test_storage_urls_are_normalized():
    settings = make_settings(
        storage_endpoint="http://minio:9000/", storage_public_url="https://203.0.113.10:8088/"
    )
    assert settings.storage_endpoint == "http://minio:9000"
    assert settings.storage_public_url == "https://203.0.113.10:8088"


@pytest.mark.parametrize("field", ["storage_endpoint", "storage_public_url"])
def test_storage_urls_require_http_scheme(field):
    with pytest.raises(ValidationError):
        make_settings(**{field: "minio:9000"})


@pytest.mark.parametrize("bucket", ["Im-Mall", "a", "-files", "files_bucket"])
def test_bucket_name_follows_s3_rules(bucket):
    with pytest.raises(ValidationError):
        make_settings(storage_bucket=bucket)


def test_tests_use_dedicated_bucket():
    assert make_settings().storage_bucket == "im-mall-files-test"
