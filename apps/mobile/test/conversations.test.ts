import type { ConversationDetail, ConversationMember, ConversationSummary, Message } from "@im-mall/api-client";
import { beforeEach, describe, expect, it, vi } from "vitest";

// expo-secure-store 是原生模块，store 经 platform 间接引用它，测试里换成空实现。
vi.mock("expo-secure-store", () => ({ getItemAsync: async () => null, setItemAsync: async () => {}, deleteItemAsync: async () => {} }));
// 接口换成假的，测试里控制会话列表和会话详情的返回。
vi.mock("@im-mall/api-client", async importOriginal => ({
  ...(await importOriginal<typeof import("@im-mall/api-client")>()),
  listConversations: vi.fn(),
  getConversation: vi.fn(),
  markRead: vi.fn(),
  createGroup: vi.fn(),
  renameGroup: vi.fn(),
  addGroupMembers: vi.fn(),
  removeGroupMember: vi.fn(),
  updateGroupMember: vi.fn(),
}));

import * as api from "@im-mall/api-client";
import { resetAllStores } from "../src/platform";
import { useAuthStore } from "../src/stores/auth";
import { selectTotalUnread, useConversationsStore } from "../src/stores/conversations";

const ME = "me";
const conv = (id: string, extra: Partial<ConversationSummary> = {}): ConversationSummary => ({
  id,
  type: "group",
  title: id,
  peer: null,
  memberCount: 3,
  lastSeq: 1,
  lastMessage: null,
  lastMessageAt: "2026-01-01T00:00:00Z",
  createdAt: "2026-01-01T00:00:00Z",
  canSend: true,
  unreadCount: 0,
  myRole: "member",
  mentionedMe: false,
  ...extra,
});
const message = (conversationId: string, seq: number, extra: Partial<Message> = {}) =>
  ({ id: `m${seq}`, conversationId, seq, sender: { id: "other", displayName: "Bob" }, type: "text", content: "你好", mentions: [], createdAt: "2026-02-01T00:00:00Z", ...extra }) as Message;

const store = () => useConversationsStore.getState();
const ids = () => store().conversations.map(item => item.id);

beforeEach(() => {
  resetAllStores();
  vi.mocked(api.listConversations).mockReset();
  vi.mocked(api.getConversation).mockReset();
  useAuthStore.setState({ status: "authenticated", user: { id: ME } as never });
});

describe("refresh", () => {
  it("加载列表：状态 loading → ready，按最近消息时间排序", async () => {
    vi.mocked(api.listConversations).mockResolvedValue([conv("a"), conv("b", { lastMessageAt: "2026-03-01T00:00:00Z" })]);
    const loading = store().refresh();
    expect(store().status).toBe("loading");
    await loading;
    expect(store().status).toBe("ready");
    expect(ids()).toEqual(["b", "a"]);
  });

  it("并发调用共用一次请求", async () => {
    vi.mocked(api.listConversations).mockResolvedValue([conv("a")]);
    await Promise.all([store().refresh(), store().refresh()]);
    expect(api.listConversations).toHaveBeenCalledTimes(1);
  });

  it("首次加载失败：状态为 error 并抛错；已加载过时失败保持 ready 和旧数据", async () => {
    vi.mocked(api.listConversations).mockRejectedValueOnce(new Error("断网"));
    await expect(store().refresh()).rejects.toThrow("断网");
    expect(store().status).toBe("error");

    vi.mocked(api.listConversations).mockResolvedValueOnce([conv("a")]);
    await store().refresh();
    vi.mocked(api.listConversations).mockRejectedValueOnce(new Error("断网"));
    await expect(store().refresh()).rejects.toThrow();
    expect(store().status).toBe("ready");
    expect(ids()).toEqual(["a"]);
  });

  it("退出登录时还在途中的请求，返回后不写进新账号的列表", async () => {
    const { promise, resolve } = Promise.withResolvers<ConversationSummary[]>();
    vi.mocked(api.listConversations).mockReturnValue(promise);
    const pending = store().refresh();
    resetAllStores();
    resolve([conv("old")]);
    await pending;
    expect(store().conversations).toEqual([]);
    expect(store().status).toBe("idle");
  });
});

