'use client';

import { Loader2Icon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

/**
 * iframe SSO 握手页（docs/design/P1-06-商城入口与SSO.md）。
 *
 * 1. 生成 nonce，向父窗口（宿主）发 ready；
 * 2. 宿主用带 Bearer 的接口签发一次性票据，经 postMessage 发回；
 * 3. 这里同源调用 Better Auth 的兑换端点，成功后跳转到商城页面。
 *
 * 票据只存在于消息与请求体，不进 URL、localStorage 或日志。宿主没有回应（未配置、非 iframe）时，
 * 以游客身份进入商城首页。
 */
const HANDSHAKE_TIMEOUT_MS = 5000;
const MESSAGE_TYPES = {
  ready: 'im-mall:ready',
  ticket: 'im-mall:ticket',
  unavailable: 'im-mall:sso-unavailable',
  signedIn: 'im-mall:signed-in',
  failed: 'im-mall:sso-failed',
} as const;

type Status = 'waiting' | 'failed';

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
  const [status, setStatus] = useState<Status>('waiting');
  const [reason, setReason] = useState('');
  const redirecting = useRef(false);

  useEffect(() => {
    const nonce = newNonce();
    const origin = parentOrigin();
    const target = origin ?? '*';
    // 父窗口校验消息来源；票据消息只会回到这个 origin。
    const goGuest = () => {
      if (redirecting.current) return;
      redirecting.current = true;
      window.location.replace('/');
    };

    const timer = window.setTimeout(goGuest, HANDSHAKE_TIMEOUT_MS);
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
          goGuest();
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
          window.location.replace(body.redirect || '/dashboard');
          return;
        }
        const failure = body?.error || 'exchange_failed';
        window.parent.postMessage(
          { type: MESSAGE_TYPES.failed, reason: failure },
          target
        );
        setReason(failure);
        setStatus('failed');
        window.setTimeout(goGuest, 1200);
      } catch {
        window.parent.postMessage(
          { type: MESSAGE_TYPES.failed, reason: 'network_error' },
          target
        );
        setReason('network_error');
        setStatus('failed');
        window.setTimeout(goGuest, 1200);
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
      {status === 'waiting' ? (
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
          <div className="flex flex-col gap-1">
            <p className="text-lg font-semibold">无法自动登录商城</p>
            <p className="text-muted-foreground text-sm">
              {reason === 'user_not_synced'
                ? '账号尚未同步到商城，请稍后重试。'
                : reason === 'account_disabled'
                  ? '该账号已被停用。'
                  : '单点登录暂时不可用，正在以游客身份进入商城。'}
            </p>
          </div>
        </>
      )}
    </div>
  );
}
