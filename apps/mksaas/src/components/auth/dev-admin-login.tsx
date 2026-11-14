'use client';

import { Loader2Icon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

/**
 * 开发专用后台登录页（脚本 dev_mall_admin_link.py 生成的链接）。
 *
 * 主站签发的票据放在 URL fragment 里（fragment 不会发送到服务器），这里取出后同源调用
 * /api/auth/im-mall/sso 兑换 Better Auth 会话，确认是管理员后跳转到商城后台。
 * 只在 next dev 下由 page.tsx 渲染，生产构建直接 404。
 */
const DEFAULT_TARGET = '/admin/users';

const FAILURE_MESSAGES: Record<string, string> = {
  missing_ticket: '链接不完整：缺少票据参数，请重新运行脚本生成链接。',
  not_admin: '该账号不是商城管理员（role != admin），无法进入后台。',
};

type Status = { kind: 'working' } | { kind: 'failed'; reason: string };

function readHandshake(): { ticket: string; nonce: string; to: string } | null {
  const params = new URLSearchParams(window.location.hash.slice(1));
  const ticket = params.get('ticket');
  const nonce = params.get('nonce');
  if (!ticket || !nonce) return null;
  const to = params.get('to');
  return {
    ticket,
    nonce,
    // 只接受站内路径，避免链接把登录后的跳转变成开放重定向。
    to: to?.startsWith('/') && !to.startsWith('//') ? to : DEFAULT_TARGET,
  };
}

export function DevAdminLogin() {
  const [status, setStatus] = useState<Status>({ kind: 'working' });
  // 开发模式下 StrictMode 会让 effect 执行两次；票据只能兑换一次，因此只跑第一轮。
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;

    const handshake = readHandshake();
    // 票据只用于这一次兑换：读出来后立刻清掉地址栏和历史记录里的 fragment。
    window.history.replaceState(null, '', window.location.pathname);
    if (!handshake) {
      setStatus({ kind: 'failed', reason: 'missing_ticket' });
      return;
    }

    const run = async () => {
      try {
        const response = await fetch('/api/auth/im-mall/sso', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            ticket: handshake.ticket,
            nonce: handshake.nonce,
          }),
        });
        const body = (await response.json().catch(() => null)) as {
          ok?: boolean;
          error?: string;
        } | null;
        if (!response.ok || !body?.ok) {
          setStatus({
            kind: 'failed',
            reason: body?.error ?? 'exchange_failed',
          });
          return;
        }
        // 后台页面只对 admin 角色可见，先确认角色，避免直接落到 404。
        const session = (await fetch('/api/auth/get-session')
          .then((res) => res.json())
          .catch(() => null)) as { user?: { role?: string | null } } | null;
        if (session?.user?.role !== 'admin') {
          setStatus({ kind: 'failed', reason: 'not_admin' });
          return;
        }
        window.location.replace(handshake.to);
      } catch {
        setStatus({ kind: 'failed', reason: 'network_error' });
      }
    };

    void run();
  }, []);

  return (
    <div className="flex flex-col items-center gap-4 text-center">
      {status.kind === 'working' ? (
        <>
          <Loader2Icon className="text-muted-foreground size-8 animate-spin" />
          <div className="flex flex-col gap-1">
            <p className="text-lg font-semibold">正在登录商城后台…</p>
            <p className="text-muted-foreground text-sm">
              正在用开发链接兑换商城会话，请稍候。
            </p>
          </div>
        </>
      ) : (
        <div className="flex flex-col gap-1">
          <p className="text-lg font-semibold">无法进入商城后台</p>
          <p className="text-muted-foreground text-sm">
            {FAILURE_MESSAGES[status.reason] ??
              `会话兑换失败（${status.reason}），请重新运行脚本生成链接。`}
          </p>
        </div>
      )}
    </div>
  );
}
