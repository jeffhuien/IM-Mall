// 常用接口类型的简短别名，都来自生成的 schema.d.ts。
import type { components } from "./schema";

type Schemas = components["schemas"];

// ---- 登录与用户 ----
export type TokenPair = Schemas["TokenPair"];
export type CurrentUser = Schemas["CurrentUser"];
export type RegisterInput = Schemas["RegisterRequest"];
export type ProfileInput = Schemas["UpdateProfileRequest"];
export type CaptchaData = Schemas["CaptchaData"];
/** 图形验证码的 ID 与用户输入的字符。 */
export type CaptchaAnswer = Schemas["CaptchaAnswer"];
export type DemoAccounts = Schemas["DemoAccountsData"];
export type UserBrief = Schemas["UserBrief"];
export type UserSearchResult = Schemas["UserSearchResult"];
export type UserSearchPage = Schemas["PageData_UserSearchResult_"];
/** 当前用户与对方的关系：none、friend、request_sent、request_received。 */
export type Relation = UserSearchResult["relation"];

// ---- 好友 ----
export type Friend = Schemas["Friend"];
export type FriendRequest = Schemas["FriendRequestOut"];
export type FriendRequestStatus = Schemas["FriendRequestStatus"];
/** 处理申请时可以设置的状态。 */
export type FriendRequestDecision = Schemas["HandleFriendRequest"]["status"];
export type FriendRequestPage = Schemas["CursorData_FriendRequestOut_"];
export type FriendRequestDirection = "received" | "sent";

// ---- 会话与消息 ----
export type ConversationSummary = Schemas["ConversationSummary"];
export type ConversationDetail = Schemas["ConversationDetail"];
export type MessagePreview = Schemas["MessagePreview"];
export type Message = Schemas["MessageOut"];
/** 撤回者与撤回时间；消息已撤回时有值（docs/design/P2-04 4.1 节）。 */
export type MessageRecall = Schemas["MessageRecall"];
export type MessagePage = Schemas["CursorData_MessageOut_"];
export type ReadState = Schemas["ReadState"];
/** 会话成员：公开资料加上群角色与禁言状态（docs/design/P2-03 4.1 节）。 */
export type ConversationMember = Schemas["MemberOut"];
/** owner 群主；admin 管理员；member 普通成员（私聊双方都是 member）。 */
export type MemberRole = Schemas["MemberRole"];
export type MemberUpdate = Schemas["UpdateMember"];

// ---- MKSaas 集成 ----
export type MallSsoTicket = Schemas["MallSsoTicket"];

// ---- 文件上传 ----
export type UploadRequest = Schemas["CreateUploadRequest"];
export type UploadTicket = Schemas["CreateUploadResponse"];
export type UploadForm = Schemas["UploadForm"];
/** image 图片消息；file 文件消息；avatar 头像。 */
export type FilePurpose = UploadRequest["purpose"];
/** 消息里引用的文件；url 是预签名下载地址，存储未开启时为 null。 */
export type MessageFile = Schemas["FileOut"];
export type FileUrl = Schemas["FileUrl"];
export type MessageType = Message["type"];

// ---- 通知中心（docs/design/P3-04） ----
export type Notification = Schemas["NotificationOut"];
export type NotificationType = Notification["type"];
export type NotificationPage = Schemas["CursorData_NotificationOut_"];
export type NotificationReadResult = Schemas["NotificationReadResult"];
export type Features = Schemas["Features"];
/** AI 助手启用时的信息（Features.aiAssistant）。 */
export type AiAssistantFeature = Schemas["AiAssistantFeature"];

// ---- AI 助手的确认卡片（docs/design/P3-07 4.5 节） ----
/** 卡片的状态与显示内容；只有 type 为 ai_action 的消息有（Message.action）。 */
export type AiAction = Schemas["AiActionOut"];
/** pending、expired（按读取时间算出）、confirmed、cancelled、executing、succeeded、failed。 */
export type AiActionStatus = AiAction["status"];
export type AiActionTool = AiAction["tool"];

// ---- 收藏（docs/design/F01-01） ----
export type Favorite = Schemas["FavoriteOut"];
/** note 笔记；text 文字；link 链接；image 图片；file 文件（audio、video 暂未使用）。 */
export type FavoriteType = Schemas["FavoriteType"];
export type FavoritePage = Schemas["CursorData_FavoriteOut_"];
export type FavoriteSummary = Schemas["FavoriteSummary"];
export type FavoriteTag = Schemas["FavoriteTagOut"];
export type FavoriteTagCount = Schemas["TagCount"];
export type FavoriteNoteInput = Schemas["CreateNote"];
/** 列表筛选：type、tagId、q 关键词、sort（saved 最近收藏，used 最近使用）。 */
export interface FavoriteQuery {
  type?: FavoriteType;
  tagId?: string;
  q?: string;
  sort?: "saved" | "used";
  cursor?: string | null;
  limit?: number;
}
