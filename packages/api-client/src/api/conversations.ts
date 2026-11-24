// 会话与历史消息接口（docs/design/P1-04 第 6 节）。发送消息走 Socket.IO，不在这里。
import { del, get, patch, post } from "../http";
import type { components } from "../schema";
import type { ConversationDetail, ConversationMember, MemberUpdate, Message, MessagePage, ReadState } from "../types";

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

/**
 * 撤回消息（docs/design/P2-04），返回撤回后的形态。发送者 2 分钟内可撤回；群主、管理员按角色撤回。
 * 超时或无权限、被禁言 403000；已撤回 409000。
 */
export const recallMessage = (conversationId: string, messageId: string) =>
  post<Message>("/v1/conversations/" + encodeURIComponent(conversationId) + "/messages/" + encodeURIComponent(messageId) + "/recall");

// ---- 群管理（docs/design/P2-03 4.2 节） ----

const membersPath = (conversationId: string) => "/v1/conversations/" + encodeURIComponent(conversationId) + "/members";

/** 修改群名：群主、管理员可以修改。 */
export const renameGroup = (conversationId: string, title: string) => patch<ConversationDetail>("/v1/conversations/" + encodeURIComponent(conversationId), { title });

/** 邀请好友入群，返回本次新加入的成员（已在群里的被忽略）。 */
export const addGroupMembers = async (conversationId: string, userIds: string[]) => (await post<Schemas["ListData_MemberOut_"]>(membersPath(conversationId), { userIds })).rows;

/** 设置/取消管理员（role 为 admin、member）、转让群主（role 为 owner）、禁言或解除（muted）。 */
export const updateGroupMember = (conversationId: string, userId: string, body: MemberUpdate) =>
  patch<ConversationMember>(membersPath(conversationId) + "/" + encodeURIComponent(userId), body);

/** 移除成员；userId 是自己时为退出群聊（群主须先转让，否则 409000）。 */
export const removeGroupMember = (conversationId: string, userId: string) => del<null>(membersPath(conversationId) + "/" + encodeURIComponent(userId));
