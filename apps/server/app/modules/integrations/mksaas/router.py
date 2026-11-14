"""宿主侧的 MKSaas 集成接口（docs/design/P1-06-商城入口与SSO.md）。

目前只有 iframe 单点登录票据：已登录用户为商城的握手页取一张一次性票据。
票据只经 postMessage 与请求体传递，不放进 iframe URL；这里不访问商城，商城不可用不影响签发。
"""

import logging

from fastapi import APIRouter, Response

from app.api.deps import AUTH_ERRORS, CurrentUserDep, SettingsDep
from app.core.error_codes import ErrorCode
from app.core.errors import AppError
from app.core.responses import ApiResponse, error_responses
from app.modules.integrations.mksaas import sso
from app.modules.integrations.mksaas.schemas import MallSsoTicket, MallSsoTicketRequest

logger = logging.getLogger("im_mall.integrations.mksaas")

router = APIRouter(prefix="/integrations/mksaas", tags=["integrations"])


@router.post(
    "/sso-tickets",
    status_code=201,
    responses=error_responses(
        *AUTH_ERRORS, ErrorCode.VALIDATION_FAILED, ErrorCode.SERVICE_UNAVAILABLE
    ),
)
async def create_sso_ticket(
    body: MallSsoTicketRequest,
    user: CurrentUserDep,
    settings: SettingsDep,
    response: Response,
) -> ApiResponse[MallSsoTicket]:
    """签发一张一次性 SSO 票据，供商城 iframe 的握手页兑换会话。"""
    try:
        issued = sso.issue_ticket(user, settings, body.nonce)
    except sso.MallSsoNotConfiguredError as exc:
        raise AppError(ErrorCode.SERVICE_UNAVAILABLE, "商城单点登录未开启") from exc
    response.headers["Cache-Control"] = "no-store"
    response.headers["Pragma"] = "no-cache"
    # 只记录签发对象，不记录票据内容。
    logger.info("mall_sso_ticket_issued user_id=%s", user.id)
    return ApiResponse.ok(MallSsoTicket(ticket=issued.ticket, expires_in=issued.expires_in))
