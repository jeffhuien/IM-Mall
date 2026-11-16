export type GoodsStatus = 'draft' | 'active' | 'archived';

export const GOODS_STATUSES: GoodsStatus[] = ['draft', 'active', 'archived'];

export interface GoodsSkuInput {
  sku: string;
  attributes: Record<string, string>;
  price: number | null;
  stock: number;
  enabled: boolean;
}

export interface GoodsListItem {
  id: string;
  name: string;
  price: number;
  description: string | null;
  image: string | null;
  status: string;
  createdAt: Date;
  updatedAt: Date;
  skuCount: number;
  totalStock: number;
}

export interface GoodsSkuRow {
  id: string;
  goodsId: string;
  sku: string;
  attributes: Record<string, string>;
  price: number | null;
  stock: number;
  enabled: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface GoodsDetail {
  id: string;
  userId: string;
  name: string;
  price: number;
  description: string | null;
  image: string | null;
  status: string;
  createdAt: Date;
  updatedAt: Date;
  skus: GoodsSkuRow[];
}
