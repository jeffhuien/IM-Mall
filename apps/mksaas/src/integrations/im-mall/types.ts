import { z } from 'zod';

/**
 * 与主站用户同步接口的数据契约，见 docs/design/P1-05-MKSaas用户同步.md。
 *
 * 主站（FastAPI）是用户表的唯一事实来源：主站推送用户的当前状态，商城只负责落库，
 * 不反向修改主站，也不在商城侧补齐业务数据（订单、积分、订阅）。
 * 载荷只含登录与展示所需的最小档案（id、邮箱、验证标记、展示名、停用状态）；
 * 密码、收货地址、商品、订单、积分等商城业务数据一律不同步。
 */
export const syncUserSchema = z.object({
  /** 主站用户 ID（UUID），作为商城 user.id 的默认值。 */
  externalId: z.string().min(1).max(64),
  /** 演示账号没有真实邮箱，主站会合成一个 .invalid 地址。 */
  email: z.string().min(3).max(254),
  emailVerified: z.boolean(),
  displayName: z.string().min(1).max(64),
  status: z.enum(['active', 'disabled']),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});

export const syncRequestSchema = z.object({
  users: z.array(syncUserSchema).min(1).max(100),
});

export type SyncUser = z.infer<typeof syncUserSchema>;

/**
 * created 新建；updated 更新；linked 按邮箱关联到商城已有账号（此时 userId 与 externalId 不同）；
 * unchanged 数据一致；conflict 无法处理（如邮箱被另一个账号占用）；failed 商城内部错误。
 */
export type SyncAction =
  | 'created'
  | 'updated'
  | 'linked'
  | 'unchanged'
  | 'conflict'
  | 'failed';

export interface SyncResult {
  externalId: string;
  userId: string | null;
  action: SyncAction;
  error?: string;
}

/** 对账用的用户摘要，不返回密码、角色与业务数据。 */
export interface MallUserSummary {
  id: string;
  email: string;
  name: string;
  banned: boolean;
}
