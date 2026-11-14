/**
 * 开发用：为商城里的某个用户生成一个直接进入后台（/admin/users）的链接。
 *
 *   pnpm dev-admin-link alice
 *   pnpm dev-admin-link gaogao@example.com --to /admin/users
 *
 * 用户名按 `{用户名}@demo.invalid` 查找（与主站同步演示账号的邮箱一致），也可以直接传邮箱；
 * 找不到时再按显示名（不区分大小写）匹配。生成前会把该用户的 role 设为 admin，
 * 否则后台页面不可见。
 *
 * 链接落地在开发专用握手页 /auth/dev-admin：票据放在 URL fragment 里（不会发送到服务器），
 * 页面用它兑换 Better Auth 会话后跳到后台。票据一次性、5 分钟内有效，主站不参与。
 */
import { createHmac, randomBytes } from 'node:crypto';
import dotenv from 'dotenv';
import { eq, sql } from 'drizzle-orm';
import { getDb } from '../src/db/index.js';
import { user } from '../src/db/schema.js';

const DEFAULT_TARGET = '/admin/users';
const TICKET_TTL_SECONDS = 300;
const DEMO_EMAIL_DOMAIN = 'demo.invalid';
const SSO_SECRET_MIN_LENGTH = 32;

type Db = Awaited<ReturnType<typeof getDb>>;
type UserRow = typeof user.$inferSelect;

function fail(message: string): never {
  throw new Error(message);
}

function checkTarget(target: string): string {
  // 只接受站内路径，避免把登录后的跳转变成开放重定向。
  if (!target.startsWith('/') || target.startsWith('//')) {
    fail('--to 必须是站内路径，如 /admin/users');
  }
  return target;
}

/** 邮箱优先；演示账号按 {用户名}@demo.invalid；都找不到时再按显示名精确匹配。 */
async function findUser(db: Db, account: string): Promise<UserRow> {
  const email = account.includes('@')
    ? account.toLowerCase()
    : `${account.toLowerCase()}@${DEMO_EMAIL_DOMAIN}`;
  const [byEmail] = await db
    .select()
    .from(user)
    .where(eq(user.email, email))
    .limit(1);
  if (byEmail) return byEmail;

  const byName = await db
    .select()
    .from(user)
    .where(sql`lower(${user.name}) = lower(${account})`)
    .limit(2);
  if (byName.length === 1) return byName[0];
  if (byName.length > 1) {
    fail(
      `多个用户匹配 ${account}：${byName.map((row) => row.email).join(', ')}，请改用邮箱`
    );
  }
  return fail(`用户不存在：${account}（已尝试邮箱 ${email} 和显示名）`);
}

/** 按 P1-06 的票据契约签名；商城兑换端点用同一把密钥验签。 */
function buildLinkFragment(row: UserRow, secret: string, target: string) {
  const now = Math.floor(Date.now() / 1000);
  const nonce = randomBytes(16).toString('hex');
  const payload = {
    aud: 'im-mall-sso',
    email: row.email,
    exp: now + TICKET_TTL_SECONDS,
    iat: now,
    iss: 'im-mall',
    jti: randomBytes(16).toString('hex'),
    nonce,
    sub: row.id,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', secret)
    .update(`v1.${body}`)
    .digest('base64url');
  const fragment = new URLSearchParams({
    nonce,
    ticket: `v1.${body}.${signature}`,
    to: target,
  });
  return fragment.toString();
}

async function main() {
  dotenv.config();
  const [account, ...rest] = process.argv.slice(2);
  const toIndex = rest.indexOf('--to');
  const target =
    toIndex === -1
      ? DEFAULT_TARGET
      : (rest[toIndex + 1] ?? fail('--to 需要一个路径'));
  if (!account || account.startsWith('--')) {
    fail('用法：pnpm dev-admin-link <用户名> [--to /admin/users]');
  }
  checkTarget(target);

  const secret = process.env.IM_MALL_SSO_SECRET;
  if (!secret || secret.length < SSO_SECRET_MIN_LENGTH) {
    fail('缺少 IM_MALL_SSO_SECRET（至少 32 字符），请在 apps/mksaas/.env 配置');
  }
  const baseUrl = (
    process.env.NEXT_PUBLIC_BASE_URL ??
    `http://localhost:${process.env.PORT ?? 3000}`
  ).replace(/\/$/, '');

  const db = await getDb();
  const row = await findUser(db, account);
  if (row.role !== 'admin') {
    await db
      .update(user)
      .set({ role: 'admin', updatedAt: new Date() })
      .where(eq(user.id, row.id));
  }

  // 链接单独输出到 stdout，方便复制；说明走 stderr。
  const fragment = buildLinkFragment(row, secret, target);
  console.log(`${baseUrl}/auth/dev-admin#${fragment}`);
  console.error(
    `user: ${row.email}（role: admin）${row.banned ? '，注意：该账号已被封禁' : ''}`
  );
  console.error('链接 5 分钟内有效，票据只能兑换一次');
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
