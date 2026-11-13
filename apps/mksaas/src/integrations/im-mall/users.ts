import { getDb } from '@/db';
import { user } from '@/db/schema';
import { type SQL, and, eq, ne } from 'drizzle-orm';
import type { MallUserSummary, SyncResult, SyncUser } from './types';

/**
 * 把主站推送的用户写入 Better Auth 的 user 表。
 *
 * 不创建 account 记录：同步进来的账号没有商城密码，登录商城走主站的 SSO（P1-05 后续实现）。
 * 不修改 role、customerId，也不创建积分、订单等业务数据；这些属于商城自己的业务，主站不读不写。
 *
 * 停用语义：主站 status=disabled → 商城 banned=true（Better Auth admin 插件据此拒绝登录），
 * 重新启用时清除。主站是唯一事实来源，因此会覆盖商城后台设置的封禁。
 */

const DISABLED_BAN_REASON = 'disabled-in-main-site';
type Db = Awaited<ReturnType<typeof getDb>>;
type UserRow = typeof user.$inferSelect;

interface DesiredUser {
  name: string;
  email: string;
  emailVerified: boolean;
  banned: boolean;
  banReason: string | null;
}

function desiredFrom(item: SyncUser): DesiredUser {
  return {
    name: item.displayName,
    email: item.email.toLowerCase(),
    emailVerified: item.emailVerified,
    banned: item.status === 'disabled',
    banReason: item.status === 'disabled' ? DISABLED_BAN_REASON : null,
  };
}

function sameState(row: UserRow, want: DesiredUser): boolean {
  return (
    row.name === want.name &&
    row.email === want.email &&
    row.emailVerified === want.emailVerified &&
    Boolean(row.banned) === want.banned &&
    (row.banReason ?? null) === want.banReason
  );
}

function parseDate(value: string, fallback: Date): Date {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? fallback : date;
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === '23505'
  );
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message.slice(0, 300);
  return 'unknown error';
}

async function findOne(
  db: Db,
  where: SQL | undefined
): Promise<UserRow | undefined> {
  const [row] = await db.select().from(user).where(where).limit(1);
  return row;
}

async function syncOne(db: Db, item: SyncUser): Promise<SyncResult> {
  const want = desiredFrom(item);
  const byId = await findOne(db, eq(user.id, item.externalId));

  if (byId) {
    if (byId.email !== want.email) {
      const other = await findOne(
        db,
        and(eq(user.email, want.email), ne(user.id, byId.id))
      );
      if (other) {
        return {
          externalId: item.externalId,
          userId: byId.id,
          action: 'conflict',
          error: 'email_taken_by_another_user',
        };
      }
    }
    if (sameState(byId, want)) {
      return {
        externalId: item.externalId,
        userId: byId.id,
        action: 'unchanged',
      };
    }
    await db
      .update(user)
      .set({ ...want, updatedAt: new Date() })
      .where(eq(user.id, byId.id));
    return { externalId: item.externalId, userId: byId.id, action: 'updated' };
  }

  // 商城可能已有同邮箱的账号（历史自注册或迁移），沿用它的 ID，避免破坏会话、支付与积分的外键。
  const byEmail = await findOne(db, eq(user.email, want.email));
  if (byEmail) {
    if (!sameState(byEmail, want)) {
      await db
        .update(user)
        .set({ ...want, updatedAt: new Date() })
        .where(eq(user.id, byEmail.id));
    }
    return {
      externalId: item.externalId,
      userId: byEmail.id,
      action: 'linked',
    };
  }

  const now = new Date();
  await db.insert(user).values({
    id: item.externalId,
    ...want,
    createdAt: parseDate(item.createdAt, now),
    updatedAt: parseDate(item.updatedAt, now),
  });
  return {
    externalId: item.externalId,
    userId: item.externalId,
    action: 'created',
  };
}

/** 逐条处理；单条失败不影响同批其他用户，冲突和异常都通过结果返回给主站。 */
export async function syncUsers(items: SyncUser[]): Promise<SyncResult[]> {
  const db = await getDb();
  const results: SyncResult[] = [];
  for (const item of items) {
    try {
      results.push(await syncOne(db, item));
    } catch (error) {
      if (isUniqueViolation(error)) {
        // 并发插入撞上唯一约束：重试一次，此时另一个请求已经写入，按已有账号处理。
        try {
          results.push(await syncOne(db, item));
          continue;
        } catch (retryError) {
          console.error('im-mall sync retry failed', retryError);
          results.push({
            externalId: item.externalId,
            userId: null,
            action: 'failed',
            error: errorMessage(retryError),
          });
          continue;
        }
      }
      console.error('im-mall sync failed', error);
      results.push({
        externalId: item.externalId,
        userId: null,
        action: 'failed',
        error: errorMessage(error),
      });
    }
  }
  return results;
}

/** 对账用：商城全部用户的最小字段集合。 */
export async function listUsers(): Promise<MallUserSummary[]> {
  const db = await getDb();
  const rows = await db
    .select({
      id: user.id,
      email: user.email,
      name: user.name,
      banned: user.banned,
    })
    .from(user);
  return rows.map((row) => ({
    id: row.id,
    email: row.email,
    name: row.name,
    banned: Boolean(row.banned),
  }));
}