describe("receive", () => {
  beforeEach(async () => {
    vi.mocked(api.listConversations).mockResolvedValue([conv("a", { lastSeq: 1 }), conv("b", { lastSeq: 1, lastMessageAt: "2025-12-01T00:00:00Z" })]);
    await store().refresh();
  });

  it("别人发来的消息：更新摘要、未读数加一，并排到最前", () => {
    store().receive(message("b", 2));
    expect(ids()).toEqual(["b", "a"]);
    const b = store().conversations[0]!;
    expect(b).toMatchObject({ unreadCount: 1, lastSeq: 2, lastMessage: { content: "你好", senderName: "Bob" } });
    expect(selectTotalUnread(store())).toBe(1);
  });

  it("图片消息的摘要是“[图片]”", () => {
    store().receive(message("a", 2, { type: "image" }));
    expect(store().conversations[0]!.lastMessage!.content).toBe("[图片]");
  });

  it("提及了我：标记 mentionedMe", () => {
    store().receive(message("a", 2, { mentions: [ME] }));
    expect(store().conversations[0]!.mentionedMe).toBe(true);
  });

  it("自己发的消息：未读清零、清除提及", () => {
    store().receive(message("a", 2, { mentions: [ME] }));
    store().receive(message("a", 3, { sender: { id: ME, displayName: "我" } as Message["sender"] }));
    expect(store().conversations[0]).toMatchObject({ unreadCount: 0, mentionedMe: false, lastSeq: 3 });
  });

  it("重复或更旧的消息（seq 不大于已有的）被忽略", () => {
    store().receive(message("a", 1));
    expect(store().conversations.find(item => item.id === "a")!.unreadCount).toBe(0);
  });

  it("列表里没有这个会话：重新拉取列表", async () => {
    vi.mocked(api.listConversations).mockClear();
    vi.mocked(api.listConversations).mockResolvedValue([conv("new")]);
    store().receive(message("new", 1));
    await vi.waitFor(() => expect(ids()).toEqual(["new"]));
    expect(api.listConversations).toHaveBeenCalledTimes(1);
  });
});

describe("readElsewhere", () => {
  it("按本地的 lastSeq 重新计算未读数，读到最新时清除提及", async () => {
    vi.mocked(api.listConversations).mockResolvedValue([conv("a", { lastSeq: 5, unreadCount: 3, mentionedMe: true })]);
    await store().refresh();

    store().readElsewhere({ conversationId: "a", lastReadSeq: 3, unreadCount: 2 });
    expect(store().conversations[0]).toMatchObject({ unreadCount: 2, mentionedMe: true });

    store().readElsewhere({ conversationId: "a", lastReadSeq: 5, unreadCount: 0 });
    expect(store().conversations[0]).toMatchObject({ unreadCount: 0, mentionedMe: false });
  });
});

describe("added / updated / removed", () => {
  it("added：新群聊加入列表", () => {
    store().added(conv("g1"));
    expect(ids()).toEqual(["g1"]);
  });

  it("updated：重新拉取会话详情并更新列表项", async () => {
    store().added(conv("g1", { title: "旧群名" }));
    vi.mocked(api.getConversation).mockResolvedValue({ ...conv("g1", { title: "新群名" }), creatorId: "x", members: [] });
    store().updated("g1");
    await vi.waitFor(() => expect(store().conversations[0]!.title).toBe("新群名"));
    expect(store().conversations[0]).not.toHaveProperty("members");
  });

  it("removed：被移出的群聊留在列表中，不能发言、未读清零；重新被邀请后恢复", () => {
    store().added(conv("g1", { unreadCount: 4 }));
    store().removed("g1");
    expect(store().conversations[0]).toMatchObject({ canSend: false, unreadCount: 0 });
    expect(store().kickedIds).toEqual(["g1"]);

    store().added(conv("g1"));
    expect(store().kickedIds).toEqual([]);
  });

  it("refresh：被移出的群聊服务端不再返回，仍保留在列表中", async () => {
    store().added(conv("g1"));
    store().removed("g1");
    vi.mocked(api.listConversations).mockResolvedValue([conv("a")]);
    await store().refresh();
    expect(ids().toSorted()).toEqual(["a", "g1"]);
  });
});

