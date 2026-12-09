import type { FriendRequest, UserSearchResult } from "@im-mall/api-client";
import { describe, expect, it } from "vitest";
import { type RequestRow, otherOf, relationOf, sortRequests, statusOf } from "../src/friendRequests";

const brief = (id: string) => ({ id, username: id, displayName: id, avatarUrl: null, isBot: false });
const row = (dir: RequestRow["dir"], status: FriendRequest["status"], createdAt = "2026-01-01T00:00:00Z"): RequestRow => ({
  dir,
  request: { id: `${dir}-${createdAt}`, requester: brief(dir === "received" ? "other" : "me"), addressee: brief(dir === "received" ? "me" : "other"), message: "", status, createdAt, handledAt: null },
});

describe("statusOf（与 Web 端相同的文案）", () => {
  it("待处理：等待验证；已同意：已同意", () => {
    expect(statusOf(row("sent", "pending"))).toEqual({ label: "等待验证" });
    expect(statusOf(row("sent", "accepted"))).toEqual({ label: "已同意" });
    expect(statusOf(row("received", "accepted"))).toEqual({ label: "已同意" });
  });

  it("被拒绝：收到的显示“已拒绝”，发出的显示“对方已拒绝”，都是红色", () => {
    expect(statusOf(row("received", "rejected"))).toEqual({ label: "已拒绝", danger: true });
    expect(statusOf(row("sent", "rejected"))).toEqual({ label: "对方已拒绝", danger: true });
  });
});

describe("sortRequests", () => {
  it("收到的和发出的合在一起，按时间从新到旧，不改原数组", () => {
    const rows = [row("received", "pending", "2026-01-01T00:00:00Z"), row("sent", "pending", "2026-03-01T00:00:00Z"), row("received", "pending", "2026-02-01T00:00:00Z")];
    expect(sortRequests(rows).map(item => item.request.createdAt)).toEqual(["2026-03-01T00:00:00Z", "2026-02-01T00:00:00Z", "2026-01-01T00:00:00Z"]);
    expect(rows[0]!.request.createdAt).toBe("2026-01-01T00:00:00Z");
  });
});

describe("otherOf", () => {
  it("收到的是申请人，发出的是对方", () => {
    expect(otherOf(row("received", "pending")).id).toBe("other");
    expect(otherOf(row("sent", "pending")).id).toBe("other");
  });
});

describe("relationOf", () => {
  const user = (relation: UserSearchResult["relation"]): UserSearchResult => ({ ...brief("u1"), relation, pendingRequestId: relation === "request_received" ? "r1" : null });
  const none = new Set<string>();

  it("按服务端关系：好友、已申请、对方申请了我、无关系", () => {
    expect(relationOf(user("friend"), none, {})).toBe("friend");
    expect(relationOf(user("request_sent"), none, {})).toBe("sent");
    expect(relationOf(user("request_received"), none, {})).toBe("incoming");
    expect(relationOf(user("none"), none, {})).toBe("none");
  });

  it("好友列表里有这个人：已是好友，优先于服务端关系和本页的操作结果", () => {
    expect(relationOf(user("none"), new Set(["u1"]), { u1: "sent" })).toBe("friend");
  });

  it("本页刚操作过：以操作结果为准", () => {
    expect(relationOf(user("none"), none, { u1: "sent" })).toBe("sent");
    expect(relationOf(user("request_received"), none, { u1: "friend" })).toBe("friend");
  });
});
