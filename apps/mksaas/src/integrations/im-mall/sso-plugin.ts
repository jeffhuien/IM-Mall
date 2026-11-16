import { getDb } from '@/db';
import { imMallSsoTicket } from '@/db/schema';
import { Routes } from '@/routes';
import type { BetterAuthPlugin, User } from 'better-auth';
import { createAuthEndpoint } from 'better-auth/api';
import { setSessionCookie } from 'better-auth/cookies';
import { lt } from 'drizzle-orm';
import { z } from 'zod';
import { verifySsoTicket } from './sso-ticket';

/**
 * 主站 iframe SSO 的兑换端点（docs/design/P1-06-商城入口与SSO.md）。
 *
 * 商城的握手页在 iframe 内同源调用 POST /api/auth/im-mall/sso，提交主站签发的一次性票据：
 * 验签 → 按主站用户 ID（找不到再按邮箱）定位商城账号 → 用 jti 唯一约束保证单次使用 →
 * 直接创建 Better Auth 会话并写会话 Cookie。同步进来的账号没有密码，这是它们唯一的登录方式。
 *
 * 票据不进入 URL、localStorage 或日志；这里只返回错误原因，不返回会话令牌。
 */
const EXCHANGE_PATH = '/im-mall/sso';
const MIN_SECRET_LENGTH = 32;
// 已兑换票据保留一天，仅用于重放判断；过期未兑换的票据在验签阶段就被拒绝，不会写入。
const TICKET_RETENTION_MS = 24 * 60 * 60 * 1000;

const bodySchema = z.object({
  ticket: z.string().min(1).max(2048),
  nonce: z.string().min(16).max(64),
});

/**
 * Better Auth 1.7 的 findUserBy* 在“带账号列表”的变体下返回 { user, accounts }，
 * 这里统一取出用户对象；banned 由 admin 插件扩展，TypeScript 的 User 类型里不一定有。
 */
function unwrapUser(found: unknown): User | null {
  if (!found || typeof found !== 'object') return null;
  const candidate =
    'user' in found ? (found as { user?: unknown }).user : found;
  return candidate && typeof candidate === 'object'
    ? (candidate as User)
    : null;
}

export function imMallSsoPlugin(): BetterAuthPlugin {
  return {
    id: 'im-mall-sso',
    endpoints: {
      redeemTicket: createAuthEndpoint(
        EXCHANGE_PATH,
        { method: 'POST', body: bodySchema },
        async (ctx) => {
          const secret = process.env.IM_MALL_SSO_SECRET;
          if (!secret || secret.length < MIN_SECRET_LENGTH) {
            ctx.setStatus(503);
            return ctx.json({ ok: false, error: 'sso_not_configured' });
          }

          const verdict = verifySsoTicket({
            ticket: ctx.body.ticket,
            nonce: ctx.body.nonce,
            secret,
          });
          if (!verdict.ok) {
            ctx.setStatus(401);
            return ctx.json({ ok: false, error: verdict.reason });
          }

          const { payload } = verdict;
          const adapter = ctx.context.internalAdapter;
          const user =
            unwrapUser(await adapter.findUserById(payload.sub)) ??
            (payload.email
              ? unwrapUser(await adapter.findUserByEmail(payload.email))
              : null);
          if (!user) {
            // 主站同步有数秒延迟：让客户端稍后重试，而不是在商城创建用户（唯一来源是主站）。
            ctx.setStatus(404);
            return ctx.json({ ok: false, error: 'user_not_synced' });
          }
          if ((user as { banned?: boolean | null }).banned) {
            ctx.setStatus(403);
            return ctx.json({ ok: false, error: 'account_disabled' });
          }

          const db = await getDb();
          try {
            await db
              .insert(imMallSsoTicket)
              .values({ jti: payload.jti, userId: user.id });
          } catch (error) {
            if ((error as { code?: string }).code === '23505') {
              ctx.setStatus(401);
              return ctx.json({ ok: false, error: 'ticket_replayed' });
            }
            throw error;
          }
          await db
            .delete(imMallSsoTicket)
            .where(
              lt(
                imMallSsoTicket.usedAt,
                new Date(Date.now() - TICKET_RETENTION_MS)
              )
            );

          const session = await adapter.createSession(user.id);
          await setSessionCookie(ctx, { session, user });

          return ctx.json({
            ok: true,
            userId: user.id,
            redirect: process.env.IM_MALL_SSO_REDIRECT || Routes.Goods,
          });
        }
      ),
    },
  };
}
