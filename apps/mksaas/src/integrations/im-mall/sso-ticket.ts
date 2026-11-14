import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

/**
 * 主站签发的 iframe SSO 票据验签（docs/design/P1-06-商城入口与SSO.md）。
 *
 * 票据格式：`v1.<base64url(payload)>.<base64url(HMAC-SHA256(secret, "v1."+payload))>`，
 * payload 是按键名排序的 UTF-8 JSON。验签只对收到的字节做 HMAC，不需要重新序列化，
 * 因此与 Python 端的实现天然一致。单次使用由兑换接口按 jti 的唯一约束保证。
 */
const VERSION = 'v1';
const MIN_SECRET_LENGTH = 32;
const MAX_TICKET_LENGTH = 2048;
const CLOCK_SKEW_SECONDS = 30;
const MAX_TTL_SECONDS = 300;

const BASE64URL = /^[A-Za-z0-9_-]+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const payloadSchema = z.object({
  aud: z.literal('im-mall-sso'),
  email: z.string().max(254).optional(),
  exp: z.number().int(),
  iat: z.number().int(),
  iss: z.literal('im-mall'),
  jti: z.string().regex(/^[0-9a-f]{32}$/),
  nonce: z.string().min(16).max(64),
  sub: z.string().regex(UUID),
});

export type SsoTicketPayload = z.infer<typeof payloadSchema>;

export type SsoTicketReason =
  | 'invalid_ticket'
  | 'invalid_signature'
  | 'ticket_expired'
  | 'invalid_nonce';

export type SsoTicketVerdict =
  | { ok: true; payload: SsoTicketPayload }
  | { ok: false; reason: SsoTicketReason };

export function verifySsoTicket(input: {
  ticket: string;
  nonce: string;
  secret: string;
  now?: number;
}): SsoTicketVerdict {
  const { ticket, nonce, secret } = input;
  if (secret.length < MIN_SECRET_LENGTH || ticket.length > MAX_TICKET_LENGTH) {
    return { ok: false, reason: 'invalid_ticket' };
  }

  const parts = ticket.split('.');
  if (parts.length !== 3) return { ok: false, reason: 'invalid_ticket' };
  const [version, body, signature] = parts;
  if (
    version !== VERSION ||
    !body ||
    !signature ||
    !BASE64URL.test(body) ||
    !BASE64URL.test(signature)
  ) {
    return { ok: false, reason: 'invalid_ticket' };
  }

  // 常量时间比较，避免按字节泄露签名。
  const expected = createHmac('sha256', secret)
    .update(`${VERSION}.${body}`)
    .digest('base64url');
  const providedBuffer = Buffer.from(signature, 'base64url');
  const expectedBuffer = Buffer.from(expected, 'base64url');
  if (
    providedBuffer.length !== expectedBuffer.length ||
    !timingSafeEqual(providedBuffer, expectedBuffer)
  ) {
    return { ok: false, reason: 'invalid_signature' };
  }

  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'invalid_ticket' };
  }
  const parsed = payloadSchema.safeParse(decoded);
  if (!parsed.success) return { ok: false, reason: 'invalid_ticket' };
  const payload = parsed.data;

  const now = input.now ?? Math.floor(Date.now() / 1000);
  if (payload.exp <= now) return { ok: false, reason: 'ticket_expired' };
  if (payload.iat > now + CLOCK_SKEW_SECONDS)
    return { ok: false, reason: 'invalid_ticket' };
  if (payload.exp - payload.iat > MAX_TTL_SECONDS) {
    return { ok: false, reason: 'invalid_ticket' };
  }
  if (payload.nonce !== nonce) return { ok: false, reason: 'invalid_nonce' };

  return { ok: true, payload };
}
