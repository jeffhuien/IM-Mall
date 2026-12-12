// 新的朋友页，对应 apps/web/src/pages/friends.vue 的“新的朋友”：收到和发出的好友申请，同意、拒绝、重新申请。原型：ui-design/mobile/new-friends.html。
import { type FriendRequest, listFriendRequests } from "@im-mall/api-client";
import { useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { FlatList, Pressable, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { AddFriendDialog } from "../src/components/AddFriendDialog";
import { Avatar } from "../src/components/ui/Avatar";
import { Button } from "../src/components/ui/Button";
import { Icon } from "../src/components/ui/Icon";
import { IconButton } from "../src/components/ui/IconButton";
import { PushHeader } from "../src/components/ui/PushHeader";
import { Segmented } from "../src/components/ui/Segmented";
import { formatListTime } from "../src/conversation";
import { describeError, describeFriendError, isConflict } from "../src/errors";
import { type RequestRow, otherOf, sortRequests, statusOf } from "../src/friendRequests";
import { useFriendsStore } from "../src/stores/friends";
import { colors } from "../src/tokens";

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
  const [tab, setTab] = useState<Direction>("received");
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

  /** 加载当前标签下一页（收到的、发出的各自分页）。 */
  async function loadMore() {
    const feed = tab === "received" ? received : sent;
    if (loadingMore || !feed.next) return;
    setLoadingMore(true);
    setLoadError("");
    try {
      const more = await listFriendRequests({ direction: tab, cursor: feed.next, limit: PAGE_SIZE });
      const append = (prev: Feed): Feed => ({ rows: [...prev.rows, ...more.rows.filter(row => !prev.rows.some(old => old.id === row.id))], next: more.hasMore ? more.nextCursor : null });
      if (tab === "received") setReceived(append);
      else setSent(append);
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

  const feed = tab === "received" ? received : sent;
  const rows = sortRequests(feed.rows.map(request => ({ request, dir: tab })));
  const pendingCount = received.rows.filter(row => row.status === "pending").length;

  function renderRow({ request, dir }: RequestRow) {
    const other = otherOf({ request, dir });
    const state = statusOf({ request, dir });
    const busy = handling === request.id;
    return (
      <View className="flex-row items-start gap-3 border-b border-divider bg-surface px-4 py-3">
        <Avatar name={other.displayName} url={other.avatarUrl ?? null} size={48} />
        <View className="min-w-0 flex-1 gap-0.5">
          <View className="flex-row items-center gap-2">
            <Text className="flex-shrink text-body font-semibold text-ink" numberOfLines={1}>
              {other.displayName}
            </Text>
            <Text className="flex-none text-meta text-placeholder">{formatListTime(request.createdAt)}</Text>
          </View>
          <Text className="text-secondary text-subtle" numberOfLines={2}>
            {dir === "received" ? "请求添加你为好友" : "你发出的申请"}
            {request.message ? `：${request.message}` : ""}
          </Text>
          {dir === "received" && request.status === "pending" && (
            <View className="mt-2 flex-row gap-2">
              <Button label="拒绝" variant="secondary" compact className="flex-1" disabled={busy} accessibilityLabel={`拒绝 ${other.displayName}`} onPress={() => void decide(request, "rejected")} />
              <Button label="同意" compact className="flex-1" disabled={busy} accessibilityLabel={`同意 ${other.displayName}`} onPress={() => void decide(request, "accepted")} />
            </View>
          )}
          {dir === "sent" && request.status === "rejected" && (
            <View className="mt-2 flex-row">
              <Button label="重新申请" variant="secondary" compact accessibilityLabel={`重新申请 ${other.displayName}`} onPress={() => setReapplying(request)} />
            </View>
          )}
        </View>
        {!(dir === "received" && request.status === "pending") && <Text className={`mt-0.5 flex-none text-caption ${state.danger ? "text-danger" : "text-subtle"}`}>{state.label}</Text>}
      </View>
    );
  }

  function content() {
    if (status === "loading")
      return (
        <View className="mt-2 bg-surface" accessibilityLabel="加载中" accessibilityState={{ busy: true }}>
          {Array.from({ length: 4 }, (_, index) => (
            <View key={index} className="flex-row items-center gap-3 px-4 py-3">
              <View className="h-12 w-12 animate-pulse rounded-full bg-fill" />
              <View className="flex-1 gap-2">
                <View className="h-3.5 w-1/3 animate-pulse rounded bg-fill" />
                <View className="h-3 w-2/3 animate-pulse rounded bg-fill" />
              </View>
            </View>
          ))}
        </View>
      );
    if (status === "error")
      return (
        <View className="items-center gap-2 px-6 py-14">
          <Text className="text-body font-semibold text-ink">好友申请加载失败</Text>
          <Text className="text-center text-caption text-subtle">{loadError}</Text>
          <Button label="重试" className="mt-2 px-8" onPress={() => void reload(false)} />
        </View>
      );
    return (
      <FlatList
        className="flex-1"
        data={rows}
        keyExtractor={row => row.request.id}
        renderItem={({ item }) => renderRow(item)}
        ListHeaderComponent={
          <>
            {loadError !== "" && <Text className="bg-dangerBg px-4 py-2 text-caption text-danger">{loadError}</Text>}
            {actionError !== "" && <Text className="bg-dangerBg px-4 py-2 text-caption text-danger">{actionError}</Text>}
            {notice !== "" && <Text className="px-4 py-2 text-caption text-success">{notice}</Text>}
          </>
        }
        ListEmptyComponent={
          <View className="items-center px-8 py-20">
            <View className="h-20 w-20 items-center justify-center rounded-full bg-primary50">
              <Icon name="userPlus" size={40} color={colors.primary600} strokeWidth={1.5} />
            </View>
            <Text className="mt-4 text-body font-semibold text-ink">{tab === "received" ? "还没有好友申请" : "还没有发出过好友申请"}</Text>
            <Text className="mt-1 text-center text-caption text-subtle">{tab === "received" ? "有人申请加你时会出现在这里" : "搜索用户名或昵称，向对方发送申请"}</Text>
            {tab === "sent" && <Button label="添加好友" className="mt-6 w-[200px]" onPress={() => router.push("/add-friend")} />}
          </View>
        }
        ListFooterComponent={
          feed.next !== null ? (
            <Pressable className="items-center py-4" onPress={() => void loadMore()} disabled={loadingMore} accessibilityRole="button" accessibilityLabel="加载更多">
              <Text className="text-secondary font-semibold text-primary700">{loadingMore ? "加载中…" : "加载更多"}</Text>
            </Pressable>
          ) : undefined
        }
      />
    );
  }

  return (
    <SafeAreaView className="flex-1 bg-canvas">
      <View className="flex-1">
        <PushHeader title="新的朋友" right={<IconButton icon="userPlus" label="添加好友" onPress={() => router.push("/add-friend")} />} />
        <View className="bg-surface px-4 pb-3">
          <Segmented
            label="申请分类"
            value={tab}
            onChange={setTab}
            options={[
              { key: "received", label: "收到的", badge: pendingCount },
              { key: "sent", label: "发出的" },
            ]}
          />
        </View>
        {content()}
      </View>
      {reapplying && <AddFriendDialog target={reapplying.addressee} onClose={() => setReapplying(null)} onSent={onReapplied} onFailed={e => isConflict(e) && void reload(true)} />}
    </SafeAreaView>
  );
}
