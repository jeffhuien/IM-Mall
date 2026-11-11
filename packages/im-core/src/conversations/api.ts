import type { components } from "@im-mall/api-client";
import type { HttpClient } from "../http/client";

type Schemas = components["schemas"];

export type ConversationSummary = Schemas["ConversationSummary"];
export type ConversationDetail = Schemas["ConversationDetail"];
export type MessagePreview = Schemas["MessagePreview"];
export type Message = Schemas["MessageOut"];
export type MessagePage = Schemas["CursorData_MessageOut_"];

/** 会话与历史消息接口（docs/design/P1-04 第 6 节）：只做类型化的 HTTP 调用，不保存状态。发送消息走实时连接。 */
export interface ConversationsApi {
  /** 全部群聊，加上至少有一条消息的私聊；不分页，已按最近消息时间倒序。 */
  listConversations(): Promise<ConversationSummary[]>;
  /** 不是成员时抛 ApiError（404000）。 */
  getConversation(conversationId: string): Promise<ConversationDetail>;
  /** 创建或获取与好友的私聊，已存在时返回原会话。 */
  createDirect(userId: string): Promise<ConversationDetail>;
  createGroup(title: string, memberIds: string[]): Promise<ConversationDetail>;
  /** rows 按 seq 升序。before 向上翻页，after 补齐；都不传为最新一页。 */
  listMessages(conversationId: string, params?: { before?: number; after?: number; limit?: number }): Promise<MessagePage>;
}

export function createConversationsApi(http: HttpClient): ConversationsApi {
  return {
    listConversations: async () => (await http.get<Schemas["ListData_ConversationSummary_"]>("/v1/conversations")).rows,
    getConversation: conversationId => http.get<ConversationDetail>("/v1/conversations/" + encodeURIComponent(conversationId)),
    createDirect: userId => http.post<ConversationDetail>("/v1/conversations", { type: "direct", userId }),
    createGroup: (title, memberIds) => http.post<ConversationDetail>("/v1/conversations", { type: "group", title, memberIds }),
    listMessages: (conversationId, params) => http.get<MessagePage>("/v1/conversations/" + encodeURIComponent(conversationId) + "/messages", { params }),
  };
}
