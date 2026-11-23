"""群管理权限（docs/design/P2-03 1.1 节）：一个纯函数，REST 接口与测试共用。"""

from enum import StrEnum

from app.modules.conversations.models import MemberRole

_LEVEL = {MemberRole.MEMBER: 0, MemberRole.ADMIN: 1, MemberRole.OWNER: 2}
_MANAGERS = frozenset({MemberRole.OWNER, MemberRole.ADMIN})


class GroupAction(StrEnum):
    RENAME = "rename"
    INVITE = "invite"
    REMOVE = "remove"
    # 禁言与解除禁言。
    MUTE = "mute"
    # 设置与取消管理员。
    SET_ADMIN = "set_admin"
    TRANSFER = "transfer"


def can(actor: MemberRole, action: GroupAction, target: MemberRole | None = None) -> bool:
    """actor 能否对 target（被操作成员当前的角色）执行 action；RENAME、INVITE 没有 target。

    SET_ADMIN、TRANSFER 的“不能对自己”由调用方判断：target 为 owner 时就是群主自己。
    """
    match action:
        case GroupAction.RENAME:
            return actor in _MANAGERS
        case GroupAction.INVITE:
            return True
        case GroupAction.REMOVE:
            return target is not None and _LEVEL[actor] > _LEVEL[target]
        case GroupAction.MUTE:
            return actor in _MANAGERS and target == MemberRole.MEMBER
        case GroupAction.SET_ADMIN | GroupAction.TRANSFER:
            return actor == MemberRole.OWNER and target is not None and target != MemberRole.OWNER
