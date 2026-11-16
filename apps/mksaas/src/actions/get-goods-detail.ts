'use server';

import { getDb } from '@/db';
import { goods, goodsSku } from '@/db/schema';
import { adminActionClient } from '@/lib/safe-action';
import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';

const getGoodsDetailSchema = z.object({
  id: z.string().min(1),
});

export const getGoodsDetailAction = adminActionClient
  .schema(getGoodsDetailSchema)
  .action(async ({ parsedInput }) => {
    try {
      const db = await getDb();

      const [item] = await db
        .select()
        .from(goods)
        .where(eq(goods.id, parsedInput.id));

      if (!item) {
        return { success: false, error: '商品不存在' };
      }

      const skus = await db
        .select()
        .from(goodsSku)
        .where(eq(goodsSku.goodsId, parsedInput.id))
        .orderBy(asc(goodsSku.createdAt));

      return { success: true, data: { ...item, skus } };
    } catch (error) {
      console.error('get goods detail error:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to fetch goods',
      };
    }
  });
