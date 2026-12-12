// 通知中心页，对应 apps/web/src/components/NotificationPanel.vue：列表、游标分页、逐条与全部已读，点击进入群聊。
import type { Notification } from "@im-mall/api-client";
import { useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Avatar } from "../src/components/ui/Avatar";
import { formatListTime } from "../src/conversation";
import { describeError } from "../src/errors";
import { notificationText } from "../src/notifications";
import { useConversationsStore } from "../src/stores/conversations";
import { useNotificationsStore } from "../src/stores/notifications";
import { colors } from "../src/theme";

export default function NotificationsScreen() {
  const router = useRouter();
  const items = useNotificationsStore(state => state.items);
  const loaded = useNotificationsStore(state => state.loaded);
  const loading = useNotificationsStore(state => state.loading);
  const hasMore = useNotificationsStore(state => state.hasMore);
  const unreadCount = useNotificationsStore(state => state.unreadCount);
  /** 第一页或下一页加载失败的原因。 */
  const [error, setError] = useState("");
  /** 点了已退出、被移出后不在列表里的群聊的通知。 */
  const [gone, setGone] = useState(false);

  const loadFirst = useCallback(() => {
    setError("");
    useNotificationsStore
      .getState()
      .loadFirst()
      .catch(e => setError(describeError(e)));
  }, []);

  // 第一次打开时加载第一页；之后靠实时事件和重连刷新保持最新。
  useEffect(() => {
    if (!useNotificationsStore.getState().loaded) loadFirst();
  }, [loadFirst]);

  function loadMore() {
    setError("");
    useNotificationsStore
      .getState()
      .loadMore()
      .catch(e => setError(describeError(e)));
  }

  /** 点一条通知：标为已读，打开对应的群聊；@ 通知还要定位到那条消息。已不在群里时只提示。 */
  function open(n: Notification) {
    void useNotificationsStore.getState().markRead(n.id);
    const id = n.conversation.id;
    const found = useConversationsStore.getState().conversations.some(c => c.id === id);
    setGone(!found);
    if (!found) return;
    if (n.type === "mention" && n.message && !n.message.recalled) useNotificationsStore.getState().setJumpTarget({ conversationId: id, messageId: n.message.id, seq: n.message.seq });
    router.push(`/chat/${id}`);
  }

  function renderItem({ item }: { item: Notification }) {
    const text = notificationText(item);
    return (
      <Pressable style={[styles.row, !item.readAt && styles.unreadRow]} onPress={() => open(item)} accessibilityRole="button" accessibilityLabel={item.readAt ? text : `未读，${text}`}>
        <Avatar name={item.actor.displayName} url={item.actor.avatarUrl ?? null} size={40} />
        <View style={styles.body}>
          <Text style={styles.text}>{text}</Text>
          <Text style={styles.time}>{formatListTime(item.createdAt)}</Text>
        </View>
        {!item.readAt && <View style={styles.dot} testID="unread-dot" />}
      </Pressable>
    );
  }

  function footer() {
    if (loading) return <Text style={styles.footer}>加载中…</Text>;
    if (hasMore)
      return (
        <Pressable style={styles.more} onPress={loadMore} accessibilityRole="button" accessibilityLabel="加载更多">
          <Text style={styles.moreText}>加载更多</Text>
        </Pressable>
      );
    return items.length ? <Text style={styles.footer}>没有更早的通知了</Text> : undefined;
  }

  function content() {
    if (!loaded) {
      if (!error)
        return (
          <View style={styles.center}>
            <ActivityIndicator size="large" color={colors.primary} />
          </View>
        );
      return (
        <View style={styles.center}>
          <Text style={styles.emptyTitle}>通知加载失败</Text>
          <Text style={styles.emptyText}>{error}</Text>
          <Pressable style={styles.retry} onPress={loadFirst} accessibilityRole="button" accessibilityLabel="重试">
            <Text style={styles.retryText}>重试</Text>
          </Pressable>
        </View>
      );
    }
    return (
      <FlatList
        testID="notification-list"
        data={items}
        keyExtractor={item => item.id}
        renderItem={renderItem}
        onEndReached={loadMore}
        onEndReachedThreshold={0.5}
        contentContainerStyle={items.length ? undefined : styles.emptyList}
        ListHeaderComponent={error ? <Text style={styles.error}>{error}</Text> : undefined}
        ListEmptyComponent={
          <View style={styles.center}>
            <Text style={styles.emptyText}>暂无通知</Text>
          </View>
        }
        ListFooterComponent={footer()}
      />
    );
  }

  return (
    <SafeAreaView style={styles.page}>
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} hitSlop={12} accessibilityRole="button" accessibilityLabel="返回">
          <Text style={styles.back}>‹</Text>
        </Pressable>
        <Text style={styles.title}>通知</Text>
        <Pressable
          onPress={() => void useNotificationsStore.getState().markAllRead()}
          disabled={!unreadCount}
          hitSlop={12}
          accessibilityRole="button"
          accessibilityLabel="全部已读"
          accessibilityState={{ disabled: !unreadCount }}
        >
          <Text style={[styles.readAll, !unreadCount && styles.disabled]}>全部已读</Text>
        </Pressable>
      </View>
      {gone && (
        <Text style={styles.error} accessibilityRole="alert">
          你已不在这个群聊中
        </Text>
      )}
      {content()}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  header: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.border },
  back: { fontSize: 32, lineHeight: 32, color: colors.primary },
  title: { flex: 1, fontSize: 17, fontWeight: "600", color: colors.text },
  readAll: { fontSize: 14, color: colors.primary },
  disabled: { opacity: 0.4 },
  row: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingHorizontal: 16, paddingVertical: 12 },
  unreadRow: { backgroundColor: colors.primaryLight },
  body: { flex: 1, gap: 4 },
  text: { fontSize: 14, lineHeight: 20, color: colors.text },
  time: { fontSize: 12, color: colors.muted },
  dot: { width: 8, height: 8, marginTop: 6, borderRadius: 4, backgroundColor: colors.danger },
  error: { fontSize: 13, color: colors.danger, backgroundColor: colors.dangerLight, paddingHorizontal: 16, paddingVertical: 8 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 8, padding: 24 },
  emptyList: { flexGrow: 1 },
  emptyTitle: { fontSize: 15, fontWeight: "600", color: colors.text },
  emptyText: { fontSize: 13, color: colors.muted, textAlign: "center" },
  retry: { marginTop: 8, backgroundColor: colors.primary, borderRadius: 8, paddingHorizontal: 24, paddingVertical: 10 },
  retryText: { color: "#ffffff", fontSize: 15, fontWeight: "600" },
  more: { alignItems: "center", paddingVertical: 14 },
  moreText: { fontSize: 14, color: colors.primary },
  footer: { paddingVertical: 14, textAlign: "center", fontSize: 12, color: colors.muted },
});
