import { z } from 'zod';

export const goodsStatusSchema = z.enum(['draft', 'active', 'archived']);

export const goodsSkuInputSchema = z.object({
  sku: z.string().min(1).max(64),
  attributes: z.record(z.string(), z.string()),
  price: z.number().int().min(0).nullable(),
  stock: z.number().int().min(0),
  enabled: z.boolean(),
});

export const goodsUpdateSkuInputSchema = goodsSkuInputSchema.extend({
  id: z.string().optional(),
});

export const goodsBaseSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().max(2000).optional().default(''),
  image: z.string().max(2000).optional().default(''),
  price: z.number().int().min(0),
  status: goodsStatusSchema,
});
