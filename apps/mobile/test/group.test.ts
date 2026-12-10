import { ApiError, ErrorCode } from "@im-mall/api-client";
import { describe, expect, it } from "vitest";
import { GROUP_TITLE_MAX, createGroupFieldErrors, defaultGroupName, describeInviteError, finalGroupName, matchesKeyword, titleLength } from "../src/group";

const invalid = (fields: { field: string; msg: string }[]) => new ApiError(422, ErrorCode.VALIDATION_FAILED, "参数错误", { fields });
const names: Record<string, string> = { a: "Alice", b: "Bob" };
const nameOf = (id: string) => names[id];

describe("defaultGroupName（不填群名时按成员名生成）", () => {
  it("自己加已选好友，用顿号连接", () => {
    expect(defaultGroupName("我", ["Alice", "Bob"])).toBe("我、Alice、Bob");
  });
  it("超过 3 个人只列前 3 个，后面加“等”", () => {
    expect(defaultGroupName("我", ["Alice", "Bob", "Carol"])).toBe("我、Alice、Bob等");
  });
  it("没选好友（只有自己）时为空，要求用户自己填群名", () => {
    expect(defaultGroupName("我", [])).toBe("");
  });
});

describe("finalGroupName / titleLength", () => {
  it("填了群名用填的（去首尾空白），没填用默认群名", () => {
    expect(finalGroupName("  项目组 ", "我、Alice")).toBe("项目组");
    expect(finalGroupName("   ", "我、Alice")).toBe("我、Alice");
  });
  it("超过上限按码点截断，表情符号不被截坏", () => {
    expect(finalGroupName("😀".repeat(40), "")).toBe("😀".repeat(GROUP_TITLE_MAX));
  });
  it("字数按码点计，去除首尾空白", () => {
    expect(titleLength("  😀😀  ")).toBe(2);
    expect(titleLength("   ")).toBe(0);
  });
});

describe("matchesKeyword", () => {
  const alice = { displayName: "Alice Wang", username: "alice01" };
  it("不区分大小写匹配展示名，用户名按小写匹配；空关键词全部匹配", () => {
    expect(matchesKeyword(alice, "")).toBe(true);
    expect(matchesKeyword(alice, "  ")).toBe(true);
    expect(matchesKeyword(alice, "ALICE")).toBe(true);
    expect(matchesKeyword(alice, "ice01")).toBe(true);
    expect(matchesKeyword(alice, "bob")).toBe(false);
  });
});

describe("createGroupFieldErrors", () => {
  it("title 的错误标在群名上，memberIds.{下标} 换成对应好友的名字", () => {
    const error = invalid([
      { field: "title", msg: "群名过长" },
      { field: "memberIds.1", msg: "不是你的好友" },
    ]);
    expect(createGroupFieldErrors(error, ["a", "b"], nameOf)).toEqual({ title: "群名过长", members: "Bob 不是你的好友" });
  });
  it("不是字段错误（或没有字段）时返回 null，交给通用提示", () => {
    expect(createGroupFieldErrors(new ApiError(500, ErrorCode.INTERNAL_ERROR, "出错了"), [], nameOf)).toBeNull();
    expect(createGroupFieldErrors(invalid([]), [], nameOf)).toBeNull();
    expect(createGroupFieldErrors(new Error("断网"), [], nameOf)).toBeNull();
  });
});

describe("describeInviteError", () => {
  it("userIds.{下标} 换成被邀请人的名字，多条用分号连接", () => {
    const error = invalid([
      { field: "userIds.0", msg: "不是你的好友" },
      { field: "userIds.1", msg: "已被停用" },
    ]);
    expect(describeInviteError(error, ["a", "b"], nameOf)).toBe("Alice 不是你的好友；Bob 已被停用");
  });
  it("其他错误显示服务端的提示；断网显示通用文案", () => {
    expect(describeInviteError(new ApiError(403, ErrorCode.FORBIDDEN, "无权限"), [], nameOf)).toBe("无权限");
    expect(describeInviteError(new Error("x"), [], nameOf)).toBe("无法连接服务器，请稍后重试");
  });
});
