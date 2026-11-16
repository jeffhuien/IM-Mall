'use server';

import { getDb } from '@/db';
import { goods } from '@/db/schema';
import { goodsStatusSchema } from '@/lib/goods-schema';
import { adminActionClient } from '@/lib/safe-action';
import { eq } from 'drizzle-orm';
import { z } from 'zod';

const updateGoodsStatusSchema = z.object({
  id: z.string().min(1),
  status: goodsStatusSchema,
});

export const updateGoodsStatusAction = adminActionClient
  .schema(updateGoodsStatusSchema)
  .action(async ({ parsedInput }) => {
    try {
      const db = await getDb();
      await db
        .update(goods)
        .set({ status: parsedInput.status, updatedAt: new Date() })
        .where(eq(goods.id, parsedInput.id));
      return { success: true };
    } catch (error) {
      console.error('update goods status error:', error);
      return {
        success: false,
        error:
          error instanceof Error ? error.message : 'Failed to update status',
      };
    }
  });
