'use server';

import { getDb } from '@/db';
import { goods, goodsSku } from '@/db/schema';
import { goodsBaseSchema, goodsUpdateSkuInputSchema } from '@/lib/goods-schema';
import { adminActionClient } from '@/lib/safe-action';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';

const updateGoodsSchema = goodsBaseSchema.extend({
  id: z.string().min(1),
  skus: z.array(goodsUpdateSkuInputSchema).min(1),
});

export const updateGoodsAction = adminActionClient
  .schema(updateGoodsSchema)
  .action(async ({ parsedInput }) => {
    try {
      const db = await getDb();

      await db.transaction(async (tx) => {
        const [existing] = await tx
          .select({ id: goods.id })
          .from(goods)
          .where(eq(goods.id, parsedInput.id));

        if (!existing) {
          throw new Error('商品不存在');
        }

        await tx
          .update(goods)
          .set({
            name: parsedInput.name,
            description: parsedInput.description || null,
            image: parsedInput.image || null,
            price: parsedInput.price,
            status: parsedInput.status,
            updatedAt: new Date(),
          })
          .where(eq(goods.id, parsedInput.id));

        const existingSkus = await tx
          .select({ id: goodsSku.id })
          .from(goodsSku)
          .where(eq(goodsSku.goodsId, parsedInput.id));
        const existingIds = new Set(existingSkus.map((sku) => sku.id));
        const submittedIds = new Set(
          parsedInput.skus
            .map((sku) => sku.id)
            .filter((id): id is string => Boolean(id))
        );

        for (const sku of parsedInput.skus) {
          const values = {
            sku: sku.sku,
            attributes: sku.attributes,
            price: sku.price,
            stock: sku.stock,
            enabled: sku.enabled,
            updatedAt: new Date(),
          };

          if (sku.id && existingIds.has(sku.id)) {
            await tx
              .update(goodsSku)
              .set(values)
              .where(
                and(
                  eq(goodsSku.id, sku.id),
                  eq(goodsSku.goodsId, parsedInput.id)
                )
              );
          } else {
            await tx
              .insert(goodsSku)
              .values({ ...values, goodsId: parsedInput.id });
          }
        }

        // 本次没有提交的旧 SKU 只停用，不删除（可能被订单引用）
        const removedIds = existingSkus
          .filter((sku) => !submittedIds.has(sku.id))
          .map((sku) => sku.id);
        if (removedIds.length > 0) {
          await tx
            .update(goodsSku)
            .set({ enabled: false, updatedAt: new Date() })
            .where(inArray(goodsSku.id, removedIds));
        }
      });

      return { success: true };
    } catch (error) {
      console.error('update goods error:', error);
      return {
        success: false,
        error:
          error instanceof Error ? error.message : 'Failed to update goods',
      };
    }
  });
