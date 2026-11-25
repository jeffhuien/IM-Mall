"""S3 兼容对象存储：本地用 MinIO，线上可换成 Cloudflare R2（docs/design/P2-01 第 1、7 节）。

两个客户端：
- 签名客户端按浏览器访问的地址（STORAGE_PUBLIC_URL）签名，只做本地计算，不发请求；
  显式设置了区域，minio 不会为签名去查询存储桶所在区域。
- 内网客户端（STORAGE_ENDPOINT）负责 stat、读取文件头、复制、删除；minio 是同步 SDK，
  这些调用放进 asyncio.to_thread，不阻塞事件循环。

预签名 URL、policy 与签名字段相当于临时凭证，不写入日志。
"""

import asyncio
import hashlib
import hmac
import io
import logging
from dataclasses import dataclass
from datetime import datetime, timedelta
from urllib.parse import quote, urlsplit

from minio import Minio
from minio.commonconfig import CopySource
from minio.error import S3Error
from urllib3.exceptions import HTTPError

from app.core.config import Settings
from app.core.error_codes import ErrorCode
from app.core.errors import AppError

logger = logging.getLogger("im_mall.storage")

# 下载地址按整点签名、有效期 2 小时（P2-01 4.3 节）：拿到时至少还能用 1 小时，
# 同一小时内签出的 URL 相同，浏览器缓存可以命中。
DOWNLOAD_URL_TTL = timedelta(hours=2)
# 对象不存在时 MinIO 返回的错误码。
_MISSING = frozenset({"NoSuchKey", "NoSuchObject"})


@dataclass(frozen=True)
class PresignedPut:
    """浏览器直传用的地址：PUT 到 url，带上 headers，请求体就是文件内容。

    不用 POST 表单：Cloudflare R2 不支持 POST Object。
    """

    url: str
    headers: dict[str, str]
    expires_at: datetime


@dataclass(frozen=True)
class ObjectInfo:
    size: int
    content_type: str | None


@dataclass(frozen=True)
class SignedUrl:
    url: str
    expires_at: datetime


def unavailable(operation: str, exc: Exception) -> AppError:
    """MinIO 不可用或返回意外错误：记录原因，对客户端返回 503000。"""
    logger.warning("storage_unavailable operation=%s error=%s", operation, type(exc).__name__)
    return AppError(ErrorCode.SERVICE_UNAVAILABLE, "文件存储暂不可用，请稍后重试")


def _client(url: str, settings: Settings) -> Minio:
    parts = urlsplit(url)
    assert settings.storage_secret_key is not None
    return Minio(
        endpoint=parts.netloc,
        access_key=settings.storage_access_key,
        secret_key=settings.storage_secret_key.get_secret_value(),
        secure=parts.scheme == "https",
        region=settings.storage_region,
    )


