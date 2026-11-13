import { verifyRequestSignature } from './signature';

export type GuardResult =
  | { ok: true }
  | { ok: false; status: number; reason: string };

const MIN_SECRET_LENGTH = 32;

/**
 * 同步接口的准入检查：先确认商城配置了密钥，再按方法、时间戳、请求 ID 与原始请求体验签。
 * 密钥缺失时返回 503（fail closed），未配置时不会退化成“无需认证”。
 */
export function guardRequest(request: Request, body: string): GuardResult {
  const secret = process.env.IM_MALL_SYNC_SECRET;
  if (!secret || secret.length < MIN_SECRET_LENGTH) {
    return { ok: false, status: 503, reason: 'sync_not_configured' };
  }
  const verdict = verifyRequestSignature({
    secret,
    method: request.method,
    timestamp: request.headers.get('x-im-timestamp'),
    requestId: request.headers.get('x-im-request-id'),
    signature: request.headers.get('x-im-signature'),
    body,
  });
  if (!verdict.ok) {
    return { ok: false, status: 401, reason: verdict.reason };
  }
  return { ok: true };
}
