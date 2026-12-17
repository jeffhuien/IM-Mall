// 收藏详情（全屏弹层），对应 apps/web/src/pages/favorites.vue 的详情面板：查看内容、复制、打开链接和文件、看原图、编辑笔记、标签、删除。
import { ApiError, ErrorCode, type Favorite, getFavorite, markFavoriteUsed } from "@im-mall/api-client";
import * as Clipboard from "expo-clipboard";
import { StatusBar } from "expo-status-bar";
import { type ReactNode, useEffect, useState } from "react";
import { Image, Linking, Modal, Pressable, ScrollView, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { formatFileSize } from "../attachments";
import { describeError } from "../errors";
import { canCopy, safeUrl, savedAtOf } from "../favorites";
import { colors } from "../tokens";
import { ImageViewer, badgeColors, extensionOf } from "./FileMessage";
import { ActionSheet, type MenuItem } from "./ui/ActionSheet";
import { Button } from "./ui/Button";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { Icon } from "./ui/Icon";
import { IconButton } from "./ui/IconButton";
import { Toast } from "./ui/Toast";

/** 记录一次使用（D9）；失败不打扰用户。 */
function markUsed(item: Favorite) {
  if (!item.recalled) void markFavoriteUsed(item.id).catch(() => undefined);
}

/** 复制收藏的文字，返回结果提示文字。 */
export async function copyFavorite(item: Favorite): Promise<string> {
  try {
    await Clipboard.setStringAsync(item.content ?? "");
  } catch {
    return "复制失败";
  }
  markUsed(item);
  return "已复制";
}

type Props = {
  item: Favorite;
  /** 页面当前的轻提示文字；弹层盖住了页面，所以在这里也显示一份。 */
  toastText: string;
  onToast: (text: string) => void;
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

export function FavoriteDetail({ item, toastText, onToast, onLoaded, onGone, onDelete, onEditNote, onEditTag, onClearTag, onClose, children }: Props) {
  const [viewing, setViewing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  /** 加载失败的图片地址：刷新出新地址后会重新尝试。 */
  const [failedUrl, setFailedUrl] = useState("");

  function fail(error: unknown) {
    if (error instanceof ApiError && error.code === ErrorCode.NOT_FOUND) onGone();
    onToast(describeError(error));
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
    Linking.openURL(url).catch(() => onToast(failure));
  }

  /** 打开详情后地址可能过期、原消息可能被撤回，打开文件前再取一次。 */
  async function openFile() {
    const url = (await refresh())?.file?.url;
    if (url) openUrl(url, "无法打开文件");
  }

  const link = item.type === "link" ? safeUrl(item.content) : null;

  function body() {
    if (item.recalled)
      return (
        <View className="items-center py-10">
          <Icon name="recall" size={40} color={colors.subtle} />
          <Text className="mt-3 text-body font-semibold text-ink">原消息已撤回</Text>
          <Text className="mt-1 text-caption text-subtle">内容已不能查看，可以删除这条收藏</Text>
        </View>
      );
    if (item.type === "note")
      return (
        <>
          <Text className="text-[20px] font-semibold leading-7 text-ink">{item.title}</Text>
          <Text className="mt-3 text-body text-ink" selectable>
            {item.content}
          </Text>
        </>
      );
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
              <Image testID="detail-image" source={{ uri: url }} className="h-[280px] w-full rounded-card" resizeMode="contain" onError={() => setFailedUrl(url)} />
            </Pressable>
          ) : (
            <Text className="text-caption text-subtle">{url ? "图片无法显示" : "文件暂不可用"}</Text>
          )}
          <Text className="mt-3 text-caption text-subtle">{item.title}</Text>
          {viewing && url && <ImageViewer uri={url} onClose={() => setViewing(false)} />}
        </>
      );
    }
    if (item.type === "file") {
      const ext = extensionOf(item.file?.name ?? item.title);
      const badge = badgeColors(ext);
      return (
        <View className="items-center py-4">
          <View className={`h-16 w-16 items-center justify-center rounded-card ${badge.box}`}>
            <Text className={`text-secondary font-bold ${badge.text}`}>{ext}</Text>
          </View>
          <Text className="mt-3 text-center text-body font-semibold text-ink">{item.title}</Text>
          <Text className="mt-1 text-caption text-subtle">{item.file ? formatFileSize(item.file.size) : "文件暂不可用"}</Text>
          {item.file?.url ? <Button className="mt-5 w-[200px]" label="下载" onPress={() => void openFile()} /> : null}
        </View>
      );
    }
    if (item.type === "link")
      return (
        <View className="gap-3">
          <Text className="text-body text-primary700" selectable>
            {item.content}
          </Text>
          {link && <Button variant="secondary" label="在浏览器中打开" onPress={() => openUrl(link, "无法打开链接")} />}
        </View>
      );
    return (
      <Text className="text-body text-ink" selectable>
        {item.content}
      </Text>
    );
  }

  const copy = canCopy(item) ? { icon: "copy" as const, label: "复制", run: () => void copyFavorite(item).then(onToast) } : null;
  const edit = item.type === "note" ? { icon: "edit" as const, label: "编辑", run: onEditNote } : null;
  const tag = { icon: "tag" as const, label: "标签", run: onEditTag };
  const remove = { icon: "trash" as const, label: "删除", run: () => setConfirming(true), danger: true };
  /** 底栏：笔记是“编辑”，其余是“复制”（不能复制的没有）。 */
  const footer = [edit ?? copy, tag, remove].filter(action => action !== null);
  /** 更多面板：笔记两个都有。 */
  const more: MenuItem[] = [copy, edit, { ...tag, label: item.tag ? "修改标签" : "设置标签" }, remove]
    .filter(action => action !== null)
    .map(action => ({
      label: action.label,
      danger: "danger" in action,
      onPress: () => {
        setMoreOpen(false);
        action.run();
      },
    }));

  return (
    // 全屏弹层是单独的窗口，Android 上不一定带上根布局设的状态栏样式（白底白字），打开后再设一次。
    <Modal visible animationType="slide" onRequestClose={onClose} onShow={() => StatusBar.setStyle("dark")}>
      <SafeAreaView className="flex-1 bg-canvas">
        <View className="h-[52px] flex-row items-center gap-1 bg-surface px-1">
          <IconButton icon="back" label="返回" strokeWidth={2.2} onPress={onClose} />
          <Text className="flex-1 text-center text-navTitle text-ink" accessibilityRole="header">
            {item.type === "note" ? "笔记" : "收藏详情"}
          </Text>
          <IconButton icon="more" label="更多操作" strokeWidth={3} onPress={() => setMoreOpen(true)} />
        </View>
        <ScrollView contentContainerClassName="pb-6">
          <View className="bg-surface px-5 py-5">{body()}</View>
          <View className="mt-2.5 bg-surface">
            <View className="min-h-[52px] flex-row items-center gap-3 px-4">
              <Text className="w-[72px] text-control text-subtle">来源</Text>
              <Text className="min-w-0 flex-1 text-control text-ink" numberOfLines={1}>
                {item.source}
              </Text>
            </View>
            <View className="min-h-[52px] flex-row items-center gap-3 border-t border-divider px-4">
              <Text className="w-[72px] text-control text-subtle">收藏时间</Text>
              <Text className="flex-1 text-control text-ink">{savedAtOf(item)}</Text>
            </View>
            <View className="min-h-[52px] flex-row items-center gap-3 border-t border-divider px-4">
              <Text className="w-[72px] text-control text-subtle">标签</Text>
              {item.tag ? (
                <View className="h-8 flex-row items-center gap-1 rounded-full bg-fill pl-3">
                  <Icon name="tag" size={14} color={colors.muted} strokeWidth={2} />
                  <Text className="text-secondary text-ink">{item.tag.name}</Text>
                  <Pressable className="h-8 w-8 items-center justify-center" onPress={onClearTag} accessibilityRole="button" accessibilityLabel="清除标签">
                    <Icon name="close" size={14} color={colors.placeholder} strokeWidth={2.4} />
                  </Pressable>
                </View>
              ) : (
                <Pressable className="h-8 flex-row items-center gap-1 rounded-full border border-dashed border-field px-3" onPress={onEditTag} accessibilityRole="button" accessibilityLabel="添加标签">
                  <Icon name="plus" size={14} color={colors.subtle} strokeWidth={2.4} />
                  <Text className="text-secondary text-subtle">添加标签</Text>
                </Pressable>
              )}
            </View>
          </View>
        </ScrollView>
        <View className="flex-row gap-2 border-t border-divider bg-surface px-4 pb-2 pt-2.5">
          {footer.map(action => (
            <Pressable
              key={action.label}
              className="flex-1 items-center gap-1 rounded-md py-1.5 active:bg-fillSoft"
              onPress={action.run}
              accessibilityRole="button"
              accessibilityLabel={"danger" in action ? "删除收藏" : action.label}
            >
              <Icon name={action.icon} size={22} color={"danger" in action ? colors.danger : colors.muted} />
              <Text className={`text-meta ${"danger" in action ? "text-danger" : "text-muted"}`}>{action.label}</Text>
            </Pressable>
          ))}
        </View>
        {moreOpen && <ActionSheet items={more} onClose={() => setMoreOpen(false)} />}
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
        <Toast text={toastText} />
      </SafeAreaView>
    </Modal>
  );
}
