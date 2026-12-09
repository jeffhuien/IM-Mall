import { describe, expect, it } from "vitest";
import { FILE_MAX_BYTES, IMAGE_MAX_BYTES, checkPicked, formatFileSize, imageSize } from "../src/attachments";

const MB = 1024 * 1024;
const image = (extra = {}) => ({ kind: "image" as const, name: "a.jpg", mimeType: "image/jpeg", size: 1000, ...extra });
const file = (extra = {}) => ({ kind: "file" as const, name: "a.pdf", mimeType: "application/pdf", size: 1000, ...extra });

describe("checkPicked（类型与大小，文案与 Web 端相同）", () => {
  it("jpeg、png、webp、gif 图片和普通文件通过", () => {
    for (const mimeType of ["image/jpeg", "image/png", "image/webp", "image/gif"]) expect(checkPicked(image({ mimeType }))).toBeNull();
    expect(checkPicked(file())).toBeNull();
  });

  it("图片超过 10 MB 不通过，正好 10 MB 通过", () => {
    expect(checkPicked(image({ size: IMAGE_MAX_BYTES + 1 }))).toBe("“a.jpg”超过 10 MB");
    expect(checkPicked(image({ size: IMAGE_MAX_BYTES }))).toBeNull();
  });

  it("文件超过 20 MB 不通过，正好 20 MB 通过", () => {
    expect(checkPicked(file({ size: FILE_MAX_BYTES + 1 }))).toBe("“a.pdf”超过 20 MB");
    expect(checkPicked(file({ size: FILE_MAX_BYTES }))).toBeNull();
  });

  it("图片不是支持的格式（如 SVG、HEIC、没有类型）不通过；同样的类型作为文件发送可以", () => {
    expect(checkPicked(image({ mimeType: "image/svg+xml" }))).toBe("“a.jpg”不是支持的图片格式（JPEG、PNG、WebP、GIF）");
    expect(checkPicked(image({ mimeType: "" }))).toContain("不是支持的图片格式");
    expect(checkPicked(file({ mimeType: "image/svg+xml" }))).toBeNull();
  });

  it("空文件不通过", () => {
    expect(checkPicked(file({ size: 0 }))).toBe("“a.pdf”是空文件，不能发送");
  });
});

describe("imageSize", () => {
  it("最长边不超过 240，保持比例；小图不放大；没有宽高时按 240 见方", () => {
    expect(imageSize({ width: 960, height: 480 })).toEqual({ width: 240, height: 120 });
    expect(imageSize({ width: 100, height: 300 })).toEqual({ width: 80, height: 240 });
    expect(imageSize({ width: 100, height: 50 })).toEqual({ width: 100, height: 50 });
    expect(imageSize({ width: null, height: null })).toEqual({ width: 240, height: 240 });
  });
});

describe("formatFileSize", () => {
  it("B、KB、MB、GB 保留一位小数", () => {
    expect(formatFileSize(512)).toBe("512 B");
    expect(formatFileSize(1536)).toBe("1.5 KB");
    expect(formatFileSize(3 * MB)).toBe("3.0 MB");
    expect(formatFileSize(1024 * MB)).toBe("1.0 GB");
  });
});
