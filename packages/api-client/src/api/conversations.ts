// 会话与历史消息接口（docs/design/P1-04 第 6 节）。发送消息走 Socket.IO，不在这里。
import { get, post } from "../http";
import type { components } from "../schema";
import type { ConversationDetail, MessagePage, ReadState } from "../types";

type Schemas = components["schemas"];

/** 全部群聊，加上至少有一条消息的私聊；不分页，已按最近消息时间倒序。 */
export const listConversations = async () => (await get<Schemas["ListData_ConversationSummary_"]>("/v1/conversations")).rows;

/** 不是成员时抛 ApiError（404000）。 */
export const getConversation = (conversationId: string) => get<ConversationDetail>("/v1/conversations/" + encodeURIComponent(conversationId));

/** 创建或获取与好友的私聊，已存在时返回原会话。 */
export const createDirect = (userId: string) => post<ConversationDetail>("/v1/conversations", { type: "direct", userId });

export const createGroup = (title: string, memberIds: string[]) => post<ConversationDetail>("/v1/conversations", { type: "group", title, memberIds });

/** 标为已读到 seq：只前进不后退，超过最新 seq 时按最新处理。 */
export const markRead = (conversationId: string, seq: number) => post<ReadState>("/v1/conversations/" + encodeURIComponent(conversationId) + "/read", { seq });

/** rows 按 seq 升序。before：向上翻页；after：补齐；都不传：最新一页。 */
export const listMessages = (conversationId: string, params?: { before?: number; after?: number; limit?: number }) =>
  get<MessagePage>("/v1/conversations/" + encodeURIComponent(conversationId) + "/messages", { params });
