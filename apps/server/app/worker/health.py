"""compose healthcheck：`python -m app.worker.health`，心跳文件 30 秒内更新过则返回 0。"""

import sys
import time

from app.core.config import get_settings

MAX_AGE_SECONDS = 30


def main() -> int:
    path = get_settings().worker_heartbeat_file
    try:
        age = time.time() - path.stat().st_mtime
    except OSError:
        return 1
    return 0 if age <= MAX_AGE_SECONDS else 1


if __name__ == "__main__":
    sys.exit(main())
