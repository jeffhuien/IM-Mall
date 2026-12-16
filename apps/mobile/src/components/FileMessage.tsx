// 聊天里的图片、文件消息，对应 apps/web/src/pages/index.vue 的图片与文件气泡。
import { type FileUrl, type MessageFile, getFileUrl } from "@im-mall/api-client";
import { useRef, useState } from "react";
import { ActivityIndicator, Image, Linking, Modal, Pressable, Text, View } from "react-native";
import { formatFileSize, imageSize } from "../attachments";
import { SafeAreaView } from "react-native-safe-area-context";
import { colors, motion } from "../tokens";
import { Icon } from "./ui/Icon";

/** 发送中的本地文件（id 以 p- 开头）没有可刷新的下载地址。 */
const isLocal = (file: MessageFile) => file.id.startsWith("p-");

/** 刷新过的下载地址：消息里的 file.url 过期或加载失败时重新获取，之后优先使用。 */
function useFreshUrl(file: MessageFile) {
  const [fresh, setFresh] = useState<FileUrl | null>(null);
  const refreshing = useRef(false);
  const url = fresh?.url ?? file.url;
  const thumbnailUrl = fresh ? fresh.thumbnailUrl : file.thumbnailUrl;
  const expiresAt = fresh?.expiresAt ?? file.urlExpiresAt;
  /** 重新获取；失败返回 null。 */
  async function refresh(): Promise<FileUrl | null> {
    if (isLocal(file) || refreshing.current) return null;
    refreshing.current = true;
    try {
      const next = await getFileUrl(file.id);
      setFresh(next);
      return next;
    } catch {
      return null;
    } finally {
      refreshing.current = false;
    }
  }
  return { url, thumbnailUrl, expiresAt, refresh };
}

/** 文件名的扩展名，最多 4 个字符，没有时为 FILE（与原型的类型角标一致）。 */
export function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1, dot + 5).toUpperCase() : "FILE";
}

/** 类型角标的底色和字色，按扩展名区分；其余用中性色。 */
export function badgeColors(ext: string): { box: string; text: string } {
  if (ext === "PDF") return { box: "bg-dangerBg", text: "text-dangerText" };
  if (ext === "DOC" || ext === "DOCX") return { box: "bg-primary50", text: "text-primary800" };
  if (ext === "XLS" || ext === "XLSX") return { box: "bg-fill", text: "text-success" };
  if (ext === "ZIP") return { box: "bg-warningBg", text: "text-warningText" };
  return { box: "bg-fill", text: "text-text2" };
}

/** 图片：显示缩略图（没有时显示原图），点击全屏看原图；加载失败时重新获取地址，只重试一次。上传中盖一层进度。 */
export function ImageMessage({ file, progress, onLongPress }: { file: MessageFile; progress: number | null; onLongPress?: () => void }) {
  const { url, thumbnailUrl, refresh } = useFreshUrl(file);
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const retried = useRef(false);
  const size = imageSize(file);
  const shown = thumbnailUrl ?? url;

  async function onError() {
    if (retried.current) return setFailed(true);
    retried.current = true;
    if (!(await refresh())) setFailed(true);
  }

  if (!shown || failed) return <Text className="text-caption text-subtle">图片无法显示</Text>;
  return (
    <>
      <Pressable
        className="overflow-hidden rounded-bubble bg-line"
        onPress={() => setOpen(true)}
        onLongPress={onLongPress}
        delayLongPress={motion.longPress}
        accessibilityRole="imagebutton"
        accessibilityLabel={`查看图片 ${file.name}`}
      >
        {/* 尺寸按原图比例算出，运行时才知道，所以用 style */}
        <Image testID="message-image" source={{ uri: shown }} style={size} resizeMode="cover" onError={onError} />
        {progress !== null && (
          <View className="absolute inset-0 items-center justify-center gap-1 bg-ink/45">
            <ActivityIndicator color={colors.surface} />
            <Text className="text-caption font-semibold text-white">{`${progress}%`}</Text>
          </View>
        )}
      </Pressable>
      {open && <ImageViewer uri={url ?? shown} onClose={() => setOpen(false)} onError={onError} />}
    </>
  );
}

/** 全屏看图：黑底，左上角关闭。 */
export function ImageViewer({ uri, onClose, onError }: { uri: string; onClose: () => void; onError?: () => void }) {
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <SafeAreaView className="flex-1 bg-black">
        <View className="h-14 flex-row items-center px-1">
          <Pressable className="h-11 w-11 items-center justify-center rounded-md active:bg-white/10" onPress={onClose} accessibilityRole="button" accessibilityLabel="关闭">
            <Icon name="close" size={24} color={colors.surface} />
          </Pressable>
        </View>
        <Image testID="full-image" source={{ uri }} className="flex-1" resizeMode="contain" onError={onError} />
      </SafeAreaView>
    </Modal>
  );
}

/** 文件：类型角标、文件名和大小，点击用系统打开下载地址；地址过期时先重新获取。上传中显示进度条。 */
export function FileCard({ file, progress, onLongPress }: { file: MessageFile; progress: number | null; onLongPress?: () => void }) {
  const { url, expiresAt, refresh } = useFreshUrl(file);
  const [error, setError] = useState("");
  const ext = extensionOf(file.name);
  const badge = badgeColors(ext);

  async function open() {
    setError("");
    let target = url;
    if (!target || (expiresAt && Date.parse(expiresAt) <= Date.now())) target = (await refresh())?.url ?? null;
    if (!target) return setError("无法获取下载地址");
    Linking.openURL(target).catch(() => setError("无法打开文件"));
  }

  return (
    <Pressable
      className="w-[244px] max-w-full shrink flex-row items-center gap-3 rounded-card border border-line bg-surface p-3 active:bg-pressed"
      onPress={open}
      onLongPress={onLongPress}
      delayLongPress={motion.longPress}
      disabled={isLocal(file)}
      accessibilityRole="button"
      accessibilityLabel={`打开文件 ${file.name}`}
    >
      <View className={`h-11 w-11 items-center justify-center rounded-md ${badge.box}`}>
        <Text className={`text-badge font-bold ${badge.text}`}>{ext}</Text>
      </View>
      <View className="min-w-0 flex-1 gap-1">
        <Text className="text-secondary font-medium text-ink" numberOfLines={2}>
          {file.name}
        </Text>
        {progress !== null && (
          <View className="h-1 overflow-hidden rounded-full bg-fill">
            {/* 进度宽度是运行时的值，所以用 style */}
            <View className="h-full rounded-full bg-primary600" style={{ width: `${progress}%` }} />
          </View>
        )}
        <Text className="text-meta text-subtle">{progress !== null ? `上传中 ${progress}% · ${formatFileSize(file.size)}` : formatFileSize(file.size)}</Text>
        {error ? <Text className="text-meta text-danger">{error}</Text> : null}
      </View>
    </Pressable>
  );
}
