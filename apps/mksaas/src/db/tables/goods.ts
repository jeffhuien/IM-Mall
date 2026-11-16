import { boolean, index, integer, jsonb, pgTable, text, timestamp, unique } from 'drizzle-orm/pg-core';
import { user } from '../schema';
import { v7 as uuidv7 } from 'uuid';

/**
 * 商品表（SPU）
 *
 * 只描述"这是什么"。具体可售组合在 goods_sku 里，
 * 由规格值的笛卡尔积生成，库存和价格按 SKU 设置。
 */
export const goods = pgTable('goods', {
  id: text('id').primaryKey().$defaultFn(() => uuidv7()),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  price: integer('price').notNull().default(0), // 基准价，单位：分；SKU 未单独定价时使用
  description: text('description'),
  image: text('image'), // 封面图 URL
  status: text('status').notNull().default('draft'), // draft | active | archived
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('goods_user_id_idx').on(table.userId),
]);

/**
 * SKU 表：一个规格组合一行
 *
 * attributes 示例：{ color: '红', size: 'L' }
 * 同一商品下同一组合只能有一行（goods_id + attributes 唯一）。
 */
export const goodsSku = pgTable('goods_sku', {
  id: text('id').primaryKey().$defaultFn(() => uuidv7()),
  goodsId: text('goods_id').notNull().references(() => goods.id, { onDelete: 'cascade' }),
  sku: text('sku').notNull().unique(),
  attributes: jsonb('attributes').$type<Record<string, string>>().notNull(),
  price: integer('price'), // 为空时使用 goods.price
  stock: integer('stock').notNull().default(0),
  enabled: boolean('enabled').notNull().default(true), // 组合下架用停用，不物理删除
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('goods_sku_goods_id_idx').on(table.goodsId),
  unique('goods_sku_goods_attributes_uq').on(table.goodsId, table.attributes),
]);
