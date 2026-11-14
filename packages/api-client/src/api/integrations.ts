// MKSaas 集成接口（docs/design/P1-06-商城入口与SSO.md）。
import { post } from "../http";
import type { MallSsoTicket } from "../types";

/** 为商城 iframe 的握手页签发一张一次性 SSO 票据；nonce 来自商城握手页。 */
export const createMallSsoTicket = (nonce: string) => post<MallSsoTicket>("/v1/integrations/mksaas/sso-tickets", { nonce });
