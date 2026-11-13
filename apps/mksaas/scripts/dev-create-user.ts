/**
 * 开发用：创建一个已验证邮箱的账户，并直接登录生成会话 Cookie。
 *
 *   pnpm create-user gaogao                 # 邮箱 gaogao@example.com，密码 gaogao123
 *   pnpm create-user gaogao my-password-1
 *
 * 用 better-auth 自己的接口注册、登录（密码哈希、会话、Cookie 签名与网页登录一致）；
 * 不走应用里的注册钩子（如注册赠送积分）。账户已存在时只重新登录。
 */
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import dotenv from 'dotenv';
import { eq } from 'drizzle-orm';
import { getDb } from '../src/db/index.js';
import { user } from '../src/db/schema.js';

dotenv.config();

async function main() {
  const [name = 'gaogao', password = `${name}123`] = process.argv.slice(2);
  const email = `${name}@example.com`;

  const db = await getDb();
  // 与 src/lib/auth.ts 同一个数据库和 BETTER_AUTH_SECRET（better-auth 自动读取该环境变量）
  const auth = betterAuth({
    baseURL: process.env.NEXT_PUBLIC_BASE_URL,
    database: drizzleAdapter(db, { provider: 'pg' }),
    emailAndPassword: { enabled: true },
  });

  const exists = await db
    .select({ id: user.id })
    .from(user)
    .where(eq(user.email, email));
  if (exists.length === 0) {
    await auth.api.signUpEmail({ body: { name, email, password } });
  }
  await db
    .update(user)
    .set({ emailVerified: true })
    .where(eq(user.email, email));

  const res = await auth.api.signInEmail({
    body: { email, password },
    asResponse: true,
  });
  const cookie = res.headers
    .get('set-cookie')
    ?.match(/better-auth\.session_token=([^;]+)/)?.[1];
  if (!res.ok || !cookie)
    throw new Error(`登录失败：${res.status} ${await res.text()}`);

  console.log(`email:    ${email}`);
  console.log(`password: ${password}`);
  console.log(`cookie:   better-auth.session_token=${cookie}`);
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
