// 通知中心（docs/design/P3-04 第 5 节）。
import { get, post } from "../http";
import type { Features, NotificationPage, NotificationReadResult } from "../types";

/** 依赖 worker 的功能是否启用（不需要登录）。notifications 为 false 时不显示通知入口。 */
export const getFeatures = () => get<Features>("/v1/features");

/** 自己的通知，新的在前；cursor 为上一页的 nextCursor。 */
export const listNotifications = (params: { cursor?: string | null; limit?: number } = {}) =>
  get<NotificationPage>("/v1/notifications", { params: { cursor: params.cursor ?? undefined, limit: params.limit } });

export const getUnreadNotificationCount = () => get<{ count: number }>("/v1/notifications/unread-count");

/** 标为已读（幂等），返回最新未读数。 */
export const markNotificationRead = (id: string) => post<NotificationReadResult>("/v1/notifications/" + encodeURIComponent(id) + "/read");

export const markAllNotificationsRead = () => post<NotificationReadResult>("/v1/notifications/read-all");
