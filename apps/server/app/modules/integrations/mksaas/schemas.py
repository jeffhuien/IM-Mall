"""与商城同步接口的请求、响应模型（契约见 docs/design/P1-05-MKSaas用户同步.md 第 4 节）。

字段名为 camelCase（ApiModel），与商城的 TypeScript 类型一一对应；时间序列化为带 Z 的 UTC。
"""

from typing import Literal

from pydantic import Field

from app.core.schemas import ApiModel, UtcDatetime


class MallUserPayload(ApiModel):
    """同步一条用户记录；externalId 是主站用户 ID，也是商城侧的默认主键。

    只带商城登录与展示所需的最小档案；密码、地址、订单、积分等商城业务数据不同步。
    """

    external_id: str
    # 演示账号没有真实邮箱，这里是按 MALL_DEMO_EMAIL_DOMAIN 合成的地址。
    email: str
    email_verified: bool
    display_name: str
    status: Literal["active", "disabled"]
    created_at: UtcDatetime
    updated_at: UtcDatetime


class MallSyncRequest(ApiModel):
    users: list[MallUserPayload]


class MallSyncItemResult(ApiModel):
    """商城对单条用户的处理结果。

    action：created 新建；updated 更新；linked 按邮箱关联到已有账号（商城 ID 与主站 ID 不同）；
    unchanged 无需修改；conflict 无法处理（如邮箱已被另一个账号占用），error 说明原因。
    """

    external_id: str
    user_id: str | None = None
    action: str
    error: str | None = None


class MallSyncResponse(ApiModel):
    results: list[MallSyncItemResult]


class MallRemoteUser(ApiModel):
    """商城返回的用户摘要，用于对账；不含密码、角色和业务数据。"""

    id: str
    email: str
    name: str
    banned: bool = False


class MallUserListResponse(ApiModel):
    users: list[MallRemoteUser]


class MallSsoTicketRequest(ApiModel):
    """请求一张 iframe 单点登录票据。

    nonce 由商城的握手页生成并随 postMessage 传来，商城兑换时要求一致，
    把票据绑定到发起握手的那个 iframe。
    """

    nonce: str = Field(min_length=16, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")


class MallSsoTicket(ApiModel):
    """一次性票据；expiresIn 为秒，只够完成一次握手，商城兑换成功后按 jti 作废。"""

    ticket: str
    expires_in: int
