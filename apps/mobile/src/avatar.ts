// 换头像：选图或拍照、裁成正方形、上传。对应 apps/web/src/pages/profile.vue 的 onPickAvatar、toAvatarFile、uploadAvatar
// （docs/design/P2-01 4.2 节）。
import * as api from "@im-mall/api-client";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";

const AVATAR_SIDE = 512;
const AVATAR_SOURCE_TYPES = ["image/jpeg", "image/png", "image/webp"];

export type AvatarPick = {
  /** 处理好的本地图片；取消或失败时为 null。 */
  uri: string | null;
  /** 图片不能用时的提示。 */
  error: string;
  /** 相机权限被拒绝：界面提示用户去系统设置开启。 */
  permissionDenied: boolean;
};

const NOTHING: AvatarPick = { uri: null, error: "", permissionDenied: false };

/** 居中裁成正方形，边长不超过 512px，存为 WebP。512px 的图片不会超过服务端的 2 MB 上限。 */
async function toSquare(uri: string): Promise<string> {
  const context = ImageManipulator.manipulate(uri);
  // 按解码后的实际宽高计算：带旋转信息的照片，选择器给出的宽高可能是反的。
  const source = await context.renderAsync();
  const side = Math.min(source.width, source.height);
  context.crop({ originX: Math.floor((source.width - side) / 2), originY: Math.floor((source.height - side) / 2), width: side, height: side });
  if (side > AVATAR_SIDE) context.resize({ width: AVATAR_SIDE, height: AVATAR_SIDE });
  const image = await context.renderAsync();
  return (await image.saveAsync({ format: SaveFormat.WEBP, compress: 0.9 })).uri;
}

/** 从相册选一张或拍一张，返回裁好的图片。相机权限被拒绝时不打开相机。 */
export async function pickAvatar(source: "library" | "camera"): Promise<AvatarPick> {
  if (source === "camera" && !(await ImagePicker.requestCameraPermissionsAsync()).granted) return { ...NOTHING, permissionDenied: true };
  const launch = source === "camera" ? ImagePicker.launchCameraAsync : ImagePicker.launchImageLibraryAsync;
  const result = await launch({ mediaTypes: ["images"] });
  const asset = result.canceled ? undefined : result.assets[0];
  if (!asset) return NOTHING;
  if (!AVATAR_SOURCE_TYPES.includes(asset.mimeType ?? "")) return { ...NOTHING, error: "头像只支持 JPEG、PNG、WebP 图片" };
  try {
    return { ...NOTHING, uri: await toSquare(asset.uri) };
  } catch {
    return { ...NOTHING, error: "无法识别这张图片" };
  }
}

/** 申请上传并直传对象存储，返回 fileId。 */
export async function uploadAvatar(uri: string): Promise<string> {
  const blob = await (await fetch(uri)).blob();
  const ticket = await api.createUpload({ purpose: "avatar", fileName: "avatar.webp", contentType: "image/webp", size: blob.size });
  await api.uploadToStorage(ticket.upload, blob);
  return ticket.fileId;
}
