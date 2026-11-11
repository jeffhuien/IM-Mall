"""进程间控制频道 im:realtime:control（docs/design/P1-04 3.7 节）。

AsyncRedisManager 的广播只能把事件发给客户端，不能让其他进程执行服务端操作（如断开某个连接），
这类操作走这个频道。消息为 JSON，P1 只有 revoke_session 一种。

目前只提供发布方需要的部分；各进程的订阅任务与消息处理随 P1-04 实现。
本模块是叶子模块，业务模块（如 auth.revocation）可以直接依赖。
"""

import json
from uuid import UUID

CONTROL_CHANNEL = "im:realtime:control"
REVOKE_SESSION = "revoke_session"


def revoke_session_message(session_id: UUID) -> str:
    """断开该登录会话的全部 Socket.IO 连接，无论连在哪个进程上。"""
    return json.dumps({"type": REVOKE_SESSION, "sessionId": str(session_id)})
