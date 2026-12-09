// 选择要发送的图片和文件：相册、相机（expo-image-picker）、文件（expo-document-picker）。
// 选完后立即按服务端规则检查类型和大小，不合格的不返回、给出提示，不会发起上传。
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { MAX_PICKED, type PickedFile, checkPicked } from "./attachments";

export type PickResult = {
  /** 通过检查的，按选择顺序。 */
  files: PickedFile[];
  /** 没通过检查的提示，每个文件一条。 */
  errors: string[];
  /** 相机权限被拒绝：界面提示用户去系统设置开启。 */
  permissionDenied: boolean;
};

const EMPTY: PickResult = { files: [], errors: [], permissionDenied: false };

type Candidate = { kind: PickedFile["kind"]; uri: string; name: string; mimeType: string; size: number | undefined; width: number | null; height: number | null };

/** 检查并按选择顺序整理，最多 MAX_PICKED 个。 */
async function toResult(candidates: Candidate[]): Promise<PickResult> {
  const files: PickedFile[] = [];
  const errors: string[] = [];
  for (const [index, item] of candidates.entries()) {
    if (index >= MAX_PICKED) {
      errors.push(`一次最多发送 ${MAX_PICKED} 个图片或文件`);
      break;
    }
    // 系统没给出大小时读一遍文件取得；上传时声明的大小必须与文件一致。
    const size = item.size ?? (await (await fetch(item.uri)).blob()).size;
    const picked = { ...item, size };
    const error = checkPicked(picked);
    if (error) errors.push(error);
    else files.push(picked);
  }
  return { ...EMPTY, files, errors };
}

const fromImage = (asset: ImagePicker.ImagePickerAsset): Candidate => ({
  kind: "image",
  uri: asset.uri,
  name: asset.fileName ?? asset.uri.split("/").pop() ?? "image",
  mimeType: asset.mimeType ?? "",
  size: asset.fileSize,
  width: asset.width,
  height: asset.height,
});

/** 从相册选图片，可多选。系统的照片选择器不需要额外权限。 */
export async function pickFromLibrary(): Promise<PickResult> {
  const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], allowsMultipleSelection: true, selectionLimit: MAX_PICKED, orderedSelection: true });
  return result.canceled ? EMPTY : toResult(result.assets.map(fromImage));
}

/** 拍照。相机权限被拒绝时不打开相机。 */
export async function takePhoto(): Promise<PickResult> {
  const permission = await ImagePicker.requestCameraPermissionsAsync();
  if (!permission.granted) return { ...EMPTY, permissionDenied: true };
  const result = await ImagePicker.launchCameraAsync({ mediaTypes: ["images"] });
  return result.canceled ? EMPTY : toResult(result.assets.map(fromImage));
}

/** 选择文件，可多选；文件会被复制到缓存目录，上传时才能读取。 */
export async function pickDocuments(): Promise<PickResult> {
  const result = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
  if (result.canceled) return EMPTY;
  return toResult(result.assets.map(asset => ({ kind: "file", uri: asset.uri, name: asset.name, mimeType: asset.mimeType ?? "", size: asset.size, width: null, height: null })));
}
