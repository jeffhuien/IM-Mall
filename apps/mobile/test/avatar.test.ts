import { beforeEach, describe, expect, it, vi } from "vitest";

// 选图、裁剪是原生模块：记录裁剪和缩放的参数。source 是解码后的原图尺寸。
const image = vi.hoisted(() => {
  const context = { renderAsync: vi.fn(), crop: vi.fn(), resize: vi.fn() };
  return {
    context,
    manipulate: vi.fn(() => context),
    saveAsync: vi.fn(),
    launchImageLibraryAsync: vi.fn(),
    launchCameraAsync: vi.fn(),
    requestCameraPermissionsAsync: vi.fn(),
  };
});
vi.mock("expo-image-manipulator", () => ({ ImageManipulator: { manipulate: image.manipulate }, SaveFormat: { WEBP: "webp" } }));
vi.mock("expo-image-picker", () => ({
  launchImageLibraryAsync: image.launchImageLibraryAsync,
  launchCameraAsync: image.launchCameraAsync,
  requestCameraPermissionsAsync: image.requestCameraPermissionsAsync,
}));

import { pickAvatar } from "../src/avatar";

const picked = (mimeType: string | undefined = "image/jpeg") => ({ canceled: false, assets: [{ uri: "file:///photo.jpg", mimeType }] });
const decodedAs = (width: number, height: number) => image.context.renderAsync.mockResolvedValue({ width, height, saveAsync: image.saveAsync });

beforeEach(() => {
  vi.clearAllMocks();
  image.launchImageLibraryAsync.mockResolvedValue(picked());
  image.launchCameraAsync.mockResolvedValue(picked());
  image.requestCameraPermissionsAsync.mockResolvedValue({ granted: true });
  image.saveAsync.mockResolvedValue({ uri: "file:///avatar.webp" });
  decodedAs(4000, 3000);
});

describe("pickAvatar：居中裁成正方形，边长不超过 512", () => {
  it("横向照片裁掉左右两边，缩到 512，存为 WebP", async () => {
    expect(await pickAvatar("library")).toEqual({ uri: "file:///avatar.webp", error: "", permissionDenied: false });
    expect(image.manipulate).toHaveBeenCalledWith("file:///photo.jpg");
    expect(image.context.crop).toHaveBeenCalledWith({ originX: 500, originY: 0, width: 3000, height: 3000 });
    expect(image.context.resize).toHaveBeenCalledWith({ width: 512, height: 512 });
    expect(image.saveAsync).toHaveBeenCalledWith({ format: "webp", compress: 0.9 });
  });

  it("纵向照片裁掉上下两边", async () => {
    decodedAs(1080, 1921);
    await pickAvatar("library");
    expect(image.context.crop).toHaveBeenCalledWith({ originX: 0, originY: 420, width: 1080, height: 1080 });
  });

  it("短边不到 512 的小图只裁剪、不放大", async () => {
    decodedAs(300, 200);
    await pickAvatar("library");
    expect(image.context.crop).toHaveBeenCalledWith({ originX: 50, originY: 0, width: 200, height: 200 });
    expect(image.context.resize).not.toHaveBeenCalled();
  });

  it("拍照走相机，同样裁剪", async () => {
    expect((await pickAvatar("camera")).uri).toBe("file:///avatar.webp");
    expect(image.launchCameraAsync).toHaveBeenCalledWith({ mediaTypes: ["images"] });
    expect(image.launchImageLibraryAsync).not.toHaveBeenCalled();
    expect(image.context.crop).toHaveBeenCalled();
  });

  it("相机权限被拒绝时不打开相机", async () => {
    image.requestCameraPermissionsAsync.mockResolvedValue({ granted: false });
    expect(await pickAvatar("camera")).toEqual({ uri: null, error: "", permissionDenied: true });
    expect(image.launchCameraAsync).not.toHaveBeenCalled();
  });

  it("取消选择什么都不做", async () => {
    image.launchImageLibraryAsync.mockResolvedValue({ canceled: true, assets: null });
    expect(await pickAvatar("library")).toEqual({ uri: null, error: "", permissionDenied: false });
    expect(image.manipulate).not.toHaveBeenCalled();
  });

  it("gif、heic、没有类型的图片不能用", async () => {
    for (const mimeType of ["image/gif", "image/heic", ""]) {
      image.launchImageLibraryAsync.mockResolvedValue(picked(mimeType));
      expect(await pickAvatar("library")).toEqual({ uri: null, error: "头像只支持 JPEG、PNG、WebP 图片", permissionDenied: false });
    }
    expect(image.manipulate).not.toHaveBeenCalled();
  });

  it("图片解码失败时提示无法识别", async () => {
    image.context.renderAsync.mockRejectedValue(new Error("decode"));
    expect(await pickAvatar("library")).toEqual({ uri: null, error: "无法识别这张图片", permissionDenied: false });
  });
});
