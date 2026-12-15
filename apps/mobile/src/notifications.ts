// 通知的显示文字，对应 apps/web/src/composables/notifications.ts（docs/design/P3-04 第 6 节）。
// 服务端只给类型与 ID，群名、昵称、预览取当前值；群名为空时显示“群聊”。
import type { Notification } from "@im-mall/api-client";

/** 通知正文，不含发起人的名字和 @ 消息的预览：名字加粗、预览单独成块，由页面分开显示。 */
export function notificationAction(n: Notification): string {
  const group = `「${n.conversation.title ?? "群聊"}」`;
  switch (n.type) {
    case "mention":
      return n.message?.recalled ? `在${group}中 @了你（消息已撤回）` : `在${group}中 @了你`;
    case "group_invited":
      return `邀请你加入了${group}`;
    case "group_removed":
      return `将你移出了${group}`;
    case "group_admin_set":
      return `将你设为了${group}的管理员`;
    case "group_admin_unset":
      return `取消了你的${group}管理员`;
    case "group_owner_transferred":
      return `将${group}的群主转让给了你`;
    case "group_muted":
      return `在${group}中将你禁言`;
    case "group_unmuted":
      return `解除了你在${group}中的禁言`;
  }
}

/** @ 通知里要显示的消息预览；消息已撤回或没有预览时为空。 */
export function mentionPreview(n: Notification): string {
  return n.type === "mention" && n.message && !n.message.recalled ? n.message.preview : "";
}

/** 读屏用的完整文字：名字 + 正文，@ 通知再加上预览。 */
export function notificationText(n: Notification): string {
  const text = `${n.actor.displayName} ${notificationAction(n)}`;
  return n.type === "mention" && !n.message?.recalled ? `${text}：${mentionPreview(n)}` : text;
}
