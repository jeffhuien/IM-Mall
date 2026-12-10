// “收藏”标签，对应 apps/web/src/pages/favorites.vue：分类与数量、关键词搜索、游标分页、详情、单条与多选删除。
// 标签与笔记的新建、编辑由 M15 补充。数据只在本页使用，不放进 store。
import { type Favorite, type FavoriteSummary, deleteFavorites, getFavoriteSummary, listFavorites } from "@im-mall/api-client";
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, FlatList, Image, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { formatFileSize } from "../../src/attachments";
import { ConfirmDialog, type MenuItem, MessageMenu } from "../../src/components/Dialogs";
import { FavoriteDetail, type Notice, NoticeBanner, copyFavorite } from "../../src/components/FavoriteDetail";
import { describeError } from "../../src/errors";
import { FAVORITE_TYPES, type FavoriteFilter, canCopy, countOf, savedAtOf } from "../../src/favorites";
import { colors } from "../../src/theme";

const PAGE_SIZE = 20;
/** 一次最多删除的条数，与接口的上限相同。 */
const BATCH_MAX = 100;
const SEARCH_DELAY_MS = 300;

/** 列表中的一条：按类型显示摘要，下面是来源和收藏时间。 */
function FavoriteContent({ item }: { item: Favorite }) {
  const image = item.file?.thumbnailUrl ?? item.file?.url;
  return (
    <>
      {!item.recalled && item.type === "image" && (image ? <Image testID="favorite-thumbnail" source={{ uri: image }} style={styles.thumbnail} /> : <View style={styles.thumbnail} />)}
      <View style={styles.body}>
        {item.recalled ? (
          <Text style={styles.recalled}>原消息已撤回</Text>
        ) : (
          <>
            {item.type !== "text" && (
              <Text style={item.type === "image" ? styles.sub : styles.name} numberOfLines={1}>
                {item.title}
              </Text>
            )}
            {item.type === "text" && (
              <Text style={styles.text} numberOfLines={3}>
                {item.content}
              </Text>
            )}
            {(item.type === "note" || item.type === "link") && (
              <Text style={styles.sub} numberOfLines={item.type === "note" ? 2 : 1}>
                {item.content}
              </Text>
            )}
            {item.type === "file" && <Text style={styles.sub}>{item.file ? formatFileSize(item.file.size) : "文件暂不可用"}</Text>}
          </>
        )}
        <Text style={styles.meta} numberOfLines={1}>
          {item.source} · {savedAtOf(item)}
        </Text>
      </View>
    </>
  );
}

