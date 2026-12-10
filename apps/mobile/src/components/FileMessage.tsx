// 聊天里的图片、文件消息，对应 apps/web/src/pages/index.vue 的图片与文件气泡。
import { type FileUrl, type MessageFile, getFileUrl } from "@im-mall/api-client";
import { useRef, useState } from "react";
import { Image, Linking, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { formatFileSize, imageSize } from "../attachments";
import { colors } from "../theme";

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

/** 图片：显示缩略图（没有时显示原图），点击全屏看原图；加载失败时重新获取地址，只重试一次。 */
export function ImageMessage({ file, onLongPress }: { file: MessageFile; onLongPress?: () => void }) {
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

  if (!shown || failed) return <Text style={styles.failed}>图片无法显示</Text>;
  return (
    <>
      <Pressable onPress={() => setOpen(true)} onLongPress={onLongPress} accessibilityRole="imagebutton" accessibilityLabel={`查看图片 ${file.name}`}>
        <Image testID="message-image" source={{ uri: shown }} style={[styles.image, size]} resizeMode="cover" onError={onError} />
      </Pressable>
      {open && <ImageViewer uri={url ?? shown} onClose={() => setOpen(false)} onError={onError} />}
    </>
  );
}

/** 全屏看图。 */
export function ImageViewer({ uri, onClose, onError }: { uri: string; onClose: () => void; onError?: () => void }) {
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.viewer}>
        <Image testID="full-image" source={{ uri }} style={styles.full} resizeMode="contain" onError={onError} />
        <Pressable style={styles.close} onPress={onClose} accessibilityRole="button" accessibilityLabel="关闭">
          <Text style={styles.closeText}>关闭</Text>
        </Pressable>
      </View>
    </Modal>
  );
}

/** 文件：显示文件名和大小，点击用系统打开下载地址；地址过期时先重新获取。 */
export function FileCard({ file, mine, onLongPress }: { file: MessageFile; mine: boolean; onLongPress?: () => void }) {
  const { url, expiresAt, refresh } = useFreshUrl(file);
  const [error, setError] = useState("");

  async function open() {
    setError("");
    let target = url;
    if (!target || (expiresAt && Date.parse(expiresAt) <= Date.now())) target = (await refresh())?.url ?? null;
    if (!target) return setError("无法获取下载地址");
    Linking.openURL(target).catch(() => setError("无法打开文件"));
  }

  return (
    <Pressable onPress={open} onLongPress={onLongPress} disabled={isLocal(file)} accessibilityRole="button" accessibilityLabel={`打开文件 ${file.name}`}>
      <Text style={[styles.fileName, mine && styles.onPrimary]} numberOfLines={2}>
        {file.name}
      </Text>
      <Text style={[styles.fileSize, mine && styles.onPrimary]}>{formatFileSize(file.size)}</Text>
      {error ? <Text style={styles.fileError}>{error}</Text> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  image: { borderRadius: 8, backgroundColor: colors.border },
  failed: { fontSize: 13, color: colors.muted },
  viewer: { flex: 1, backgroundColor: "#000000", justifyContent: "center" },
  full: { width: "100%", height: "100%" },
  close: { position: "absolute", top: 40, right: 16, borderRadius: 16, backgroundColor: "rgba(255,255,255,0.2)", paddingHorizontal: 14, paddingVertical: 6 },
  closeText: { fontSize: 14, color: "#ffffff" },
  fileName: { fontSize: 15, color: colors.text },
  fileSize: { marginTop: 2, fontSize: 12, color: colors.muted },
  onPrimary: { color: "#ffffff" },
  fileError: { marginTop: 4, fontSize: 12, color: colors.danger },
});
