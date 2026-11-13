import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * 主站调用同步接口时的请求签名。
 *
 * 签名串为 `方法\n时间戳\n请求 ID\n原始请求体`，HMAC-SHA256 后放在 x-im-signature。
 * 时间戳限制在 5 分钟窗口内，配合 HTTPS 防止重放；请求体整体签名，任何字段被改动都会验签失败。
 */
export const SIGNATURE_TOLERANCE_SECONDS = 300;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const TIMESTAMP_PATTERN = /^\d{1,12}$/;

export function signRequest(input: {
  secret: string;
  method: string;
  timestamp: string;
  requestId: string;
  body: string;
}): string {
  const message = `${input.method.toUpperCase()}\n${input.timestamp}\n${input.requestId}\n`;
  const digest = createHmac('sha256', input.secret)
    .update(message)
    .update(input.body)
    .digest('hex');
  return `sha256=${digest}`;
}

export type SignatureVerdict =
  | { ok: true }
  | {
      ok: false;
      reason:
        | 'missing_signature_headers'
        | 'invalid_timestamp'
        | 'invalid_request_id'
        | 'timestamp_out_of_range'
        | 'invalid_signature';
    };

export function verifyRequestSignature(input: {
  secret: string;
  method: string;
  timestamp: string | null;
  requestId: string | null;
  signature: string | null;
  body: string;
  now?: number;
}): SignatureVerdict {
  const { timestamp, requestId, signature } = input;
  if (!timestamp || !requestId || !signature) {
    return { ok: false, reason: 'missing_signature_headers' };
  }
  if (!TIMESTAMP_PATTERN.test(timestamp)) {
    return { ok: false, reason: 'invalid_timestamp' };
  }
  if (!REQUEST_ID_PATTERN.test(requestId)) {
    return { ok: false, reason: 'invalid_request_id' };
  }
  const now = (input.now ?? Date.now()) / 1000;
  if (Math.abs(now - Number(timestamp)) > SIGNATURE_TOLERANCE_SECONDS) {
    return { ok: false, reason: 'timestamp_out_of_range' };
  }
  const provided = signature.startsWith('sha256=')
    ? signature.slice('sha256='.length)
    : signature;
  if (!/^[0-9a-f]{64}$/i.test(provided)) {
    return { ok: false, reason: 'invalid_signature' };
  }
  const expected = signRequest({
    secret: input.secret,
    method: input.method,
    timestamp,
    requestId,
    body: input.body,
  }).slice('sha256='.length);
  const matches = timingSafeEqual(
    Buffer.from(expected, 'hex'),
    Buffer.from(provided.toLowerCase(), 'hex')
  );
  return matches ? { ok: true } : { ok: false, reason: 'invalid_signature' };
}