class Storage:
    def __init__(self, settings: Settings):
        # Settings.check_storage 已保证开启时这些配置齐全。
        assert settings.storage_public_url is not None
        self.bucket = settings.storage_bucket
        self._signer = _client(settings.storage_public_url, settings)
        self._client = _client(settings.storage_endpoint, settings)
        self._public_url = settings.storage_public_url
        self._region = settings.storage_region
        self._access_key = settings.storage_access_key or ""
        assert settings.storage_secret_key is not None
        self._secret_key = settings.storage_secret_key.get_secret_value()

    def presign_put(
        self, key: str, content_type: str, size: int, now: datetime, expires_at: datetime
    ) -> PresignedPut:
        """签发只能把 size 字节、类型为 content_type 的内容 PUT 到 key 的地址。

        Content-Type 与 Content-Length 都写进签名（SigV4 查询串签名），对象名在路径里：
        任何一项与签名不符，存储端都会拒绝写入（403）。浏览器按文件大小自动设置 Content-Length。
        """
        return PresignedPut(
            url=_presign_v4(
                "PUT",
                f"{self._public_url}/{self.bucket}/{key}",
                {"content-type": content_type, "content-length": str(size)},
                region=self._region,
                access_key=self._access_key,
                secret_key=self._secret_key,
                now=now,
                expires=int((expires_at - now).total_seconds()),
            ),
            headers={"Content-Type": content_type},
            expires_at=expires_at,
        )

    def presign_get(
        self, key: str, now: datetime, *, download_name: str | None = None
    ) -> SignedUrl:
        """签发下载地址。download_name 为 None 时浏览器内联显示（图片），否则以附件方式下载。"""
        signed_at = now.replace(minute=0, second=0, microsecond=0)
        if download_name is None:
            headers: dict[str, str | list[str] | tuple[str]] = {
                "response-content-disposition": "inline",
                "response-cache-control": "private, max-age=3600",
            }
        else:
            # RFC 6266：中文等文件名放在 filename*；filename 给不认识它的旧客户端兜底。
            headers: dict[str, str | list[str] | tuple[str]] = {
                "response-content-disposition": 'attachment; filename="download"; '
                f"filename*=UTF-8''{quote(download_name, safe='')}",
            }
        url = self._signer.presigned_get_object(
            self.bucket,
            key,
            expires=DOWNLOAD_URL_TTL,
            response_headers=headers,
            request_date=signed_at,
        )
        return SignedUrl(url=url, expires_at=signed_at + DOWNLOAD_URL_TTL)

    # ---- 访问 MinIO 的操作：同步 SDK 放到线程里执行，不阻塞事件循环 ----

    async def stat(self, key: str) -> ObjectInfo | None:
        """对象不存在时返回 None。"""
        try:
            result = await asyncio.to_thread(self._client.stat_object, self.bucket, key)
        except S3Error as exc:
            if exc.code in _MISSING:
                return None
            raise unavailable("stat", exc) from exc
        except HTTPError as exc:
            raise unavailable("stat", exc) from exc
        return ObjectInfo(size=result.size or 0, content_type=result.content_type)

    async def read_head(self, key: str, length: int = 16) -> bytes:
        """读取对象开头的 length 个字节，用于核对文件头。"""

        def read() -> bytes:
            response = self._client.get_object(self.bucket, key, offset=0, length=length)
            try:
                return response.read()
            finally:
                response.close()
                response.release_conn()

        try:
            return await asyncio.to_thread(read)
        except (S3Error, HTTPError) as exc:
            raise unavailable("read_head", exc) from exc

    async def read(self, key: str, max_bytes: int) -> bytes | None:
        """读取整个对象；不存在时返回 None，超过 max_bytes 时报 ValueError（防止读入超大对象）。"""

        def read() -> bytes:
            response = self._client.get_object(self.bucket, key)
            try:
                data = response.read(max_bytes + 1)
            finally:
                response.close()
                response.release_conn()
            if len(data) > max_bytes:
                raise ValueError(f"object larger than {max_bytes} bytes")
            return data

        try:
            return await asyncio.to_thread(read)
        except S3Error as exc:
            if exc.code in _MISSING:
                return None
            raise unavailable("read", exc) from exc
        except HTTPError as exc:
            raise unavailable("read", exc) from exc

    async def put(self, key: str, data: bytes, content_type: str) -> None:
        """写入对象，同名覆盖，可以重复执行。"""
        try:
            await asyncio.to_thread(
                self._client.put_object,
                self.bucket,
                key,
                io.BytesIO(data),
                len(data),
                content_type=content_type,
            )
        except (S3Error, HTTPError) as exc:
            raise unavailable("put", exc) from exc

    async def copy(self, source_key: str, target_key: str) -> None:
        """在 MinIO 内部复制，文件内容不经过 API。目标已存在时覆盖，可以重复执行。"""
        try:
            await asyncio.to_thread(
                self._client.copy_object,
                self.bucket,
                target_key,
                CopySource(self.bucket, source_key),
            )
        except (S3Error, HTTPError) as exc:
            raise unavailable("copy", exc) from exc

    async def remove_quietly(self, key: str) -> None:
        """尽力删除：失败只记日志。用于删除已复制走的临时对象，漏删的由生命周期规则兜底。"""
        try:
            await asyncio.to_thread(self._client.remove_object, self.bucket, key)
        except (S3Error, HTTPError) as exc:
            logger.warning("storage_remove_failed key=%s error=%s", key, type(exc).__name__)


def _uri_encode(value: str, *, keep_slash: bool = False) -> str:
    return quote(value, safe="-_.~/" if keep_slash else "-_.~")


def _presign_v4(
    method: str,
    url: str,
    headers: dict[str, str],
    *,
    region: str,
    access_key: str,
    secret_key: str,
    now: datetime,
    expires: int,
) -> str:
    """AWS SigV4 查询串签名，签名头除 host 外还包含 headers（键为小写）。

    minio SDK 的预签名只签 host，不能限定上传的类型和大小，所以这里自己实现。
    算法见 https://docs.aws.amazon.com/AmazonS3/latest/API/sigv4-query-string-auth.html
    """
    parts = urlsplit(url)
    path = _uri_encode(parts.path, keep_slash=True)
    amz_date = now.strftime("%Y%m%dT%H%M%SZ")
    scope = f"{now:%Y%m%d}/{region}/s3/aws4_request"
    signed = {"host": parts.netloc, **{k.lower(): v.strip() for k, v in headers.items()}}
    names = sorted(signed)
    query = {
        "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
        "X-Amz-Credential": f"{access_key}/{scope}",
        "X-Amz-Date": amz_date,
        "X-Amz-Expires": str(expires),
        "X-Amz-SignedHeaders": ";".join(names),
    }
    canonical_query = "&".join(
        f"{_uri_encode(k)}={_uri_encode(v)}" for k, v in sorted(query.items())
    )
    canonical_request = "\n".join(
        [
            method,
            path,
            canonical_query,
            "".join(f"{name}:{signed[name]}\n" for name in names),
            ";".join(names),
            "UNSIGNED-PAYLOAD",
        ]
    )
    string_to_sign = "\n".join(
        [
            "AWS4-HMAC-SHA256",
            amz_date,
            scope,
            hashlib.sha256(canonical_request.encode()).hexdigest(),
        ]
    )
    key = f"AWS4{secret_key}".encode()
    for part in (f"{now:%Y%m%d}", region, "s3", "aws4_request"):
        key = hmac.new(key, part.encode(), hashlib.sha256).digest()
    signature = hmac.new(key, string_to_sign.encode(), hashlib.sha256).hexdigest()
    return f"{parts.scheme}://{parts.netloc}{path}?{canonical_query}&X-Amz-Signature={signature}"


def upload_expiry(now: datetime, ttl: timedelta) -> datetime:
    """上传凭证的过期时间，去掉微秒：policy 里的时间精确到秒，返回给客户端的值与之一致。"""
    return (now + ttl).replace(microsecond=0)
