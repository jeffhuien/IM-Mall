// “收藏”标签，对应 apps/web/src/pages/favorites.vue：分类与标签筛选、关键词搜索、排序、游标分页、详情、删除、设置和管理标签、笔记。原型：ui-design/mobile/favorites.html。
// 数据只在本页使用，不放进 store。
import {
  type Favorite,
  type FavoriteSummary,
  type FavoriteTagCount,
  createFavoriteTag,
  createNote,
  deleteFavoriteTag,
  deleteFavorites,
  getFavorite,
  getFavoriteSummary,
  listFavorites,
  setFavoriteTag,
  updateNote,
} from "@im-mall/api-client";
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { formatFileSize } from "../../src/attachments";
import { FavoriteCard } from "../../src/components/FavoriteCard";
import { FavoriteDetail, copyFavorite } from "../../src/components/FavoriteDetail";
import { NoteEditor, type NoteDraft, TagManager, TagSheet } from "../../src/components/FavoriteDialogs";
import { ActionSheet, type MenuItem } from "../../src/components/ui/ActionSheet";
import { Button } from "../../src/components/ui/Button";
import { ConfirmDialog } from "../../src/components/ui/ConfirmDialog";
import { Icon } from "../../src/components/ui/Icon";
import { IconButton } from "../../src/components/ui/IconButton";
import { Toast, useToast } from "../../src/components/ui/Toast";
import { describeError } from "../../src/errors";
import { FAVORITE_TYPES, type FavoriteFilter, canCopy, countOf } from "../../src/favorites";
import { colors, motion } from "../../src/tokens";

const PAGE_SIZE = 20;
/** 一次最多删除的条数，与接口的上限相同。 */
const BATCH_MAX = 100;
const SEARCH_DELAY_MS = 300;

type Sort = "saved" | "used";
const SORT_LABELS: Record<Sort, string> = { saved: "最近收藏", used: "最近使用" };