const detailOf = (id: string, extra: Partial<ConversationSummary> = {}, members: ConversationMember[] = []): ConversationDetail => ({ ...conv(id, extra), creatorId: ME, members });

describe("群管理（M11）", () => {
  it("createGroup：按群名和成员调用接口，新群加入列表（不带成员），返回详情", async () => {
    vi.mocked(api.createGroup).mockResolvedValue(detailOf("g1", { title: "项目组", lastMessageAt: null }));
    const created = await store().createGroup("项目组", ["u1", "u2"]);
    expect(api.createGroup).toHaveBeenCalledWith("项目组", ["u1", "u2"]);
    expect(created.id).toBe("g1");
    expect(ids()).toEqual(["g1"]);
    expect(store().conversations[0]).not.toHaveProperty("members");
  });

  it("createGroup 失败：抛错交给页面，列表不变", async () => {
    vi.mocked(api.createGroup).mockRejectedValue(new Error("boom"));
    await expect(store().createGroup("项目组", [])).rejects.toThrow("boom");
    expect(ids()).toEqual([]);
  });

  it("renameGroup：列表中的群名更新，并通过 freshDetail 交给群资料页", async () => {
    store().added(conv("g1", { title: "旧名" }));
    const renamed = detailOf("g1", { title: "新名" });
    vi.mocked(api.renameGroup).mockResolvedValue(renamed);
    await store().renameGroup("g1", "新名");
    expect(api.renameGroup).toHaveBeenCalledWith("g1", "新名");
    expect(store().conversations[0]!.title).toBe("新名");
    expect(store().freshDetail).toBe(renamed);
  });

  it("renameGroup 失败（无权限）：群名不变，错误抛给页面", async () => {
    store().added(conv("g1", { title: "旧名" }));
    vi.mocked(api.renameGroup).mockRejectedValue(new api.ApiError(403, api.ErrorCode.FORBIDDEN, "无权限"));
    await expect(store().renameGroup("g1", "新名")).rejects.toThrow("无权限");
    expect(store().conversations[0]!.title).toBe("旧名");
  });

  it("inviteMembers：调用接口后重新拉取群详情，成员数更新；返回新加入的成员", async () => {
    store().added(conv("g1", { memberCount: 2 }));
    const joined = [{ id: "u1" }] as ConversationMember[];
    vi.mocked(api.addGroupMembers).mockResolvedValue(joined);
    const fresh = detailOf("g1", { memberCount: 3 });
    vi.mocked(api.getConversation).mockResolvedValue(fresh);
    expect(await store().inviteMembers("g1", ["u1"])).toBe(joined);
    expect(api.addGroupMembers).toHaveBeenCalledWith("g1", ["u1"]);
    expect(store().conversations[0]!.memberCount).toBe(3);
    expect(store().freshDetail).toBe(fresh);
  });

  it("inviteMembers：邀请成功但重新拉取失败，不抛错", async () => {
    vi.mocked(api.addGroupMembers).mockResolvedValue([]);
    vi.mocked(api.getConversation).mockRejectedValue(new Error("断网"));
    await expect(store().inviteMembers("g1", ["u1"])).resolves.toEqual([]);
  });

  it("conversation.updated：重新拉取后更新列表，并刷新 freshDetail", async () => {
    store().added(conv("g1"));
    const fresh = detailOf("g1", { memberCount: 5 });
    vi.mocked(api.getConversation).mockResolvedValue(fresh);
    store().updated("g1");
    await vi.waitFor(() => expect(store().freshDetail).toBe(fresh));
    expect(store().conversations[0]!.memberCount).toBe(5);
  });

  it("leaveGroup：以自己的 ID 调用移除接口，成功后群从列表中消失（不算被移出）", async () => {
    store().added(conv("g1"));
    store().added(conv("g2"));
    vi.mocked(api.removeGroupMember).mockResolvedValue(null);
    await store().leaveGroup("g1");
    expect(api.removeGroupMember).toHaveBeenCalledWith("g1", ME);
    expect(ids()).toEqual(["g2"]);
    expect(store().kickedIds).toEqual([]);
  });

  it("leaveGroup：退出请求返回前 conversation.removed 先到，也只是退出，不留在列表中只读", async () => {
    store().added(conv("g1"));
    let finish: (value: null) => void = () => {};
    vi.mocked(api.removeGroupMember).mockReturnValue(new Promise(resolve => (finish = resolve)));
    const leaving = store().leaveGroup("g1");
    store().removed("g1");
    expect(ids()).toEqual([]);
    finish(null);
    await leaving;
    expect(store().kickedIds).toEqual([]);
  });

  it("leaveGroup 失败（群主 409000）：群仍在列表中，错误抛给页面；之后收到 removed 仍算被移出", async () => {
    store().added(conv("g1", { myRole: "owner" }));
    vi.mocked(api.removeGroupMember).mockRejectedValue(new api.ApiError(409, api.ErrorCode.CONFLICT, "群主需先转让"));
    await expect(store().leaveGroup("g1")).rejects.toThrow("群主需先转让");
    expect(ids()).toEqual(["g1"]);
    store().removed("g1");
    expect(store().kickedIds).toEqual(["g1"]);
  });

  it("被别人移出（没有在退出）：留在列表中只读", () => {
    store().added(conv("g1"));
    store().removed("g1");
    expect(ids()).toEqual(["g1"]);
    expect(store().kickedIds).toEqual(["g1"]);
  });
});

