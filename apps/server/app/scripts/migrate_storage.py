"""在两个 S3 兼容存储之间复制对象（MinIO ⇄ Cloudflare R2，docs/design/P2-01 7.7 节）。

源是当前配置的 STORAGE_*，目标由 TARGET_STORAGE_* 环境变量给出：

    TARGET_STORAGE_ENDPOINT=https://<账户 ID>.r2.cloudflarestorage.com
    TARGET_STORAGE_BUCKET=im-mall-files
    TARGET_STORAGE_ACCESS_KEY=...
    TARGET_STORAGE_SECRET_KEY=...
    TARGET_STORAGE_REGION=auto          # MinIO 为 us-east-1（默认）

    uv run python -m app.scripts.migrate_storage --dry-run   # 只对比，不写入
    uv run python -m app.scripts.migrate_storage             # 复制缺少或大小不同的对象

可以重复执行：目标已有同名、同大小的对象就跳过。tmp/ 下是还没被引用的上传，不复制。
目标里多出来的对象只报告，不删除。密钥不打印。
"""

import argparse
import os
import sys
from collections.abc import Iterable
from dataclasses import dataclass, field
from typing import Protocol
from urllib.parse import urlsplit

from minio import Minio
from minio.error import S3Error

from app.core.config import get_settings

SKIP_PREFIXES = ("tmp/",)
_MISSING = frozenset({"NoSuchKey", "NoSuchObject"})


class MigrateError(Exception):
    """可预期的失败，命令行直接打印后以非零状态退出。"""


@dataclass(frozen=True)
class Endpoint:
    url: str
    bucket: str
    access_key: str
    secret_key: str
    region: str

    def client(self) -> Minio:
        parts = urlsplit(self.url)
        return Minio(
            endpoint=parts.netloc,
            access_key=self.access_key,
            secret_key=self.secret_key,
            secure=parts.scheme == "https",
            region=self.region,
        )

    def describe(self) -> str:
        return f"{urlsplit(self.url).netloc}/{self.bucket}"


class ObjectStore(Protocol):
    """用到的 minio 客户端方法；测试里可以换成内存实现。"""

    def list_objects(self, bucket_name: str, *, recursive: bool) -> Iterable: ...
    def stat_object(self, bucket_name: str, object_name: str): ...
    def get_object(self, bucket_name: str, object_name: str): ...
    def put_object(
        self, bucket_name: str, object_name: str, data, length: int, *, content_type: str
    ): ...


@dataclass
class Report:
    copied: list[str] = field(default_factory=list)
    skipped: int = 0
    # 目标里有、源里没有的对象（不含 tmp/）：只报告，不删除。
    extra: list[str] = field(default_factory=list)


def _sizes(store: ObjectStore, bucket: str) -> dict[str, int]:
    return {
        o.object_name: o.size or 0
        for o in store.list_objects(bucket, recursive=True)
        if not o.object_name.startswith(SKIP_PREFIXES)
    }


def migrate(
    source: ObjectStore,
    source_bucket: str,
    target: ObjectStore,
    target_bucket: str,
    *,
    dry_run: bool = False,
) -> Report:
    """把源里目标缺少或大小不同的对象复制过去，保留 Content-Type。"""
    wanted = _sizes(source, source_bucket)
    present = _sizes(target, target_bucket)
    report = Report(extra=sorted(set(present) - set(wanted)))
    for name, size in sorted(wanted.items()):
        if present.get(name) == size:
            report.skipped += 1
            continue
        report.copied.append(name)
        if dry_run:
            continue
        content_type = source.stat_object(source_bucket, name).content_type
        response = source.get_object(source_bucket, name)
        try:
            # 对象不超过 20 MB（P2-01 5.1 节），直接流式转给目标，不落盘。
            target.put_object(
                target_bucket,
                name,
                response,
                size,
                content_type=content_type or "application/octet-stream",
            )
        finally:
            response.close()
            response.release_conn()
    return report


def _source() -> Endpoint:
    settings = get_settings()
    if not settings.storage_enabled or settings.storage_secret_key is None:
        raise MigrateError("源存储未开启：需要 STORAGE_ENABLED=true 与完整的 STORAGE_* 配置")
    return Endpoint(
        url=settings.storage_endpoint,
        bucket=settings.storage_bucket,
        access_key=settings.storage_access_key or "",
        secret_key=settings.storage_secret_key.get_secret_value(),
        region=settings.storage_region,
    )


def _target() -> Endpoint:
    names = ("ENDPOINT", "BUCKET", "ACCESS_KEY", "SECRET_KEY")
    values = {name: os.environ.get(f"TARGET_STORAGE_{name}", "").strip() for name in names}
    missing = [f"TARGET_STORAGE_{name}" for name, value in values.items() if not value]
    if missing:
        raise MigrateError(f"缺少目标存储配置：{', '.join(missing)}")
    if not values["ENDPOINT"].startswith(("http://", "https://")):
        raise MigrateError("TARGET_STORAGE_ENDPOINT 必须以 http:// 或 https:// 开头")
    return Endpoint(
        url=values["ENDPOINT"].rstrip("/"),
        bucket=values["BUCKET"],
        access_key=values["ACCESS_KEY"],
        secret_key=values["SECRET_KEY"],
        region=os.environ.get("TARGET_STORAGE_REGION", "").strip() or "us-east-1",
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="python -m app.scripts.migrate_storage",
        description="把当前存储（STORAGE_*）的对象复制到目标存储（TARGET_STORAGE_*）",
    )
    parser.add_argument("--dry-run", action="store_true", help="只对比并报告，不写入目标")
    args = parser.parse_args(argv)
    try:
        source, target = _source(), _target()
        if (source.url, source.bucket) == (target.url, target.bucket):
            raise MigrateError("源与目标是同一个存储桶")
        print(f"源：{source.describe()}  →  目标：{target.describe()}")
        report = migrate(
            source.client(), source.bucket, target.client(), target.bucket, dry_run=args.dry_run
        )
    except MigrateError as exc:
        print(exc, file=sys.stderr)
        return 1
    except S3Error as exc:
        if exc.code in _MISSING:
            print(f"对象在复制过程中消失：{exc.object_name}，重新执行即可", file=sys.stderr)
        else:
            print(f"存储返回错误：{exc.code}（{exc.bucket_name}）", file=sys.stderr)
        return 1
    verb = "需要复制" if args.dry_run else "已复制"
    print(f"{verb} {len(report.copied)} 个，已存在相同对象 {report.skipped} 个")
    for name in report.copied:
        print(f"  {name}")
    if report.extra:
        print(f"目标里多出 {len(report.extra)} 个源里没有的对象（未删除）：")
        for name in report.extra:
            print(f"  {name}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
