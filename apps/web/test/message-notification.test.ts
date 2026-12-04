import type { ConversationSummary, CurrentUser, Message } from "@im-mall/api-client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "../src/stores/auth";
import { useConversationsStore } from "../src/stores/conversations";
import { useSocketStore } from "../src/stores/socket";

// 新消息交给 platform 弹系统通知（桌面端，IMMALL-4）。这里只验证交给 platform 的内容。
const { showMessageNotification, handlers } = vi.hoisted(() => ({
  showMessageNotification: vi.fn(),
  handlers: new Map<string, (data: unknown) => void>(),
}));

vi.mock("~/platform", () => ({ realtimeEndpoint: { url: "http://api.test", path: "/api/socket.io" }, showMessageNotification }));
vi.mock("socket.io-client", () => ({
  io: () => ({ on: (event: string, handler: (data: unknown) => void) => handlers.set(event, handler), connect: () => {}, sendBuffer: [] }),
}));
vi.mock("@im-mall/api-client", async importOriginal => ({
  ...(await importOriginal<typeof import("@im-mall/api-client")>()),
  listConversations: async () => [],
}));

const ME = { id: "u-me", username: "me", displayName: "我", avatarUrl: null, isBot: false };
const BOB = { id: "u-bob", username: "bob", displayName: "Bob", avatarUrl: null, isBot: false };

function message(conversationId: string, sender = BOB, patch: Partial<Message> = {}): Message {
  return { id: "m1", conversationId, seq: 1, sender, clientMessageId: "cm1", type: "text", content: "你好\n在吗", file: null, createdAt: "2026-12-04T00:00:00Z", recall: null, mentions: [], ...patch };
}

function group(id: string, title: string): ConversationSummary {
  return {
    id,
    type: "group",
    title,
    peer: null,
    memberCount: 3,
    lastSeq: 0,
    lastMessage: null,
    lastMessageAt: null,
    createdAt: "2026-12-01T00:00:00Z",
    canSend: true,
    unreadCount: 0,
    myRole: "member",
    mentionedMe: false,
  } as ConversationSummary;
}

function receive(m: Message) {
  handlers.get("message.created")?.(m);
}

beforeEach(() => {
  showMessageNotification.mockReset();
  handlers.clear();
  useAuthStore().user = { ...ME, email: null } as CurrentUser;
  useSocketStore().connect();
});

describe("新消息的系统通知", () => {
  it("私聊：标题是发送者，正文是消息摘要", () => {
    receive(message("c-direct"));
    expect(showMessageNotification).toHaveBeenCalledWith({ conversationId: "c-direct", title: "Bob", body: "你好 在吗" });
  });

  it("群聊：标题是群名，正文带上发送者；图片显示占位文字", () => {
    useConversationsStore().added(group("c-group", "项目群"));
    receive(message("c-group", BOB, { type: "image", content: "" }));
    expect(showMessageNotification).toHaveBeenCalledWith({ conversationId: "c-group", title: "项目群", body: "Bob：[图片]" });
  });

  it("自己（在别的设备上）发的消息不弹通知", () => {
    receive(message("c-direct", ME));
    expect(showMessageNotification).not.toHaveBeenCalled();
  });
});
