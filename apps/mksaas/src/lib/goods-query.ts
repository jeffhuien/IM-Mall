import { getDb } from '@/db';
import { goods } from '@/db/schema';
import { desc, eq, sql } from 'drizzle-orm';

export const PUBLIC_GOODS_PAGE_SIZE = 12;

/**
 * 获取在售商品（公开页面使用，不需要登录）
 */
export async function getActiveGoods(
  page: number,
  pageSize = PUBLIC_GOODS_PAGE_SIZE
) {
  const db = await getDb();
  const where = eq(goods.status, 'active');
  const offset = (page - 1) * pageSize;

  const [items, [{ total }]] = await Promise.all([
    db
      .select({
        id: goods.id,
        name: goods.name,
        price: goods.price,
        image: goods.image,
        description: goods.description,
      })
      .from(goods)
      .where(where)
      .orderBy(desc(goods.createdAt))
      .limit(pageSize)
      .offset(offset),
    db.select({ total: sql<number>`count(*)::int` }).from(goods).where(where),
  ]);

  return { items, total };
}
