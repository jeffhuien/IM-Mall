// 通知的显示文字，对应 apps/web/src/composables/notifications.ts（docs/design/P3-04 第 6 节）。
// 服务端只给类型与 ID，群名、昵称、预览取当前值；群名为空时显示“群聊”。
import type { Notification } from "@im-mall/api-client";

export function notificationText(n: Notification): string {
  const who = n.actor.displayName;
  const group = `「${n.conversation.title ?? "群聊"}」`;
  switch (n.type) {
    case "mention":
      return n.message?.recalled ? `${who} 在${group}中 @了你（消息已撤回）` : `${who} 在${group}中 @了你：${n.message?.preview ?? ""}`;
    case "group_invited":
      return `${who} 邀请你加入了${group}`;
    case "group_removed":
      return `${who} 将你移出了${group}`;
    case "group_admin_set":
      return `${who} 将你设为了${group}的管理员`;
    case "group_admin_unset":
      return `${who} 取消了你的${group}管理员`;
    case "group_owner_transferred":
      return `${who} 将${group}的群主转让给了你`;
    case "group_muted":
      return `${who} 在${group}中将你禁言`;
    case "group_unmuted":
      return `${who} 解除了你在${group}中的禁言`;
  }
}