describe("退出登录", () => {
  it("重置后列表为空，回到初始状态", async () => {
    vi.mocked(api.listConversations).mockResolvedValue([conv("a")]);
    await store().refresh();
    resetAllStores();
    expect(store()).toMatchObject({ status: "idle", conversations: [], kickedIds: [] });
  });
});

describe("markRead", () => {
  it("清掉本地的未读与“[有人@我]”，并上报已读到最新一条", async () => {
    vi.mocked(api.markRead)
      .mockReset()
      .mockResolvedValue(undefined as never);
    store().added(conv("a", { unreadCount: 3, mentionedMe: true, lastSeq: 9 }));
    store().markRead("a");
    expect(store().conversations[0]).toMatchObject({ unreadCount: 0, mentionedMe: false });
    expect(api.markRead).toHaveBeenCalledWith("a", 9);
  });

  it("没有未读、被移出的群聊不上报；上报失败不抛错", async () => {
    vi.mocked(api.markRead).mockReset().mockRejectedValue(new Error("断网"));
    store().added(conv("a", { unreadCount: 0 }));
    store().markRead("a");
    expect(api.markRead).not.toHaveBeenCalled();

    store().added(conv("b", { unreadCount: 2 }));
    store().markRead("b");
    await Promise.resolve();
    expect(store().conversations.find(item => item.id === "b")!.unreadCount).toBe(0);

    store().added(conv("c", { unreadCount: 2 }));
    store().removed("c"); // 被移出时本地未读已清零，不再上报
    vi.mocked(api.markRead).mockClear();
    store().markRead("c");
    expect(api.markRead).not.toHaveBeenCalled();
  });
});

describe("setCanSend", () => {
  it("修改会话的 canSend；会话不存在时忽略", () => {
    store().added(conv("a"));
    store().setCanSend("a", false);
    expect(store().conversations[0]!.canSend).toBe(false);
    store().setCanSend("nope", false);
    expect(ids()).toEqual(["a"]);
  });
});

