import type { Friend } from "@im-mall/api-client";
import { describe, expect, it } from "vitest";
import { groupFriends, letterOf } from "../src/contactGroups";

const friend = (id: string, displayName: string): Friend => ({ id, username: id, displayName, avatarUrl: null, isBot: false, friendSince: "2026-01-01T00:00:00Z", online: false });

describe("letterOf", () => {
  it("英文取首字母（大写），中文取拼音首字母", () => {
    expect(letterOf("alice")).toBe("A");
    expect(letterOf("张三")).toBe("Z");
    expect(letterOf("李四")).toBe("L");
    expect(letterOf("  欧阳")).toBe("O");
  });

  it("数字、符号、表情、空名字归到 #", () => {
    expect(letterOf("123")).toBe("#");
    expect(letterOf("_x")).toBe("#");
    expect(letterOf("😀")).toBe("#");
    expect(letterOf("")).toBe("#");
  });
});

describe("groupFriends", () => {
  it("按字母从 A 到 Z 分组，# 排最后，组内按名字排", () => {
    const sections = groupFriends([friend("1", "王五"), friend("2", "Bob"), friend("3", "123"), friend("4", "alice"), friend("5", "Anna"), friend("6", "万里")]);
    expect(sections.map(section => section.letter)).toEqual(["A", "B", "W", "#"]);
    expect(sections[0]?.friends.map(item => item.displayName)).toEqual(["alice", "Anna"]);
    expect(sections[2]?.friends.map(item => item.displayName)).toEqual(["王五", "万里"]);
  });

  it("没有好友：没有分组", () => {
    expect(groupFriends([])).toEqual([]);
  });
});
