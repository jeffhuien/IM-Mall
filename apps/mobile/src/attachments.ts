// 图片、文件消息的规则（类型与大小限制、图片显示尺寸），对应 apps/web/src/pages/index.vue 的 stageFiles、imageStyle；
// 限制与服务端 CreateUploadRequest 一致（docs/design/P2-01 5.1 节）。
import type { MessageFile } from "@im-mall/api-client";

const MB = 1024 * 1024;
export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
export const IMAGE_MAX_BYTES = 10 * MB;
export const FILE_MAX_BYTES = 20 * MB;
/** 一次最多选择的图片、文件数。 */
export const MAX_PICKED = 9;
/** 图片在聊天里显示的最长边（dp）。 */
const IMAGE_MAX = 240;

/** 选好、等待发送的图片或文件。 */
export type PickedFile = {
  kind: "image" | "file";
  /** 本地文件地址，上传时读取。 */
  uri: string;
  name: string;
  mimeType: string;
  size: number;
  /** 只有图片有，用于排版。 */
  width: number | null;
  height: number | null;
};

/** 按服务端规则检查类型和大小，不合格返回提示文字（文案与 Web 端相同），合格返回 null。 */
export function checkPicked(file: Pick<PickedFile, "kind" | "name" | "mimeType" | "size">): string | null {
  if (file.kind === "image" && !IMAGE_TYPES.includes(file.mimeType)) return `“${file.name}”不是支持的图片格式（JPEG、PNG、WebP、GIF）`;
  const limit = file.kind === "image" ? IMAGE_MAX_BYTES : FILE_MAX_BYTES;
  if (file.size > limit) return `“${file.name}”超过 ${limit / MB} MB`;
  if (file.size === 0) return `“${file.name}”是空文件，不能发送`;
  return null;
}

/** 按原图宽高先留出位置（最长边不超过 240），图片加载前后布局不跳动。 */
export function imageSize(file: Pick<MessageFile, "width" | "height">): { width: number; height: number } {
  const w = file.width ?? IMAGE_MAX;
  const h = file.height ?? IMAGE_MAX;
  const scale = Math.min(1, IMAGE_MAX / Math.max(w, h));
  return { width: Math.round(w * scale), height: Math.round(h * scale) };
}

/** 文件大小：B、KB、MB、GB，保留一位小数（与 Web 端 formatFileSize 相同）。 */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < MB) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * MB) return `${(bytes / MB).toFixed(1)} MB`;
  return `${(bytes / 1024 / MB).toFixed(1)} GB`;
}