describe("applyRecall", () => {
  const recalled = (seq: number, extra: Partial<Message> = {}) =>
    message("a", seq, { content: "", mentions: [], recall: { by: { id: "other", displayName: "Bob" }, at: "2026-02-01T00:01:00Z" }, ...extra } as Partial<Message>);

  it("撤回的是最近一条：摘要改为撤回形态，未读数不变；不是最近一条时不改摘要", async () => {
    const lastMessage = { seq: 5, senderId: "other", senderName: "Bob", type: "text" as const, content: "你好", createdAt: "2026-02-01T00:00:00Z", recalledBy: null, recalledByName: null };
    vi.mocked(api.listConversations).mockResolvedValue([conv("a", { lastSeq: 5, unreadCount: 2, lastMessage })]);
    await store().refresh();

    store().applyRecall(recalled(4));
    expect(store().conversations[0]!.lastMessage).toMatchObject({ content: "你好", recalledBy: null });

    store().applyRecall(recalled(5));
    expect(store().conversations[0]).toMatchObject({ unreadCount: 2, lastMessage: { content: "", recalledBy: "other", recalledByName: "Bob" } });
  });

  it("撤回的是未读消息、且正显示“[有人@我]”：重新获取摘要，以服务端为准", async () => {
    vi.mocked(api.listConversations).mockResolvedValue([conv("a", { lastSeq: 5, unreadCount: 2, mentionedMe: true })]);
    await store().refresh();
    vi.mocked(api.getConversation).mockResolvedValue({ ...conv("a"), mentionedMe: false } as never);

    store().applyRecall(recalled(4));
    await vi.waitFor(() => expect(store().conversations[0]!.mentionedMe).toBe(false));
    expect(api.getConversation).toHaveBeenCalledWith("a");
  });

  it("撤回的是已读消息、或没有显示“[有人@我]”：不请求", async () => {
    vi.mocked(api.listConversations).mockResolvedValue([conv("a", { lastSeq: 5, unreadCount: 1, mentionedMe: true }), conv("b", { lastSeq: 5, unreadCount: 1 })]);
    await store().refresh();

    store().applyRecall(recalled(3)); // seq 3 <= lastSeq - unreadCount，已读
    store().applyRecall({ ...recalled(5), conversationId: "b" });
    expect(api.getConversation).not.toHaveBeenCalled();
  });

  it("重新获取失败时忽略，保持原样；会话不在列表里时什么也不做", async () => {
    vi.mocked(api.listConversations).mockResolvedValue([conv("a", { lastSeq: 5, unreadCount: 2, mentionedMe: true })]);
    await store().refresh();
    vi.mocked(api.getConversation).mockRejectedValue(new Error("网络异常"));

    store().applyRecall(recalled(5));
    await Promise.resolve();
    expect(store().conversations[0]!.mentionedMe).toBe(true);
    expect(() => store().applyRecall({ ...recalled(5), conversationId: "zzz" })).not.toThrow();
  });
});

describe("updateMember / removeMember（群管理）", () => {
  const fresh = { ...conv("g1", { memberCount: 2 }), creatorId: ME, members: [] } as ConversationDetail;

  beforeEach(() => {
    useConversationsStore.setState({ status: "ready", conversations: [conv("g1")] });
    vi.mocked(api.updateGroupMember)
      .mockReset()
      .mockResolvedValue(null as never);
    vi.mocked(api.removeGroupMember).mockReset().mockResolvedValue(null);
    vi.mocked(api.getConversation).mockResolvedValue(fresh);
  });

  it("updateMember：按参数调用接口，然后重新拉取群详情", async () => {
    await store().updateMember("g1", "u1", { muted: true });
    expect(api.updateGroupMember).toHaveBeenCalledWith("g1", "u1", { muted: true });
    expect(store().freshDetail).toBe(fresh);
  });

  it("removeMember：调用接口并重新拉取；群仍在我的列表中，不算我退出或被移出", async () => {
    await store().removeMember("g1", "u1");
    expect(api.removeGroupMember).toHaveBeenCalledWith("g1", "u1");
    expect(store().conversations[0]!.memberCount).toBe(2);
    expect(store().kickedIds).toEqual([]);
  });

  it("接口失败：错误抛给页面，不重新拉取", async () => {
    vi.mocked(api.updateGroupMember).mockRejectedValue(new Error("没有权限"));
    await expect(store().updateMember("g1", "u1", { role: "admin" })).rejects.toThrow("没有权限");
    expect(api.getConversation).not.toHaveBeenCalled();
  });

  it("操作成功但重新拉取失败：不当作操作失败（之后由实时事件补上）", async () => {
    vi.mocked(api.getConversation).mockRejectedValue(new Error("network"));
    await expect(store().removeMember("g1", "u1")).resolves.toBeUndefined();
  });
});
