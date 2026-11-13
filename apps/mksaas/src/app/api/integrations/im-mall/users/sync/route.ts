import { guardRequest } from '@/integrations/im-mall/guard';
import { syncRequestSchema } from '@/integrations/im-mall/types';
import { syncUsers } from '@/integrations/im-mall/users';
import { NextResponse } from 'next/server';

/**
 * 主站推送用户（docs/design/P1-05-MKSaas用户同步.md 第 4 节）。
 *
 * POST /api/integrations/im-mall/users/sync
 * 请求体 { users: [...] }，由主站的 HMAC 签名保护；幂等：重复推送同一份数据不会产生重复用户。
 * 响应 { results: [...] } 逐条返回商城侧的处理结果，主站据此更新 mall_user_links。
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_BODY_BYTES = 1024 * 1024;

export async function POST(request: Request) {
  const body = await request.text();
  if (body.length > MAX_BODY_BYTES) {
    return NextResponse.json({ error: 'payload_too_large' }, { status: 413 });
  }
  const guard = guardRequest(request, body);
  if (!guard.ok) {
    return NextResponse.json({ error: guard.reason }, { status: guard.status });
  }
  let payload: ReturnType<typeof syncRequestSchema.parse>;
  try {
    payload = syncRequestSchema.parse(JSON.parse(body));
  } catch {
    return NextResponse.json({ error: 'invalid_payload' }, { status: 400 });
  }
  const results = await syncUsers(payload.users);
  return NextResponse.json({ results });
}
