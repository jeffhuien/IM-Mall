// 收藏详情（全屏弹层），对应 apps/web/src/pages/favorites.vue 的详情面板：查看内容、复制、打开链接和文件、看原图、编辑笔记、标签、删除。
import { ApiError, ErrorCode, type Favorite, getFavorite, markFavoriteUsed } from "@im-mall/api-client";
import * as Clipboard from "expo-clipboard";
import { type ReactNode, useEffect, useState } from "react";
import { Image, Linking, Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { formatFileSize } from "../attachments";
import { describeError } from "../errors";
import { canCopy, safeUrl, savedAtOf, typeLabel } from "../favorites";
import { colors } from "../theme";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { ImageViewer } from "./FileMessage";

/** 收藏页的结果提示。 */
export type Notice = { text: string; error: boolean };

export function NoticeBanner({ notice }: { notice: Notice | null }) {
  if (!notice) return null;
  return (
    <View style={styles.banner} accessibilityRole="alert">
      <Text style={notice.error ? styles.error : styles.ok}>{notice.text}</Text>
    </View>
  );
}

/** 记录一次使用（D9）；失败不打扰用户。 */
function markUsed(item: Favorite) {
  if (!item.recalled) void markFavoriteUsed(item.id).catch(() => undefined);
}

/** 复制收藏的文字，返回结果提示。 */
export async function copyFavorite(item: Favorite): Promise<Notice> {
  try {
    await Clipboard.setStringAsync(item.content ?? "");
  } catch {
    return { text: "复制失败", error: true };
  }
  markUsed(item);
  return { text: "已复制", error: false };
}

type Props = {
  item: Favorite;
  notice: Notice | null;
  onNotice: (notice: Notice) => void;
  /** 重新获取到了最新内容。 */
  onLoaded: (item: Favorite) => void;
  /** 这条收藏已经不存在（在别处删掉了）。 */
  onGone: () => void;
  /** 已二次确认。 */
  onDelete: () => void;
  onEditNote: () => void;
  /** 添加或更换标签。 */
  onEditTag: () => void;
  onClearTag: () => void;
  onClose: () => void;
  /** 盖在详情上面的弹窗。 */
  children?: ReactNode;
};

export function FavoriteDetail({ item, notice, onNotice, onLoaded, onGone, onDelete, onEditNote, onEditTag, onClearTag, onClose, children }: Props) {
  const [viewing, setViewing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  /** 加载失败的图片地址：刷新出新地址后会重新尝试。 */
  const [failedUrl, setFailedUrl] = useState("");

  function fail(error: unknown) {
    if (error instanceof ApiError && error.code === ErrorCode.NOT_FOUND) onGone();
    onNotice({ text: describeError(error), error: true });
  }

  /** 重新获取：图片、文件的地址重新签发，原消息是否撤回也以这次为准。 */
  async function refresh(): Promise<Favorite | null> {
    try {
      const fresh = await getFavorite(item.id);
      onLoaded(fresh);
      return fresh;
    } catch (error) {
      fail(error);
      return null;
    }
  }

  // 打开时记录使用并刷新一次。
  useEffect(() => {
    markUsed(item);
    void refresh();
  }, [item.id]);

  function openUrl(url: string, failure: string) {
    markUsed(item);
    Linking.openURL(url).catch(() => onNotice({ text: failure, error: true }));
  }

  /** 打开详情后地址可能过期、原消息可能被撤回，打开文件前再取一次。 */
  async function openFile() {
    const url = (await refresh())?.file?.url;
    if (url) openUrl(url, "无法打开文件");
  }

  const link = item.type === "link" ? safeUrl(item.content) : null;

  function body() {
    if (item.recalled) return <Text style={styles.muted}>原消息已撤回，内容不再可见。</Text>;
    if (item.type === "image") {
      const url = item.file?.url;
      return (
        <>
          {url && url !== failedUrl ? (
            <Pressable
              onPress={() => {
                markUsed(item);
                setViewing(true);
              }}
              accessibilityRole="imagebutton"
              accessibilityLabel="查看原图"
            >
              <Image testID="detail-image" source={{ uri: url }} style={styles.image} resizeMode="contain" onError={() => setFailedUrl(url)} />
            </Pressable>
          ) : (
            <Text style={styles.muted}>{url ? "图片无法显示" : "文件暂不可用"}</Text>
          )}
          <Text style={styles.muted}>{item.title}</Text>
          {viewing && url && <ImageViewer uri={url} onClose={() => setViewing(false)} />}
        </>
      );
    }
    if (item.type === "file")
      return (
        <>
          <Text style={styles.heading}>{item.title}</Text>
          <Text style={styles.muted}>{item.file ? formatFileSize(item.file.size) : "文件暂不可用"}</Text>
        </>
      );
    return (
      <>
        {item.type !== "text" && <Text style={styles.heading}>{item.title}</Text>}
        <Text style={styles.content} selectable>
          {item.content}
        </Text>
      </>
    );
  }

  function action(label: string, onPress: () => void) {
    return (
      <Pressable style={styles.action} onPress={onPress} accessibilityRole="button" accessibilityLabel={label}>
        <Text style={styles.actionText}>{label}</Text>
      </Pressable>
    );
  }

  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={styles.page}>
        <View style={styles.header}>
          <Pressable onPress={onClose} hitSlop={12} accessibilityRole="button" accessibilityLabel="返回">
            <Text style={styles.back}>‹</Text>
          </Pressable>
          <Text style={styles.title}>{typeLabel(item.type)}详情</Text>
        </View>
        <NoticeBanner notice={notice} />
        <ScrollView contentContainerStyle={styles.scroll}>
          <View style={styles.card}>{body()}</View>
          {!item.recalled && (
            <View style={styles.actions}>
              {item.type === "file" && item.file?.url ? action("下载", () => void openFile()) : null}
              {link && action("打开链接", () => openUrl(link, "无法打开链接"))}
              {item.type === "note" && action("编辑笔记", onEditNote)}
              {canCopy(item) && action("复制", () => void copyFavorite(item).then(onNotice))}
            </View>
          )}
          <Text style={styles.muted}>来源：{item.source}</Text>
          <Text style={styles.muted}>收藏于：{savedAtOf(item)}</Text>
          <View style={styles.tagRow}>
            <Text style={styles.muted}>标签：{item.tag ? `#${item.tag.name}` : "无"}</Text>
            <Pressable onPress={onEditTag} hitSlop={8} accessibilityRole="button" accessibilityLabel={item.tag ? "更换标签" : "添加标签"}>
              <Text style={styles.link}>{item.tag ? "更换" : "添加标签"}</Text>
            </Pressable>
            {item.tag && (
              <Pressable onPress={onClearTag} hitSlop={8} accessibilityRole="button" accessibilityLabel="清除标签">
                <Text style={styles.link}>清除</Text>
              </Pressable>
            )}
          </View>
          <Pressable onPress={() => setConfirming(true)} accessibilityRole="button" accessibilityLabel="删除收藏">
            <Text style={styles.delete}>删除收藏</Text>
          </Pressable>
        </ScrollView>
        {confirming && (
          <ConfirmDialog
            message="删除这条收藏？删除后不可恢复，原消息不受影响。"
            confirmLabel="删除"
            onConfirm={() => {
              setConfirming(false);
              onDelete();
            }}
            onCancel={() => setConfirming(false)}
          />
        )}
        {children}
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  header: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.border },
  back: { fontSize: 32, lineHeight: 32, color: colors.primary },
  title: { flex: 1, fontSize: 17, fontWeight: "600", color: colors.text },
  banner: { borderBottomWidth: 1, borderBottomColor: colors.border, paddingHorizontal: 16, paddingVertical: 8 },
  ok: { fontSize: 13, color: colors.success },
  error: { fontSize: 13, color: colors.danger },
  scroll: { gap: 12, padding: 16 },
  card: { gap: 8, borderWidth: 1, borderColor: colors.border, borderRadius: 12, padding: 16 },
  heading: { fontSize: 17, fontWeight: "600", color: colors.text },
  content: { fontSize: 15, lineHeight: 22, color: colors.text },
  muted: { fontSize: 13, color: colors.muted },
  image: { width: "100%", height: 280 },
  tagRow: { flexDirection: "row", alignItems: "center", gap: 16 },
  link: { fontSize: 13, color: colors.primary },
  actions: { flexDirection: "row", gap: 12 },
  action: { borderRadius: 8, backgroundColor: colors.primary, paddingHorizontal: 20, paddingVertical: 10 },
  actionText: { fontSize: 15, fontWeight: "600", color: "#ffffff" },
  delete: { paddingVertical: 8, fontSize: 15, color: colors.danger },
});
