// 对应 apps/web/test 中 @提及 相关的纯函数测试。
import { describe, expect, it } from "vitest";
import { MENTIONS_MAX, mentionCandidates, mentionQuery, mentionSegments, mentionedIds } from "../src/mentions";

const bo = { id: "u-bo", name: "Bo" };
const bob = { id: "u-bob", name: "Bob" };
const ai = { id: "u-ai", name: "AI 助手" };

describe("mentionSegments", () => {
  it("长名字优先：@Bob 不会被 @Bo 抢先匹配", () => {
    expect(mentionSegments("@Bob 你好", [bo, bob])).toEqual([
      { text: "@Bob", target: bob },
      { text: " 你好", target: null },
    ]);
  });

  it("多个提及、名字里有空格和特殊字符", () => {
    const special = { id: "u-s", name: "a.b(c)" };
    expect(mentionSegments("@AI 助手 请 @a.b(c) 看看", [ai, special]).map(s => s.target?.id ?? null)).toEqual(["u-ai", null, "u-s", null]);
  });

  it("正文里没有对应文字、或“@”不属于任何成员：整段是普通文字", () => {
    expect(mentionSegments("a@b.com 与 @Carl", [bob])).toEqual([{ text: "a@b.com 与 @Carl", target: null }]);
    expect(mentionSegments("", [bob])).toEqual([]);
  });
});

describe("mentionedIds", () => {
  it("正文中出现“@昵称”的成员，去重；删掉文字后不再提及", () => {
    expect(mentionedIds("@Bob @Bob 下午好", [bo, bob])).toEqual(["u-bob"]);
    expect(mentionedIds("下午好", [bo, bob])).toEqual([]);
  });

  it("手打的“@昵称”同样算提及；最多 20 个", () => {
    expect(mentionedIds("@Bo", [bo])).toEqual(["u-bo"]);
    const many = Array.from({ length: 25 }, (_, i) => ({ id: `u${i}`, name: `n${String(i).padStart(2, "0")}` }));
    const content = many.map(m => `@${m.name}`).join(" ");
    expect(mentionedIds(content, many)).toHaveLength(MENTIONS_MAX);
  });
});

describe("mentionQuery", () => {
  it("光标前正在输入的“@关键词”", () => {
    expect(mentionQuery("@", 1)).toEqual({ start: 0, query: "" });
    expect(mentionQuery("你好 @Bo", 6)).toEqual({ start: 3, query: "Bo" });
    expect(mentionQuery("@Bob 你好", 3)).toEqual({ start: 0, query: "Bo" }); // 只看光标之前
  });

  it("光标前没有“@”、“@”到光标之间有空白、关键词超过 20 个字符：不是提及", () => {
    expect(mentionQuery("你好", 2)).toBeNull();
    expect(mentionQuery("@Bob 你好", 6)).toBeNull();
    expect(mentionQuery("@a\nb", 4)).toBeNull();
    expect(mentionQuery(`@${"a".repeat(21)}`, 22)).toBeNull();
  });
});

describe("mentionCandidates", () => {
  const members = [
    { id: "me", displayName: "我", username: "me" },
    { id: "u2", displayName: "Zed", username: "zed" },
    { id: "u3", displayName: "Alice", username: "bob_a" },
    { id: "u4", displayName: "Bob", username: "bobby" },
  ];

  it("不含自己，按昵称排序", () => {
    expect(mentionCandidates(members, "me", "").map(m => m.id)).toEqual(["u3", "u4", "u2"]);
  });

  it("关键词匹配昵称或用户名，不区分大小写", () => {
    expect(mentionCandidates(members, "me", "BOB").map(m => m.id)).toEqual(["u3", "u4"]);
    expect(mentionCandidates(members, "me", "zz")).toEqual([]);
  });
});
