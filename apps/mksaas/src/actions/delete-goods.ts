'use server';

import { getDb } from '@/db';
import { goods } from '@/db/schema';
import { adminActionClient } from '@/lib/safe-action';
import { eq } from 'drizzle-orm';
import { z } from 'zod';

const deleteGoodsSchema = z.object({
  id: z.string().min(1),
});

export const deleteGoodsAction = adminActionClient
  .schema(deleteGoodsSchema)
  .action(async ({ parsedInput }) => {
    try {
      const db = await getDb();
      // goods_sku 通过外键 ON DELETE CASCADE 一起删除
      await db.delete(goods).where(eq(goods.id, parsedInput.id));
      return { success: true };
    } catch (error) {
      console.error('delete goods error:', error);
      return {
        success: false,
        error:
          error instanceof Error ? error.message : 'Failed to delete goods',
      };
    }
  });
