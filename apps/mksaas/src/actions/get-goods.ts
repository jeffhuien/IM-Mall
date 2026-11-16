'use server';

import { getDb } from '@/db';
import { goods, goodsSku } from '@/db/schema';
import { adminActionClient } from '@/lib/safe-action';
import { asc, desc, eq, ilike, sql } from 'drizzle-orm';
import { z } from 'zod';

const getGoodsSchema = z.object({
  pageIndex: z.number().min(0).default(0),
  pageSize: z.number().min(1).max(100).default(10),
  search: z.string().optional().default(''),
  sorting: z
    .array(
      z.object({
        id: z.string(),
        desc: z.boolean(),
      })
    )
    .optional()
    .default([]),
});

const sortFieldMap = {
  name: goods.name,
  price: goods.price,
  status: goods.status,
  createdAt: goods.createdAt,
  updatedAt: goods.updatedAt,
} as const;

export const getGoodsAction = adminActionClient
  .schema(getGoodsSchema)
  .action(async ({ parsedInput }) => {
    try {
      const { pageIndex, pageSize, search, sorting } = parsedInput;

      const where = search ? ilike(goods.name, `%${search}%`) : undefined;
      const offset = pageIndex * pageSize;

      const sortConfig = sorting[0];
      const sortField = sortConfig?.id
        ? sortFieldMap[sortConfig.id as keyof typeof sortFieldMap]
        : goods.createdAt;
      const sortDirection = sortConfig?.desc ? desc : asc;

      const db = await getDb();
      const [items, [{ count }]] = await Promise.all([
        db
          .select({
            id: goods.id,
            name: goods.name,
            price: goods.price,
            description: goods.description,
            image: goods.image,
            status: goods.status,
            createdAt: goods.createdAt,
            updatedAt: goods.updatedAt,
            skuCount: sql<number>`count(${goodsSku.id})::int`,
            totalStock: sql<number>`coalesce(sum(${goodsSku.stock}), 0)::int`,
          })
          .from(goods)
          .leftJoin(goodsSku, eq(goodsSku.goodsId, goods.id))
          .where(where)
          .groupBy(goods.id)
          .orderBy(sortDirection(sortField))
          .limit(pageSize)
          .offset(offset),
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(goods)
          .where(where),
      ]);

      return {
        success: true,
        data: { items, total: count },
      };
    } catch (error) {
      console.error('get goods error:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to fetch goods',
      };
    }
  });
