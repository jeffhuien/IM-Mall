// 建群、邀请入群、群成员管理用到的纯函数，对应 apps/web 的 group-create.vue、GroupInviteDialog.vue 与 index.vue 里的同名逻辑。
import { ApiError, type ConversationMember, ErrorCode, type MemberUpdate } from "@im-mall/api-client";
import { describeError } from "./errors";

/** 群名最长字数，与服务端相同。 */
export const GROUP_TITLE_MAX = 32;

/** 按码点计的字数：去除首尾空白后，表情符号算 1 个，与服务端的规则一致。 */
export function titleLength(title: string): number {
  return [...title.trim()].length;
}

/** 不填群名时按成员名生成：自己和已选好友，最多列 3 个，更多的加“等”；只有自己时为空。 */
export function defaultGroupName(myName: string, pickedNames: string[]): string {
  const names = [myName, ...pickedNames].filter(Boolean);
  return names.length > 1 ? names.slice(0, 3).join("、") + (names.length > 3 ? "等" : "") : "";
}

/** 最终提交的群名：填了用填的，否则用默认群名；超过上限的部分截掉。 */
export function finalGroupName(input: string, fallback: string): string {
  return [...(input.trim() || fallback)].slice(0, GROUP_TITLE_MAX).join("");
}

/** 按展示名或用户名搜索（不区分大小写）。 */
export function matchesKeyword(person: { displayName: string; username: string }, keyword: string): boolean {
  const k = keyword.trim().toLowerCase();
  return !k || person.displayName.toLowerCase().includes(k) || person.username.includes(k);
}

type FieldError = { field: string; msg: string };

/** 422000 的字段错误；其他错误返回 null。 */
function fieldErrors(error: unknown): FieldError[] | null {
  if (!(error instanceof ApiError) || error.code !== ErrorCode.VALIDATION_FAILED) return null;
  const fields = (error.data as { fields?: FieldError[] } | null)?.fields ?? [];
  return fields.length ? fields : null;
}

/** 字段名里的下标（memberIds.1、userIds.1）对应的已选成员的名字。 */
function nameAt(field: string, pickedIds: string[], nameOf: (id: string) => string | undefined): string | undefined {
  const id = pickedIds[Number(field.split(".")[1])];
  return id ? nameOf(id) : undefined;
}

/** 建群失败时的字段错误：title 标在群名上，memberIds.{下标} 标在对应的好友上；不是字段错误时返回 null，调用方显示通用提示。 */
export function createGroupFieldErrors(error: unknown, pickedIds: string[], nameOf: (id: string) => string | undefined): { title: string; members: string } | null {
  const fields = fieldErrors(error);
  if (!fields) return null;
  let title = "";
  const members: string[] = [];
  for (const { field, msg } of fields) {
    if (field === "title") title = msg;
    else if (field.startsWith("memberIds")) {
      const name = nameAt(field, pickedIds, nameOf);
      members.push(name ? `${name} ${msg}` : msg);
    }
  }
  return { title, members: members.join("；") };
}

/** 邀请失败的原因：字段错误里的 userIds.{下标} 换成被邀请人的名字，其他交给 describeError。 */
export function describeInviteError(error: unknown, pickedIds: string[], nameOf: (id: string) => string | undefined): string {
  const fields = fieldErrors(error);
  if (!fields) return describeError(error);
  return (
    fields
      .map(({ field, msg }) => {
        const name = nameAt(field, pickedIds, nameOf);
        return name ? `${name} ${msg}` : msg;
      })
      .join("；") || describeError(error)
  );
}

export type MemberAction = "admin" | "unadmin" | "mute" | "unmute" | "remove" | "transfer";

/** body 为空的是移出群聊（走删除接口）；confirm 有值的操作需要二次确认。 */
export const MEMBER_ACTIONS: Record<MemberAction, { label: string; body?: MemberUpdate; confirm?: (name: string) => string }> = {
  admin: { label: "设为管理员", body: { role: "admin" } },
  unadmin: { label: "取消管理员", body: { role: "member" } },
  mute: { label: "禁言", body: { muted: true } },
  unmute: { label: "解除禁言", body: { muted: false } },
  remove: { label: "移出群聊", confirm: name => `确定把 ${name} 移出群聊？` },
  transfer: { label: "转让群主", body: { role: "owner" }, confirm: name => `确定把群主转让给 ${name}？转让后你将成为普通成员。` },
};

/** 菜单里显示哪些操作：与服务端的权限表一致（P2-03 1.1 节），最终以服务端的判断为准。 */
export function memberActions(member: ConversationMember, myId: string, myRole: ConversationMember["role"] | null): MemberAction[] {
  if (member.id === myId || !myRole || myRole === "member") return [];
  // AI 助手只能是普通成员：可以禁言、移出，不能设为管理员或群主（docs/design/P3-06 第 2 节）。
  if (member.isBot) return [member.muted ? "unmute" : "mute", "remove"];
  const list: MemberAction[] = [];
  if (myRole === "owner") list.push(member.role === "admin" ? "unadmin" : "admin");
  if (member.role === "member") list.push(member.muted ? "unmute" : "mute");
  if (myRole === "owner" || member.role === "member") list.push("remove");
  if (myRole === "owner") list.push("transfer");
  return list;
}
