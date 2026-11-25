"""生成缩略图（docs/design/P3-02 第 4 节）：纯函数，CPU 密集，调用方放进线程执行。

- 像素数超过上限直接拒绝（防解压炸弹）；JPEG 用 draft() 让解码器按缩小的比例解码，省内存和时间。
- 按 EXIF 方向转正，与浏览器显示原图的方向一致。
- 输出 WebP，不写 EXIF（GPS、设备等）；保留 ICC 色彩配置，否则广色域照片会偏色。
"""

import io
import warnings
from dataclasses import dataclass

from PIL import Image, ImageOps, UnidentifiedImageError

MAX_EDGE = 400
MAX_PIXELS = 40_000_000
WEBP_QUALITY = 75


class ThumbnailError(Exception):
    """图片无法生成缩略图（损坏、格式不支持、像素过多）：记为失败，不重试。"""


@dataclass(frozen=True)
class Thumbnail:
    data: bytes
    width: int
    height: int


def make_thumbnail(data: bytes) -> Thumbnail:
    try:
        with warnings.catch_warnings():
            # Pillow 对超过默认上限的图片只发警告；这里用自己的上限，警告当作错误处理。
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            image = Image.open(io.BytesIO(data))
            width, height = image.size
            if width * height > MAX_PIXELS:
                raise ThumbnailError(f"too many pixels: {width}x{height}")
            if image.format == "JPEG":
                image.draft("RGB", (MAX_EDGE, MAX_EDGE))
            icc_profile = image.info.get("icc_profile")
            image = ImageOps.exif_transpose(image)
            if image.mode not in ("RGB", "RGBA"):
                has_alpha = image.mode in ("LA", "PA") or (
                    image.mode == "P" and "transparency" in image.info
                )
                image = image.convert("RGBA" if has_alpha else "RGB")
            image.thumbnail((MAX_EDGE, MAX_EDGE), Image.Resampling.LANCZOS)
            out = io.BytesIO()
            options = {"quality": WEBP_QUALITY, "method": 4}
            if icc_profile:
                options["icc_profile"] = icc_profile
            image.save(out, "WEBP", **options)
    except ThumbnailError:
        raise
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError) as exc:
        raise ThumbnailError(type(exc).__name__) from exc
    except Image.DecompressionBombWarning as exc:
        raise ThumbnailError("DecompressionBombWarning") from exc
    return Thumbnail(data=out.getvalue(), width=image.width, height=image.height)
