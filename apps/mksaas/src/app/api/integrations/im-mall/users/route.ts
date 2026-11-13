import { guardRequest } from '@/integrations/im-mall/guard';
import { listUsers } from '@/integrations/im-mall/users';
import { NextResponse } from 'next/server';

/**
 * 对账用：返回商城全部用户的最小字段集合（docs/design/P1-05-MKSaas用户同步.md 第 4 节）。
 * 同样由 HMAC 签名保护；主站据此发现只存在于商城的账号和字段漂移，只报告不修改。
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const guard = guardRequest(request, '');
  if (!guard.ok) {
    return NextResponse.json({ error: guard.reason }, { status: guard.status });
  }
  const users = await listUsers();
  return NextResponse.json({ users });
}