export default function FavoritesTab() {
  const [summary, setSummary] = useState<FavoriteSummary | null>(null);
  const [type, setType] = useState<FavoriteFilter>("all");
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
  /** 等待二次确认删除的 id。 */
  const [deleting, setDeleting] = useState<string[] | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  /** 筛选条件变了以后，旧请求的结果直接丢弃。 */
  const requestSeq = useRef(0);
  const busyMore = useRef(false);

  useEffect(() => {
    const timer = setTimeout(() => setQuery(keyword.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [keyword]);

  // 成功提示 2 秒后消失；失败原因保留到下一次操作。
  useEffect(() => {
    if (!notice || notice.error) return;
    const timer = setTimeout(() => setNotice(null), 2000);
    return () => clearTimeout(timer);
  }, [notice]);

  const refreshSummary = useCallback(() => {
    getFavoriteSummary()
      .then(setSummary)
      .catch(error => setNotice({ text: describeError(error), error: true }));
  }, []);

  const fetchPage = useCallback((from: string | null) => listFavorites({ type: type === "all" ? undefined : type, q: query || undefined, cursor: from, limit: PAGE_SIZE }), [type, query]);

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

  // 每次进入收藏页都重新加载（D10：没有实时同步），分类或关键词变化时也一样。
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
      setNotice({ text: describeError(error), error: true });
      return;
    }
    setItems(current => current.filter(item => !ids.includes(item.id)));
    setDetailId(null);
    setPicked(current => current && current.filter(id => !ids.includes(id)));
    setNotice({ text: `已删除 ${ids.length} 项收藏`, error: false });
    refreshSummary();
    // 已加载的都删完了但后面还有：重新加载，避免显示成“还没有收藏”。
    if (cursor && items.every(item => ids.includes(item.id))) void reload();
  }

  function togglePick(id: string) {
    setPicked(current => current && (current.includes(id) ? current.filter(x => x !== id) : [...current, id]));
  }
  const allPicked = !!picked && items.length > 0 && items.every(item => picked.includes(item.id));

  function openDetail(id: string) {
    setNotice(null);
    setDetailId(id);
  }

  function menuItems(item: Favorite): MenuItem[] {
    const copy: MenuItem = {
      label: "复制",
      onPress: () => {
        setMenuFor(null);
        void copyFavorite(item).then(setNotice);
      },
    };
    const del: MenuItem = {
      label: "删除",
      danger: true,
      onPress: () => {
        setMenuFor(null);
        setDeleting([item.id]);
      },
    };
    return canCopy(item) ? [copy, del] : [del];
  }

  const detail = items.find(item => item.id === detailId);

  function renderItem({ item }: { item: Favorite }) {
    const label = item.recalled ? "原消息已撤回" : item.title;
    const checked = picked?.includes(item.id);
    return (
      <Pressable
        style={[styles.row, checked && styles.rowPicked]}
        onPress={() => (picked ? togglePick(item.id) : openDetail(item.id))}
        onLongPress={picked ? undefined : () => setMenuFor(item)}
        accessibilityRole={picked ? "checkbox" : "button"}
        accessibilityState={picked ? { checked } : undefined}
        accessibilityLabel={picked ? `选择收藏：${label}` : `查看收藏：${label}`}
      >
        {picked && <Text style={styles.check}>{checked ? "☑" : "☐"}</Text>}
        <FavoriteContent item={item} />
      </Pressable>
    );
  }

  function footer() {
    if (loadingMore) return <ActivityIndicator style={styles.footer} color={colors.primary} />;
    if (!cursor) return undefined;
    return (
      <Pressable style={styles.footer} onPress={() => void loadMore()} accessibilityRole="button" accessibilityLabel="加载更多">
        {moreError !== "" && <Text style={styles.footerError}>{moreError}</Text>}
        <Text style={styles.link}>加载更多</Text>
      </Pressable>
    );
  }

  function content() {
    if (status === "loading")
      return (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={colors.primary} />
        </View>
      );
    if (status === "error")
      return (
        <View style={styles.center}>
          <Text style={styles.emptyTitle}>收藏加载失败</Text>
          <Text style={styles.emptyText}>{loadError}</Text>
          <Pressable style={styles.retry} onPress={() => void reload()} accessibilityRole="button" accessibilityLabel="重试">
            <Text style={styles.retryText}>重试</Text>
          </Pressable>
        </View>
      );
    return (
      <FlatList
        testID="favorite-list"
        data={items}
        extraData={picked}
        keyExtractor={item => item.id}
        renderItem={renderItem}
        onEndReached={() => void loadMore()}
        onEndReachedThreshold={0.5}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={items.length ? undefined : styles.emptyList}
        ListEmptyComponent={
          <View style={styles.center}>
            <Text style={styles.emptyTitle}>{query ? `没有找到“${query}”` : "这里还没有收藏"}</Text>
            {!query && <Text style={styles.emptyText}>在聊天中长按消息，选择“收藏”</Text>}
          </View>
        }
        ListFooterComponent={footer()}
      />
    );
  }

  return (
    <SafeAreaView style={styles.page} edges={["top"]}>
      <View style={styles.header}>
        <Text style={styles.title}>收藏</Text>
        <Pressable onPress={() => setPicked(current => (current ? null : []))} hitSlop={12} accessibilityRole="button" accessibilityLabel={picked ? "完成" : "多选"}>
          <Text style={styles.link}>{picked ? "完成" : "多选"}</Text>
        </Pressable>
      </View>
      <TextInput style={styles.search} value={keyword} onChangeText={setKeyword} placeholder="搜索收藏" placeholderTextColor={colors.muted} returnKeyType="search" accessibilityLabel="搜索收藏" />
      <View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.types} keyboardShouldPersistTaps="handled">
          {FAVORITE_TYPES.map(({ value, label }) => (
            <Pressable
              key={value}
              style={[styles.type, type === value && styles.typeActive]}
              onPress={() => setType(value)}
              accessibilityRole="tab"
              accessibilityState={{ selected: type === value }}
              accessibilityLabel={`${label} ${countOf(summary, value)}`}
            >
              <Text style={[styles.typeText, type === value && styles.typeTextActive]}>
                {label} {countOf(summary, value)}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      </View>
      <NoticeBanner notice={detail ? null : notice} />
      {picked && (
        <View style={styles.toolbar}>
          <Pressable
            onPress={() => setPicked(allPicked ? [] : items.slice(0, BATCH_MAX).map(item => item.id))}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={allPicked ? "取消全选" : "全选"}
          >
            <Text style={styles.link}>{allPicked ? "取消全选" : "全选"}</Text>
          </Pressable>
          <Text style={styles.selected}>已选 {picked.length} 项</Text>
          <Pressable
            onPress={() => setDeleting(picked)}
            disabled={!picked.length}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="删除所选"
            accessibilityState={{ disabled: !picked.length }}
          >
            <Text style={[styles.danger, !picked.length && styles.disabled]}>删除</Text>
          </Pressable>
        </View>
      )}
      {content()}
      {menuFor && <MessageMenu items={menuItems(menuFor)} onClose={() => setMenuFor(null)} />}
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
      {detail && (
        <FavoriteDetail
          item={detail}
          notice={notice}
          onNotice={setNotice}
          onLoaded={fresh => setItems(current => current.map(item => (item.id === fresh.id ? fresh : item)))}
          onGone={() => {
            setItems(current => current.filter(item => item.id !== detail.id));
            refreshSummary();
          }}
          onDelete={() => void remove([detail.id])}
          onClose={() => setDetailId(null)}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16, paddingVertical: 12 },
  title: { fontSize: 20, fontWeight: "700", color: colors.text },
  link: { fontSize: 14, color: colors.primary },
  search: { marginHorizontal: 16, borderRadius: 18, backgroundColor: colors.bubbleOther, paddingHorizontal: 14, paddingVertical: 8, fontSize: 15, color: colors.text },
  types: { gap: 8, paddingHorizontal: 16, paddingVertical: 10 },
  type: { borderRadius: 16, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 12, paddingVertical: 6 },
  typeActive: { borderColor: colors.primary, backgroundColor: colors.primaryLight },
  typeText: { fontSize: 13, color: colors.muted },
  typeTextActive: { color: colors.primaryDark, fontWeight: "600" },
  toolbar: { flexDirection: "row", alignItems: "center", gap: 16, backgroundColor: colors.primaryLight, paddingHorizontal: 16, paddingVertical: 8 },
  selected: { flex: 1, fontSize: 13, color: colors.muted },
  danger: { fontSize: 14, color: colors.danger },
  disabled: { opacity: 0.4 },
  row: { flexDirection: "row", gap: 12, paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  rowPicked: { backgroundColor: colors.primaryLight },
  check: { fontSize: 18, color: colors.primary },
  thumbnail: { width: 72, height: 72, borderRadius: 8, backgroundColor: colors.border },
  body: { flex: 1, gap: 4 },
  name: { fontSize: 15, fontWeight: "600", color: colors.text },
  text: { fontSize: 15, lineHeight: 21, color: colors.text },
  sub: { fontSize: 13, color: colors.muted },
  recalled: { fontSize: 15, color: colors.muted },
  meta: { fontSize: 12, color: colors.muted },
  footer: { alignItems: "center", gap: 4, paddingVertical: 14 },
  footerError: { fontSize: 12, color: colors.danger },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 8, padding: 24 },
  emptyList: { flexGrow: 1 },
  emptyTitle: { fontSize: 15, fontWeight: "600", color: colors.text },
  emptyText: { fontSize: 13, color: colors.muted, textAlign: "center" },
  retry: { marginTop: 8, backgroundColor: colors.primary, borderRadius: 8, paddingHorizontal: 24, paddingVertical: 10 },
  retryText: { color: "#ffffff", fontSize: 15, fontWeight: "600" },
});
