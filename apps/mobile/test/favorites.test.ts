import type { Favorite, FavoriteSummary } from "@im-mall/api-client";
import { describe, expect, it } from "vitest";
import { canCopy, countOf, safeUrl, savedAtOf, typeLabel } from "../src/favorites";

const favorite = (extra: Partial<Favorite>) => ({ type: "text", recalled: false, ...extra }) as Favorite;

describe("收藏的纯函数", () => {
  it("分类数量：“全部”取总数，没有列出的类型为 0，汇总未加载时都是 0", () => {
    const summary = { total: 3, types: [{ type: "text", count: 3 }] } as FavoriteSummary;
    expect([countOf(summary, "all"), countOf(summary, "text"), countOf(summary, "image")]).toEqual([3, 3, 0]);
    expect([countOf(null, "all"), countOf(null, "text")]).toEqual([0, 0]);
    expect(typeLabel("link")).toBe("链接");
  });

  it("文字、链接、笔记可以复制；图片、文件和原消息已撤回的不行", () => {
    for (const type of ["text", "link", "note"] as const) expect(canCopy(favorite({ type }))).toBe(true);
    for (const type of ["image", "file"] as const) expect(canCopy(favorite({ type }))).toBe(false);
    expect(canCopy(favorite({ recalled: true }))).toBe(false);
  });

  it("链接只允许 http、https", () => {
    expect(safeUrl("https://example.com/a")).toBe("https://example.com/a");
    expect(safeUrl("HTTP://example.com")).toBe("HTTP://example.com");
    expect(safeUrl("javascript:alert(1)")).toBeNull();
    expect(safeUrl("file:///etc/passwd")).toBeNull();
    expect(safeUrl(null)).toBeNull();
  });

  it("收藏时间显示日期和时分", () => {
    expect(savedAtOf(favorite({ createdAt: new Date(2020, 0, 2, 9, 5).toISOString() }))).toBe("2020年1月2日 09:05");
  });
});
