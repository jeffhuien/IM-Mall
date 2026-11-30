// 实时连接（Socket.IO）的事件（docs/design/P1-03 第 6 节、P1-04 3.4、3.5 节、P2-03 第 5 节）。OpenAPI 不覆盖
// Socket.IO 事件（PRD 5.2），事件名与载荷在这里手写维护，载荷字段引用生成的 REST 类型，与接口返回的结构一致。
import type { components } from "./schema";

type FriendRequest = components["schemas"]["FriendRequestOut"];
type Friend = components["schemas"]["Friend"];
type Message = components["schemas"]["MessageOut"];
type ConversationSummary = components["schemas"]["ConversationSummary"];
type ReadState = components["schemas"]["ReadState"];
type Notification = components["schemas"]["NotificationOut"];
type AiAction = components["schemas"]["AiActionOut"];

// ---- 好友（P1-03） ----

export interface FriendEventPayloads {
  /** 收到新的好友申请；接收方为申请的接收人。 */
  "friend.request.created": FriendRequest;
  /** 自己发出的申请被通过；friend 是从申请人角度看的新好友。 */
  "friend.request.accepted": { request: FriendRequest; friend: Friend };
}

export type FriendEventName = keyof FriendEventPayloads;

// ---- 在线状态（P1-04 2.12 节） ----

export interface PresenceEventPayloads {
  /** 好友上线或离线。上线：第一个连接建立时；离线：最后一个连接断开几秒后仍没有连接。只发给好友。 */
  "presence.changed": { userId: string; online: boolean };
}

/** 按事件名区分的联合类型：`switch (event.event)` 后 data 自动收窄。 */
export type FriendEvent = { [K in FriendEventName]: { event: K; data: FriendEventPayloads[K] } }[FriendEventName];

// ---- 会话与消息（P1-04） ----

export interface ConversationEventPayloads {
  /** 被拉进一个新群聊（创建者自己不收到）；新建私聊不发这个事件，对方从第一条消息得知。 */
  "conversation.created": ConversationSummary;
  /** 自己在某个连接上标为已读后，发给自己的全部连接，其他标签页、设备同步清掉未读。 */
  "conversation.read": ReadState;
  /** 群名、成员、角色或禁言有变化（docs/design/P2-03 第 5 节）：重新拉取这个会话。发给操作后的全部成员。 */
  "conversation.updated": { conversationId: string };
  /** 自己被移出群聊或退出了群聊：从列表中去掉这个会话。 */
  "conversation.removed": { conversationId: string };
}

export type ConversationEventName = keyof ConversationEventPayloads;

export type ConversationEvent = {
  [K in ConversationEventName]: { event: K; data: ConversationEventPayloads[K] };
}[ConversationEventName];

/** 与具体请求无关的错误：401001 令牌过期、401002 登录会话被吊销，随后服务端断开连接。 */
export interface RealtimeErrorPayload {
  code: number;
  msg: string;
}

/** AI 助手的一轮回复：由触发它的那条消息标识；完成后的正式消息 clientMessageId 为 `ai:{触发消息 ID 去掉连字符}`。 */
export interface AiReplyRef {
  conversationId: string;
  triggerMessageId: string;
}

/** 服务端发给客户端的全部事件及其载荷。 */
export interface ServerEventPayloads extends FriendEventPayloads, PresenceEventPayloads, ConversationEventPayloads {
  /** 会话中的新消息，投递给全部成员（发送连接除外，它从 ack 拿到这条消息）。 */
  "message.created": Message;
  /** 消息被撤回（docs/design/P2-04 第 5 节），投递给全部成员（含撤回者）：撤回后的形态，content 为空、file 为 null。 */
  "message.recalled": Message;
  /** 新通知（docs/design/P3-04 5.3 节），只发给接收者；unreadCount 为生成后的未读数。 */
  "notification.created": { notification: Notification; unreadCount: number };
  /** 自己在某处把通知标为已读：ids 为 null 表示全部已读。用于多标签页同步。 */
  "notification.read": { ids: string[] | null; unreadCount: number };
  /** AI 助手开始生成回复（docs/design/P3-06 4.5 节），投递给会话全部成员；重试时会再次发送，前端据此清空重来。 */
  "ai.reply.started": AiReplyRef;
  /** 生成中的回复：text 是到目前为止的全文（约每 300 ms 一次），不落库。 */
  "ai.reply.delta": AiReplyRef & { text: string };
  /** 本次生成失败、将要重试：移除正在显示的半截回复。 */
  "ai.reply.failed": AiReplyRef;
  /** 私聊里 AI 助手正在执行工具（docs/design/P3-07 第 7 节）：一行进度文字，如“正在查看好友列表…”，不落库。 */
  "ai.agent.progress": AiReplyRef & { text: string };
  /** 确认卡片的状态变化（确认、取消、执行结果、被新一轮取代），只发给发起人。 */
  "ai.action.updated": { conversationId: string; messageId: string; action: AiAction };
  error: RealtimeErrorPayload;
}

export type ServerEventName = keyof ServerEventPayloads;

/** message.send 的公共字段。clientMessageId 为 1～64 位字母、数字、下划线或连字符。 */
interface SendMessageBase {
  conversationId: string;
  clientMessageId: string;
}

/** 文字消息：type 可省略（与 P1 的载荷兼容）。 */
export interface SendTextMessage extends SendMessageBase {
  type?: "text";
  content: string;
  /** 被 @ 的成员 ID（docs/design/P3-03 2.1 节）：只用于群聊，最多 20 个；服务端按当时的成员过滤。 */
  mentions?: string[];
}

/** 图片消息：fileId 来自 POST /uploads 且已直传 MinIO；宽高只用于排版（docs/design/P2-01 5.2 节）。 */
export interface SendImageMessage extends SendMessageBase {
  type: "image";
  fileId: string;
  width: number;
  height: number;
}

/** 文件消息：fileId 来自 POST /uploads（purpose 为 file）且已直传 MinIO。 */
export interface SendFileMessage extends SendMessageBase {
  type: "file";
  fileId: string;
}

/** 客户端发出的 message.send 的载荷。 */
export type SendMessageEvent = SendTextMessage | SendImageMessage | SendFileMessage;

/** ack 与 REST 的统一响应结构相同；code 为 0 时 data 为服务端写入的消息。 */
export interface Ack<T> {
  code: number;
  data: T | null;
  msg: string;
  requestId: string;
}

export interface ClientEventPayloads {
  "message.send": { payload: SendMessageEvent; ack: Ack<Message> };
}
