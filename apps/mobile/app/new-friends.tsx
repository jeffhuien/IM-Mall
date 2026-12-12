// 新的朋友页，对应 apps/web/src/pages/friends.vue 的“新的朋友”：收到和发出的好友申请，同意、拒绝、重新申请。
import { type FriendRequest, listFriendRequests } from "@im-mall/api-client";
import { useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { AddFriendDialog } from "../src/components/AddFriendDialog";
import { Avatar } from "../src/components/ui/Avatar";
import { formatListTime } from "../src/conversation";
import { describeError, describeFriendError, isConflict } from "../src/errors";
import { type RequestRow, otherOf, sortRequests, statusOf } from "../src/friendRequests";
import { useFriendsStore } from "../src/stores/friends";
import { colors } from "../src/theme";

const PAGE_SIZE = 20;

type Direction = RequestRow["dir"];
/** 收到的、发出的各自按游标分页；next 为 null 表示已加载完。 */
type Feed = { rows: FriendRequest[]; next: string | null };
const emptyFeed: Feed = { rows: [], next: null };

export default function NewFriendsScreen() {
  const router = useRouter();
  const [received, setReceived] = useState<Feed>(emptyFeed);
  const [sent, setSent] = useState<Feed>(emptyFeed);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [loadError, setLoadError] = useState("");
  const [loadingMore, setLoadingMore] = useState(false);
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  /** 正在处理的申请（同意、拒绝进行中），避免重复点击。 */
  const [handling, setHandling] = useState<string | null>(null);
  const [reapplying, setReapplying] = useState<FriendRequest | null>(null);
  /** 最近一次加载的序号：旧请求返回后丢弃。 */
  const loadId = useRef(0);

  // 从第一页重新加载。已有数据时不显示转圈（实时更新、操作之后刷新）。
  const reload = useCallback(async (silent: boolean) => {
    const id = ++loadId.current;
    if (!silent) setStatus("loading");
    try {
      const [inbox, outbox] = await Promise.all([listFriendRequests({ direction: "received", limit: PAGE_SIZE }), listFriendRequests({ direction: "sent", limit: PAGE_SIZE })]);
      if (id !== loadId.current) return;
      setReceived({ rows: inbox.rows, next: inbox.hasMore ? inbox.nextCursor : null });
      setSent({ rows: outbox.rows, next: outbox.hasMore ? outbox.nextCursor : null });
      setLoadError("");
      setStatus("ready");
    } catch (e) {
      if (id !== loadId.current) return;
      setLoadError(describeError(e));
      setStatus(prev => (prev === "ready" ? prev : "error"));
    }
  }, []);

  // 进入页面时加载；收到新申请（待处理数变化）、申请被同意（好友列表变化）时实时刷新。
  const pending = useFriendsStore(state => state.pendingReceived);
  const friendCount = useFriendsStore(state => state.friends.length);
  const first = useRef(true);
  useEffect(() => {
    void reload(!first.current);
    first.current = false;
  }, [reload, pending, friendCount]);

  async function loadMore() {
    if (loadingMore) return;
    setLoadingMore(true);
    setLoadError("");
    try {
      const [more, moreSent] = await Promise.all([
        received.next ? listFriendRequests({ direction: "received", cursor: received.next, limit: PAGE_SIZE }) : null,
        sent.next ? listFriendRequests({ direction: "sent", cursor: sent.next, limit: PAGE_SIZE }) : null,
      ]);
      if (more) setReceived(prev => ({ rows: [...prev.rows, ...more.rows.filter(row => !prev.rows.some(old => old.id === row.id))], next: more.hasMore ? more.nextCursor : null }));
      if (moreSent) setSent(prev => ({ rows: [...prev.rows, ...moreSent.rows.filter(row => !prev.rows.some(old => old.id === row.id))], next: moreSent.hasMore ? moreSent.nextCursor : null }));
    } catch (e) {
      setLoadError(describeError(e));
    } finally {
      setLoadingMore(false);
    }
  }

  function setRequestStatus(direction: Direction, id: string, next: FriendRequest["status"]) {
    const update = (feed: Feed): Feed => ({ ...feed, rows: feed.rows.map(row => (row.id === id ? { ...row, status: next } : row)) });
    if (direction === "received") setReceived(update);
    else setSent(update);
  }

  async function decide(request: FriendRequest, decision: "accepted" | "rejected") {
    if (handling) return;
    setHandling(request.id);
    setActionError("");
    setNotice("");
    try {
      await useFriendsStore.getState().handle(request.id, decision);
      setRequestStatus("received", request.id, decision);
      if (decision === "accepted") setNotice(`已添加 ${request.requester.displayName} 为好友，可以开始聊天了`);
    } catch (e) {
      setActionError(describeFriendError(e));
      if (isConflict(e)) void reload(true);
    } finally {
      setHandling(null);
    }
  }

  function onReapplied(request: FriendRequest) {
    setReapplying(null);
    setActionError("");
    setNotice(request.status === "accepted" ? "对方也向你发送过申请，已直接成为好友" : "好友申请已发送，等待对方验证");
    void reload(true);
  }

  const rows = sortRequests([...received.rows.map(request => ({ request, dir: "received" as const })), ...sent.rows.map(request => ({ request, dir: "sent" as const }))]);
  const hasMore = received.next !== null || sent.next !== null;

  function renderRow({ request, dir }: RequestRow) {
    const other = otherOf({ request, dir });
    const state = statusOf({ request, dir });
    const busy = handling === request.id;
    return (
      <View style={styles.row}>
        <Avatar name={other.displayName} url={other.avatarUrl ?? null} size={44} />
        <View style={styles.body}>
          <Text style={styles.name} numberOfLines={1}>
            {other.displayName}
          </Text>
          <Text style={styles.message} numberOfLines={2}>
            {dir === "received" ? "请求添加你为好友" : "你发出的申请"}
            {request.message ? `：${request.message}` : ""}
          </Text>
          <Text style={styles.time}>{formatListTime(request.createdAt)}</Text>
        </View>
        {dir === "received" && request.status === "pending" ? (
          <View style={styles.actions}>
            <Pressable
              style={[styles.reject, busy && styles.disabled]}
              onPress={() => void decide(request, "rejected")}
              disabled={busy}
              accessibilityRole="button"
              accessibilityLabel={`拒绝 ${other.displayName}`}
            >
              <Text style={styles.rejectText}>拒绝</Text>
            </Pressable>
            <Pressable
              style={[styles.accept, busy && styles.disabled]}
              onPress={() => void decide(request, "accepted")}
              disabled={busy}
              accessibilityRole="button"
              accessibilityLabel={`同意 ${other.displayName}`}
            >
              <Text style={styles.acceptText}>同意</Text>
            </Pressable>
          </View>
        ) : (
          <View style={styles.actions}>
            <Text style={[styles.state, state.danger && styles.danger]}>{state.label}</Text>
            {dir === "sent" && request.status === "rejected" && (
              <Pressable style={styles.accept} onPress={() => setReapplying(request)} accessibilityRole="button" accessibilityLabel={`重新申请 ${other.displayName}`}>
                <Text style={styles.acceptText}>重新申请</Text>
              </Pressable>
            )}
          </View>
        )}
      </View>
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
          <Text style={styles.emptyTitle}>好友申请加载失败</Text>
          <Text style={styles.emptyText}>{loadError}</Text>
          <Pressable style={styles.retry} onPress={() => void reload(false)} accessibilityRole="button" accessibilityLabel="重试">
            <Text style={styles.retryText}>重试</Text>
          </Pressable>
        </View>
      );
    return (
      <FlatList
        data={rows}
        keyExtractor={row => row.request.id}
        renderItem={({ item }) => renderRow(item)}
        contentContainerStyle={rows.length ? undefined : styles.emptyList}
        ListHeaderComponent={
          <>
            {loadError !== "" && <Text style={styles.error}>{loadError}</Text>}
            {actionError !== "" && <Text style={styles.error}>{actionError}</Text>}
            {notice !== "" && <Text style={styles.notice}>{notice}</Text>}
          </>
        }
        ListEmptyComponent={
          <View style={styles.center}>
            <Text style={styles.emptyTitle}>还没有好友申请</Text>
          </View>
        }
        ListFooterComponent={
          hasMore ? (
            <Pressable style={styles.more} onPress={() => void loadMore()} disabled={loadingMore} accessibilityRole="button" accessibilityLabel="加载更多">
              <Text style={styles.moreText}>{loadingMore ? "加载中…" : "加载更多"}</Text>
            </Pressable>
          ) : undefined
        }
      />
    );
  }

  return (
    <SafeAreaView style={styles.page}>
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} hitSlop={12} accessibilityRole="button" accessibilityLabel="返回">
          <Text style={styles.back}>‹</Text>
        </Pressable>
        <Text style={styles.title}>新的朋友</Text>
      </View>
      {content()}
      {reapplying && <AddFriendDialog target={reapplying.addressee} onClose={() => setReapplying(null)} onSent={onReapplied} onFailed={e => isConflict(e) && void reload(true)} />}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  header: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.border },
  back: { fontSize: 32, lineHeight: 32, color: colors.primary },
  title: { flex: 1, fontSize: 17, fontWeight: "600", color: colors.text },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 10 },
  body: { flex: 1, gap: 2 },
  name: { fontSize: 15, color: colors.text },
  message: { fontSize: 13, color: colors.muted },
  time: { fontSize: 12, color: colors.muted },
  actions: { alignItems: "flex-end", gap: 6 },
  state: { fontSize: 13, color: colors.muted },
  danger: { color: colors.danger },
  accept: { backgroundColor: colors.primary, borderRadius: 8, paddingHorizontal: 14, paddingVertical: 6 },
  acceptText: { color: "#ffffff", fontSize: 13, fontWeight: "600" },
  reject: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 14, paddingVertical: 6 },
  rejectText: { color: colors.text, fontSize: 13 },
  disabled: { opacity: 0.5 },
  error: { fontSize: 13, color: colors.danger, backgroundColor: colors.dangerLight, paddingHorizontal: 16, paddingVertical: 8 },
  notice: { fontSize: 13, color: colors.success, paddingHorizontal: 16, paddingVertical: 8 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 8, padding: 24 },
  emptyList: { flexGrow: 1 },
  emptyTitle: { fontSize: 15, fontWeight: "600", color: colors.text },
  emptyText: { fontSize: 13, color: colors.muted, textAlign: "center" },
  retry: { marginTop: 8, backgroundColor: colors.primary, borderRadius: 8, paddingHorizontal: 24, paddingVertical: 10 },
  retryText: { color: "#ffffff", fontSize: 15, fontWeight: "600" },
  more: { alignItems: "center", paddingVertical: 14 },
  moreText: { fontSize: 14, color: colors.primary },
});
