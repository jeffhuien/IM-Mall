'use client';

import { Button } from '@/components/ui/button';
import { Loader2Icon, RefreshCwIcon } from 'lucide-react';
import { useEffect, useState } from 'react';

/**
 * iframe SSO 握手页（docs/design/P1-06-商城入口与SSO.md），也是商城唯一的登录入口。
 *
 * 1. 生成 nonce，向父窗口（宿主）发 ready；
 * 2. 宿主用带 Bearer 的接口签发一次性票据，经 postMessage 发回；
 * 3. 这里同源调用 Better Auth 的兑换端点，成功后跳转到商城页面。
 *
 * 失败时不在 iframe 内做任何跳转：跳转会破坏宿主的嵌入状态，交给宿主展示游客态或重试。
 * 顶层打开时没有宿主可以完成握手，页面给出主站登录入口，同样不自动跳转。
 */
const HANDSHAKE_TIMEOUT_MS = 5000;
const MESSAGE_TYPES = {
  ready: 'im-mall:ready',
  ticket: 'im-mall:ticket',
  unavailable: 'im-mall:sso-unavailable',
  signedIn: 'im-mall:signed-in',
  failed: 'im-mall:sso-failed',
} as const;

type State = { kind: 'waiting' } | { kind: 'failed' };

function newNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(
    ''
  );
}

function parentOrigin(): string | null {
  if (!document.referrer) return null;
  try {
    return new URL(document.referrer).origin;
  } catch {
    return null;
  }
}

export function ImSsoClient() {
  const [state, setState] = useState<State>({ kind: 'waiting' });

  useEffect(() => {
    // 顶层打开时没有宿主可以完成握手，直接按失败处理：显示提示与刷新按钮，不跳转。
    if (window.parent === window) {
      setState({ kind: 'failed' });
      return;
    }

    const nonce = newNonce();
    const origin = parentOrigin();
    const target = origin ?? '*';

    // 等不到票据时只更新页面状态，不重定向；宿主有自己的游客态兜底。
    const timer = window.setTimeout(() => {
      setState({ kind: 'failed' });
    }, HANDSHAKE_TIMEOUT_MS);
    window.parent.postMessage({ type: MESSAGE_TYPES.ready, nonce }, target);

    const onMessage = async (event: MessageEvent) => {
      if (event.source !== window.parent) return;
      if (origin && event.origin !== origin) return;
      const data = event.data as {
        type?: string;
        ticket?: string;
        nonce?: string;
        reason?: string;
      } | null;
      if (!data || data.type !== MESSAGE_TYPES.ticket) {
        if (data?.type === MESSAGE_TYPES.unavailable) {
          window.clearTimeout(timer);
          setState({ kind: 'failed' });
        }
        return;
      }
      if (!data.ticket || data.nonce !== nonce) return;
      window.clearTimeout(timer);

      try {
        const response = await fetch('/api/auth/im-mall/sso', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ticket: data.ticket, nonce }),
        });
        const body = (await response.json().catch(() => null)) as {
          ok?: boolean;
          redirect?: string;
          error?: string;
        } | null;
        if (response.ok && body?.ok) {
          window.parent.postMessage({ type: MESSAGE_TYPES.signedIn }, target);
          window.location.replace(body.redirect || '/');
          return;
        }
        const failure = body?.error || 'exchange_failed';
        window.parent.postMessage(
          { type: MESSAGE_TYPES.failed, reason: failure },
          target
        );
        setState({ kind: 'failed' });
      } catch {
        window.parent.postMessage(
          { type: MESSAGE_TYPES.failed, reason: 'network_error' },
          target
        );
        setState({ kind: 'failed' });
      }
    };

    window.addEventListener('message', onMessage);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('message', onMessage);
    };
  }, []);

  return (
    <div className="flex flex-col items-center gap-4 text-center">
      {state.kind === 'waiting' ? (
        <>
          <Loader2Icon className="text-muted-foreground size-8 animate-spin" />
          <div className="flex flex-col gap-1">
            <p className="text-lg font-semibold">正在登录商城…</p>
            <p className="text-muted-foreground text-sm">
              正在使用 IM 账号完成单点登录，请稍候。
            </p>
          </div>
        </>
      ) : (
        <>
          <p className="text-lg font-semibold">
            自动登录失败，请尝试刷新页面。
          </p>
          <Button variant="outline" onClick={() => window.location.reload()}>
            <RefreshCwIcon className="size-4" />
            刷新
          </Button>
        </>
      )}
    </div>
  );
}
