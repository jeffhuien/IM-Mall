'use server';

import { getDb } from '@/db';
import { goods, goodsSku } from '@/db/schema';
import type { User } from '@/lib/auth-types';
import { goodsBaseSchema, goodsSkuInputSchema } from '@/lib/goods-schema';
import { adminActionClient } from '@/lib/safe-action';
import { z } from 'zod';

const createGoodsSchema = goodsBaseSchema.extend({
  skus: z.array(goodsSkuInputSchema).min(1),
});

export const createGoodsAction = adminActionClient
  .schema(createGoodsSchema)
  .action(async ({ parsedInput, ctx }) => {
    try {
      const user = (ctx as { user: User }).user;
      const db = await getDb();

      const goodsId = await db.transaction(async (tx) => {
        const [created] = await tx
          .insert(goods)
          .values({
            userId: user.id,
            name: parsedInput.name,
            description: parsedInput.description || null,
            image: parsedInput.image || null,
            price: parsedInput.price,
            status: parsedInput.status,
          })
          .returning({ id: goods.id });

        await tx.insert(goodsSku).values(
          parsedInput.skus.map((sku) => ({
            goodsId: created.id,
            sku: sku.sku,
            attributes: sku.attributes,
            price: sku.price,
            stock: sku.stock,
            enabled: sku.enabled,
          }))
        );

        return created.id;
      });

      return { success: true, data: { id: goodsId } };
    } catch (error) {
      console.error('create goods error:', error);
      return {
        success: false,
        error:
          error instanceof Error ? error.message : 'Failed to create goods',
      };
    }
  });
