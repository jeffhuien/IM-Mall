"""存储迁移脚本（app/scripts/migrate_storage.py）：用内存里的假存储验证复制规则。"""

import io
from dataclasses import dataclass

import pytest

from app.scripts import migrate_storage
from app.scripts.migrate_storage import migrate


@dataclass
class _Obj:
    object_name: str
    size: int


@dataclass
class _Stat:
    content_type: str | None


class _Body(io.BytesIO):
    def release_conn(self) -> None:
        pass


class FakeStore:
    def __init__(self, objects: dict[str, tuple[bytes, str | None]] | None = None):
        self.objects = dict(objects or {})
        self.puts: list[str] = []

    def list_objects(self, bucket_name: str, *, recursive: bool):
        assert recursive
        return [_Obj(name, len(data)) for name, (data, _) in self.objects.items()]

    def stat_object(self, bucket_name: str, object_name: str):
        return _Stat(self.objects[object_name][1])

    def get_object(self, bucket_name: str, object_name: str):
        return _Body(self.objects[object_name][0])

    def put_object(self, bucket_name, object_name, data, length, *, content_type):
        self.objects[object_name] = (data.read(length), content_type)
        self.puts.append(object_name)


def test_copies_missing_and_changed_objects_only():
    source = FakeStore(
        {
            "avatars/a": (b"png", "image/png"),
            "messages/c/b": (b"new-bytes", None),
            "messages/c/b.thumb.webp": (b"webp", "image/webp"),
            "tmp/pending": (b"x", "image/png"),
        }
    )
    target = FakeStore(
        {
            "avatars/a": (b"png", "image/png"),
            "messages/c/b": (b"old", None),
            "messages/gone": (b"z", None),
        }
    )

    report = migrate(source, "src", target, "dst")

    assert report.copied == ["messages/c/b", "messages/c/b.thumb.webp"]
    assert report.skipped == 1
    assert report.extra == ["messages/gone"]
    assert target.objects["messages/c/b"] == (b"new-bytes", "application/octet-stream")
    assert target.objects["messages/c/b.thumb.webp"] == (b"webp", "image/webp")
    assert "tmp/pending" not in target.objects
    # 多出来的对象不删除；再执行一次什么都不复制。
    assert "messages/gone" in target.objects
    assert migrate(source, "src", target, "dst").copied == []


def test_dry_run_writes_nothing():
    source = FakeStore({"avatars/a": (b"png", "image/png")})
    target = FakeStore()

    report = migrate(source, "src", target, "dst", dry_run=True)

    assert report.copied == ["avatars/a"]
    assert target.puts == []


def test_target_settings_are_required(monkeypatch, capsys):
    for name in ("ENDPOINT", "BUCKET", "ACCESS_KEY", "SECRET_KEY"):
        monkeypatch.delenv(f"TARGET_STORAGE_{name}", raising=False)

    assert migrate_storage.main(["--dry-run"]) == 1
    assert "TARGET_STORAGE_ENDPOINT" in capsys.readouterr().err


def test_refuses_same_bucket(monkeypatch, capsys):
    settings = migrate_storage.get_settings()
    monkeypatch.setenv("TARGET_STORAGE_ENDPOINT", settings.storage_endpoint)
    monkeypatch.setenv("TARGET_STORAGE_BUCKET", settings.storage_bucket)
    monkeypatch.setenv("TARGET_STORAGE_ACCESS_KEY", "k")
    monkeypatch.setenv("TARGET_STORAGE_SECRET_KEY", "s")

    assert migrate_storage.main([]) == 1
    assert "同一个存储桶" in capsys.readouterr().err


@pytest.fixture(autouse=True)
def _no_real_storage(monkeypatch):
    """防止误连真实存储：这些测试只走参数校验与内存实现。"""
    monkeypatch.setattr(
        migrate_storage.Endpoint, "client", lambda self: pytest.fail("不应连接真实存储")
    )