export default function FavoritesTab() {
  const [summary, setSummary] = useState<FavoriteSummary | null>(null);
  const [type, setType] = useState<FavoriteFilter>("all");
  /** 按标签筛选时的标签 id；可以和分类一起用。 */
  const [tagId, setTagId] = useState<string | null>(null);
  const [sort, setSort] = useState<Sort>("saved");
  const [keyword, setKeyword] = useState("");
  /** 停止输入后才用来搜索的关键词。 */
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<Favorite[]>([]);
  /** 下一页的游标；没有下一页时为 null。 */
  const [cursor, setCursor] = useState<string | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [loadError, setLoadError] = useState("");
  const [moreError, setMoreError] = useState("");
  const [loadingMore, setLoadingMore] = useState(false);
  /** 多选模式下已选的 id；null 表示不在多选模式。 */
  const [picked, setPicked] = useState<string[] | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [menuFor, setMenuFor] = useState<Favorite | null>(null);
  const [sorting, setSorting] = useState(false);
  /** 等待二次确认删除的 id。 */
  const [deleting, setDeleting] = useState<string[] | null>(null);
  const [managingTags, setManagingTags] = useState(false);
  /** 正在设置标签的收藏 id。 */
  const [tagging, setTagging] = useState<string[] | null>(null);
  /** 正在编辑的笔记；"new" 表示新建。 */
  const [editing, setEditing] = useState<Favorite | "new" | null>(null);
  const toast = useToast();
  /** 筛选条件变了以后，旧请求的结果直接丢弃。 */
  const requestSeq = useRef(0);
  const busyMore = useRef(false);

  useEffect(() => {
    const timer = setTimeout(() => setQuery(keyword.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [keyword]);

  const refreshSummary = useCallback(() => {
    getFavoriteSummary()
      .then(setSummary)
      .catch(error => toast.show(describeError(error)));
  }, [toast.show]);

  const fetchPage = useCallback(
    (from: string | null) => listFavorites({ type: type === "all" ? undefined : type, tagId: tagId ?? undefined, q: query || undefined, sort, cursor: from, limit: PAGE_SIZE }),
    [type, tagId, query, sort],
  );

  const reload = useCallback(async () => {
    const seq = ++requestSeq.current;
    busyMore.current = false;
    setLoadingMore(false);
    setStatus("loading");
    setMoreError("");
    setPicked(current => current && []);
    try {
      const page = await fetchPage(null);
      if (seq !== requestSeq.current) return;
      setItems(page.rows);
      setCursor(page.hasMore ? page.nextCursor : null);
      setStatus("ready");
    } catch (error) {
      if (seq !== requestSeq.current) return;
      setItems([]);
      setCursor(null);
      setLoadError(describeError(error));
      setStatus("error");
    }
  }, [fetchPage]);

  // 每次进入收藏页都重新加载（D10：没有实时同步），分类、标签、排序或关键词变化时也一样。
  useFocusEffect(
    useCallback(() => {
      void reload();
    }, [reload]),
  );
  useFocusEffect(refreshSummary);

  async function loadMore() {
    if (!cursor || status !== "ready" || busyMore.current) return;
    const seq = requestSeq.current;
    busyMore.current = true;
    setLoadingMore(true);
    setMoreError("");
    try {
      const page = await fetchPage(cursor);
      if (seq !== requestSeq.current) return;
      setItems(current => [...current, ...page.rows.filter(row => !current.some(item => item.id === row.id))]);
      setCursor(page.hasMore ? page.nextCursor : null);
    } catch (error) {
      if (seq !== requestSeq.current) return;
      setMoreError(describeError(error));
    }
    busyMore.current = false;
    setLoadingMore(false);
  }

  async function remove(ids: string[]) {
    try {
      await deleteFavorites(ids);
    } catch (error) {
      toast.show(describeError(error));
      return;
    }
    setItems(current => current.filter(item => !ids.includes(item.id)));
    setDetailId(null);
    setPicked(null);
    toast.show(`已删除 ${ids.length} 项收藏`);
    refreshSummary();
    reloadIfEmptied(ids);
  }

  /** 显示着的都被移走了但后面还有：重新加载，避免显示成“还没有收藏”。 */
  function reloadIfEmptied(ids: string[]) {
    if (cursor && visible.every(item => ids.includes(item.id))) void reload();
  }

  const tags = summary?.tags ?? [];
  /** 按标签筛选时，改掉了标签的收藏不再显示（详情仍可以开着）。 */
  const visible = tagId ? items.filter(item => item.tag?.id === tagId) : items;

  /** 按名字找标签（不区分大小写），没有就新建；空串表示无标签。 */
  async function resolveTagId(name: string): Promise<string | null> {
    const trimmed = name.trim();
    if (!trimmed) return null;
    const existing = tags.find(tag => tag.name.toLowerCase() === trimmed.toLowerCase());
    if (existing) return existing.id;
    const created = await createFavoriteTag(trimmed);
    // 后面的步骤失败时，重试能找到刚建的标签。
    refreshSummary();
    return created.id;
  }

  function replaceItem(fresh: Favorite) {
    setItems(current => current.map(item => (item.id === fresh.id ? fresh : item)));
  }

  /** 设置或清除（空串）标签，然后只刷新改过的几项，不打乱滚动位置。 */
  async function applyTag(ids: string[], name: string) {
    const next = await resolveTagId(name);
    await setFavoriteTag(ids, next);
    const fresh = await Promise.all(ids.map(id => getFavorite(id).catch(() => null)));
    fresh.forEach(item => item && replaceItem(item));
    refreshSummary();
    if (tagId && next !== tagId) reloadIfEmptied(ids);
  }

  async function saveTag(ids: string[], name: string) {
    await applyTag(ids, name);
    setTagging(null);
    setPicked(null);
    toast.show("标签已更新");
  }

  async function createTag(name: string) {
    await createFavoriteTag(name);
    refreshSummary();
    toast.show(`已新建标签“${name}”`);
  }

  async function removeTag(tag: FavoriteTagCount) {
    try {
      await deleteFavoriteTag(tag.id);
    } catch (error) {
      toast.show(describeError(error));
      return;
    }
    if (tagId === tag.id) setTagId(null);
    setItems(current => current.map(item => (item.tag?.id === tag.id ? { ...item, tag: null } : item)));
    toast.show("标签已删除");
    refreshSummary();
  }

  function noteDraft(note: Favorite | "new"): NoteDraft {
    // 新建时默认带上正在筛选的标签。
    if (note === "new") return { title: "", text: "", tag: tags.find(tag => tag.id === tagId)?.name ?? "" };
    return { title: note.title, text: note.content ?? "", tag: note.tag?.name ?? "" };
  }

  async function saveNote(note: Favorite | "new", draft: NoteDraft) {
    const next = await resolveTagId(draft.tag);
    const input = { title: draft.title.trim() || null, content: draft.text };
    if (note === "new") {
      await createNote({ ...input, tagId: next });
      // 新笔记按当前筛选可能不显示，重新加载最省事。
      void reload();
    } else {
      let saved = await updateNote(note.id, input);
      if ((saved.tag?.id ?? null) !== next) {
        await setFavoriteTag([note.id], next);
        saved = await getFavorite(note.id);
      }
      replaceItem(saved);
    }
    setEditing(null);
    toast.show(note === "new" ? "笔记已创建" : "笔记已保存");
    refreshSummary();
  }

  function togglePick(id: string) {
    setPicked(current => current && (current.includes(id) ? current.filter(x => x !== id) : [...current, id]));
  }
  const allPicked = !!picked && visible.length > 0 && visible.every(item => picked.includes(item.id));

  function openDetail(id: string) {
    setDetailId(id);
  }

  /** 长按菜单的一项：先关菜单再执行。 */
  function entry(label: string, run: () => void, danger?: boolean): MenuItem {
    return {
      label,
      danger,
      onPress: () => {
        setMenuFor(null);
        run();
      },
    };
  }

  function menuItems(item: Favorite): MenuItem[] {
    return [
      ...(canCopy(item) ? [entry("复制", () => void copyFavorite(item).then(toast.show))] : []),
      ...(item.type === "note" ? [entry("编辑", () => setEditing(item))] : []),
      entry(item.tag ? "修改标签" : "设置标签", () => setTagging([item.id])),
      entry("多选", () => setPicked([item.id])),
      entry("删除", () => setDeleting([item.id]), true),
    ];
  }

  const detail = items.find(item => item.id === detailId);

  function renderItem({ item }: { item: Favorite }) {
    const label = item.recalled ? "原消息已撤回" : item.title;
    const checked = !!picked?.includes(item.id);
    return (
      <View className="flex-row items-center gap-2 px-3">
        {picked && (
          // 点圆圈和点卡片一样切换选中；无障碍上由右边的卡片代表这一项，所以这里不单独朗读。
          <Pressable
            testID={`favorite-check-${item.id}`}
            className={`ml-1 h-[22px] w-[22px] items-center justify-center rounded-full border-[1.5px] ${checked ? "border-primary600 bg-primary600" : "border-field"}`}
            onPress={() => togglePick(item.id)}
            hitSlop={11}
            accessible={false}
          >
            {checked && <Icon name="check" size={14} color={colors.surface} strokeWidth={3} />}
          </Pressable>
        )}
        <Pressable
          className={`min-w-0 flex-1 rounded-card border-2 bg-surface p-3 active:bg-fillSoft ${checked ? "border-primary100" : "border-transparent"}`}
          onPress={() => (picked ? togglePick(item.id) : openDetail(item.id))}
          onLongPress={picked ? undefined : () => setMenuFor(item)}
          delayLongPress={motion.longPress}
          accessibilityRole={picked ? "checkbox" : "button"}
          accessibilityState={picked ? { checked } : undefined}
          accessibilityLabel={picked ? `选择收藏：${label}` : `查看收藏：${label}`}
        >
          <FavoriteCard item={item} />
        </Pressable>
      </View>
    );
  }

  function listHeader() {
    return (
      <View className="flex-row items-center justify-between px-4 pb-2 pt-3">
        <Text className="text-caption text-subtle">{cursor ? `已加载 ${visible.length} 条` : `共 ${visible.length} 条`}</Text>
        <Pressable
          className="-mr-2 h-9 flex-row items-center gap-0.5 rounded-md px-2 active:bg-fill"
          onPress={() => setSorting(true)}
          accessibilityRole="button"
          accessibilityLabel={`排序：${SORT_LABELS[sort]}`}
        >
          <Text className="text-caption text-muted">{SORT_LABELS[sort]}</Text>
          <Icon name="chevDown" size={16} color={colors.muted} />
        </Pressable>
      </View>
    );
  }

  function footer() {
    if (loadingMore)
      return (
        <View className="flex-row items-center justify-center gap-1.5 py-4">
          <ActivityIndicator size="small" color={colors.primary600} />
          <Text className="text-meta text-subtle">加载中…</Text>
        </View>
      );
    if (cursor)
      return (
        <View className="items-center py-2">
          {moreError !== "" && <Text className="text-meta text-danger">{moreError}</Text>}
          <Pressable className="h-9 justify-center px-3" onPress={() => void loadMore()} accessibilityRole="button" accessibilityLabel="加载更多">
            <Text className="text-caption font-semibold text-primary700">加载更多</Text>
          </Pressable>
        </View>
      );
    if (!summary || visible.length === 0) return null;
    return (
      <Text className="py-4 text-center text-meta text-placeholder">{`已用 ${formatFileSize(summary.usedBytes)} / ${formatFileSize(summary.quotaBytes)} · ${summary.total} 条，最多 ${summary.countLimit} 条`}</Text>
    );
  }

  function empty() {
    if (type !== "all" || tagId || query) return <Text className="px-8 py-16 text-center text-secondary text-subtle">{query ? `没有找到与“${query}”相关的收藏` : "这个分类下还没有收藏"}</Text>;
    return (
      <View className="items-center px-8 py-14">
        <View className="h-20 w-20 items-center justify-center rounded-full bg-warningBg">
          <Icon name="star" size={40} color={colors.entryAmber} strokeWidth={1.5} />
        </View>
        <Text className="mt-4 text-body font-semibold text-ink">还没有收藏</Text>
        <Text className="mt-1 text-center text-caption text-subtle">在聊天里长按文字、图片或文件消息，选“收藏”；也可以在这里写笔记。</Text>
        <Button className="mt-6 w-[200px]" label="新建笔记" onPress={() => setEditing("new")} />
      </View>
    );
  }

  function content() {
    if (status === "loading")
      return (
        <View className="gap-2.5 px-3 pt-3" accessibilityLabel="加载中" accessibilityState={{ busy: true }}>
          {[0, 1, 2, 3].map(index => (
            <View key={index} className="rounded-card bg-surface p-4">
              <View className="h-3.5 w-1/2 animate-pulse rounded bg-fill" />
              <View className="mt-2.5 h-3 w-full animate-pulse rounded bg-fill" />
              <View className="mt-2 h-3 w-1/3 animate-pulse rounded bg-fill" />
            </View>
          ))}
        </View>
      );
    if (status === "error")
      return (
        <View className="flex-1 items-center justify-center gap-2 p-6">
          <Text className="text-body font-semibold text-ink">收藏加载失败</Text>
          <Text className="text-center text-caption text-subtle">{loadError}</Text>
          <Button className="mt-2" label="重试" onPress={() => void reload()} />
        </View>
      );
    return (
      <FlatList
        testID="favorite-list"
        data={visible}
        extraData={picked}
        keyExtractor={item => item.id}
        renderItem={renderItem}
        ItemSeparatorComponent={() => <View className="h-2.5" />}
        onEndReached={() => void loadMore()}
        onEndReachedThreshold={0.5}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={visible.length ? listHeader() : undefined}
        ListEmptyComponent={empty()}
        ListFooterComponent={footer() ?? undefined}
        contentContainerClassName="pb-3"
      />
    );
  }

  /** 设置标签、笔记两个浮层。从详情里打开时要放进详情的 Modal，才能盖在它上面。 */
  const forms = (
    <>
      {tagging && (
        <TagSheet
          count={tagging.length}
          tags={tags}
          initial={tagging.length === 1 ? (items.find(item => item.id === tagging[0])?.tag?.name ?? "") : ""}
          onSave={name => saveTag(tagging, name)}
          onClose={() => setTagging(null)}
        />
      )}
      {editing && (
        <NoteEditor heading={editing === "new" ? "新建笔记" : "编辑笔记"} tags={tags} initial={noteDraft(editing)} onSave={draft => saveNote(editing, draft)} onClose={() => setEditing(null)} />
      )}
    </>
  );

  return (
    <SafeAreaView className="flex-1 bg-surface" edges={["top"]}>
      <View className="bg-surface px-4 pb-2 pt-2">
        {picked ? (
          <View className="h-11 flex-row items-center justify-between">
            <Pressable className="-ml-2 h-11 justify-center px-2" onPress={() => setPicked(null)} accessibilityRole="button" accessibilityLabel="取消">
              <Text className="text-body text-muted">取消</Text>
            </Pressable>
            <Text className="text-navTitle text-ink">已选 {picked.length} 项</Text>
            <Pressable
              className="-mr-2 h-11 justify-center px-2"
              onPress={() => setPicked(allPicked ? [] : visible.slice(0, BATCH_MAX).map(item => item.id))}
              accessibilityRole="button"
              accessibilityLabel={allPicked ? "全不选" : "全选"}
            >
              <Text className="text-control font-semibold text-primary700">{allPicked ? "全不选" : "全选"}</Text>
            </Pressable>
          </View>
        ) : (
          <View className="h-11 flex-row items-center justify-between">
            <Text className="text-tabTitle text-ink" accessibilityRole="header">
              收藏
            </Text>
            <View className="-mr-2 flex-row items-center">
              {items.length > 0 && (
                <Pressable className="h-11 justify-center px-2.5" onPress={() => setPicked([])} accessibilityRole="button" accessibilityLabel="选择">
                  <Text className="text-control font-semibold text-primary700">选择</Text>
                </Pressable>
              )}
              <IconButton icon="edit" label="新建笔记" onPress={() => setEditing("new")} />
            </View>
          </View>
        )}
        <View className="mt-2 h-10 flex-row items-center gap-2 rounded-md bg-fill px-3">
          <Icon name="search" size={18} color={colors.subtle} strokeWidth={2} />
          <TextInput
            className="min-w-0 flex-1 text-control text-ink"
            value={keyword}
            onChangeText={setKeyword}
            placeholder="搜索标题、内容、文件名、来源"
            placeholderTextColor={colors.placeholder}
            returnKeyType="search"
            accessibilityLabel="搜索收藏"
          />
          {keyword !== "" && (
            <Pressable className="-mr-2 h-10 w-10 items-center justify-center" onPress={() => setKeyword("")} accessibilityRole="button" accessibilityLabel="清空搜索">
              <Icon name="close" size={16} color={colors.placeholder} strokeWidth={2.4} />
            </Pressable>
          )}
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} className="-mx-4 mt-3 grow-0" contentContainerClassName="gap-2 px-4" keyboardShouldPersistTaps="handled">
          {FAVORITE_TYPES.map(({ value, label }) => {
            const selected = type === value;
            return (
              <Pressable
                key={value}
                className={`h-8 flex-row items-center gap-1 rounded-full px-3 ${selected ? "bg-ink" : "bg-fill"}`}
                onPress={() => setType(value)}
                accessibilityRole="tab"
                accessibilityState={{ selected }}
                accessibilityLabel={`${label} ${countOf(summary, value)}`}
              >
                <Text className={`text-secondary ${selected ? "font-semibold text-white" : "text-muted"}`}>{label}</Text>
                <Text className={`text-secondary opacity-70 ${selected ? "text-white" : "text-muted"}`}>{countOf(summary, value)}</Text>
              </Pressable>
            );
          })}
        </ScrollView>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} className="-mx-4 mt-2 grow-0" contentContainerClassName="items-center gap-2 px-4" keyboardShouldPersistTaps="handled">
          {tags.map(tag => {
            const selected = tagId === tag.id;
            return (
              <Pressable
                key={tag.id}
                className={`h-8 flex-row items-center gap-1 rounded-full border px-3 ${selected ? "border-primary600 bg-primary50" : "border-line"}`}
                onPress={() => setTagId(selected ? null : tag.id)}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                accessibilityLabel={`标签 ${tag.name} ${tag.count}`}
              >
                <Icon name="tag" size={14} color={selected ? colors.primary700 : colors.muted} strokeWidth={2} />
                <Text className={`text-secondary ${selected ? "font-semibold text-primary700" : "text-muted"}`}>{tag.name}</Text>
                <Text className={`text-secondary opacity-70 ${selected ? "text-primary700" : "text-muted"}`}>{tag.count}</Text>
              </Pressable>
            );
          })}
          {tags.length === 0 && <Text className="text-caption text-subtle">还没有标签</Text>}
          <Pressable className="h-8 justify-center rounded-full px-3" onPress={() => setManagingTags(true)} accessibilityRole="button" accessibilityLabel="管理标签">
            <Text className="text-secondary text-primary700">管理标签</Text>
          </Pressable>
        </ScrollView>
      </View>
      <View className="min-h-0 flex-1 bg-canvas">{content()}</View>
      {picked && (
        <View className="flex-row gap-2 border-t border-divider bg-surface px-4 py-2.5">
          <Button className="flex-1" variant="secondary" label="设置标签" disabled={!picked.length} onPress={() => setTagging(picked)} />
          <Button className="flex-1" variant="danger" label="删除" accessibilityLabel="删除所选" disabled={!picked.length} onPress={() => setDeleting(picked)} />
        </View>
      )}
      {/* 详情盖住了页面，详情打开时提示显示在详情里。 */}
      <Toast text={detail ? "" : toast.text} />
      {menuFor && <ActionSheet items={menuItems(menuFor)} onClose={() => setMenuFor(null)} />}
      {sorting && (
        <ActionSheet
          title="排序方式"
          items={(Object.keys(SORT_LABELS) as Sort[]).map(key => ({
            label: SORT_LABELS[key],
            onPress: () => {
              setSorting(false);
              setSort(key);
            },
          }))}
          onClose={() => setSorting(false)}
        />
      )}
      {managingTags && <TagManager tags={tags} onCreate={createTag} onDelete={tag => void removeTag(tag)} onClose={() => setManagingTags(false)} />}
      {deleting && (
        <ConfirmDialog
          message={picked ? `删除选中的 ${deleting.length} 项收藏？` : "删除这条收藏？删除后不可恢复，原消息不受影响。"}
          confirmLabel="删除"
          onConfirm={() => {
            setDeleting(null);
            void remove(deleting);
          }}
          onCancel={() => setDeleting(null)}
        />
      )}
      {detail ? (
        <FavoriteDetail
          item={detail}
          toastText={toast.text}
          onToast={toast.show}
          onLoaded={replaceItem}
          onGone={() => {
            setItems(current => current.filter(item => item.id !== detail.id));
            refreshSummary();
          }}
          onDelete={() => void remove([detail.id])}
          onEditNote={() => setEditing(detail)}
          onEditTag={() => setTagging([detail.id])}
          onClearTag={() => void applyTag([detail.id], "").catch(error => toast.show(describeError(error)))}
          onClose={() => setDetailId(null)}
        >
          {forms}
        </FavoriteDetail>
      ) : (
        forms
      )}
    </SafeAreaView>
  );
}
