// “联系人”标签的好友与群聊，对应 apps/web/src/pages/friends.vue 的好友列表：界面按手机习惯重新排版。
// 入口“新的朋友”（角标为待处理申请数）、“添加好友”进入各自的页面。
import type { Friend } from "@im-mall/api-client";
import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Avatar } from "../../src/components/ui/Avatar";
import { titleOf } from "../../src/conversation";
import { describeError } from "../../src/errors";
import { useConversationsStore } from "../../src/stores/conversations";
import { useFriendsStore } from "../../src/stores/friends";
import { colors } from "../../src/theme";

type Tab = "friends" | "groups";

function FriendRow({ friend, onPress }: { friend: Friend; onPress: () => void }) {
  return (
    <Pressable style={styles.row} onPress={onPress} accessibilityRole="button" accessibilityLabel={`${friend.displayName}，${friend.online ? "在线" : "离线"}`}>
      <Avatar name={friend.displayName} url={friend.avatarUrl} size={44} />
      <Text style={styles.name} numberOfLines={1}>
        {friend.displayName}
        {friend.isBot ? " 机器人" : ""}
      </Text>
      {friend.online && <View style={styles.onlineDot} testID="online-dot" />}
    </Pressable>
  );
}

export default function ContactsTab() {
  const router = useRouter();
  const status = useFriendsStore(state => state.status);
  const friends = useFriendsStore(state => state.friends);
  const pendingReceived = useFriendsStore(state => state.pendingReceived);
  const refresh = useFriendsStore(state => state.refresh);
  const conversations = useConversationsStore(state => state.conversations);
  const conversationsStatus = useConversationsStore(state => state.status);
  const refreshConversations = useConversationsStore(state => state.refresh);
  const kickedIds = useConversationsStore(state => state.kickedIds);
  const [tab, setTab] = useState<Tab>("friends");
  const [pulling, setPulling] = useState(false);
  const [error, setError] = useState("");

  // 当前加入的群：被移出的群聊还留在会话列表里（只读），不算“加入的群”。
  const groups = conversations.filter(item => item.type === "group" && !kickedIds.includes(item.id));

  // 进入页面时刷新一次（连接成功后 socket store 也会刷新，两者共用同一次请求）。
  useEffect(() => {
    refresh().catch(() => {});
  }, [refresh]);

  async function reload() {
    setError("");
    try {
      await refresh();
    } catch (e) {
      setError(describeError(e));
    }
  }

  async function pullToRefresh() {
    setPulling(true);
    await reload();
    setPulling(false);
  }

  const refreshControl = <RefreshControl refreshing={pulling} onRefresh={() => void pullToRefresh()} colors={[colors.primary]} />;

  function friendList() {
    if (status === "error" && !friends.length)
      return (
        <View style={styles.center}>
          <Text style={styles.emptyTitle}>好友加载失败</Text>
          {error !== "" && <Text style={styles.emptyText}>{error}</Text>}
          <Pressable style={styles.retry} onPress={() => void reload()} accessibilityRole="button">
            <Text style={styles.retryText}>重试</Text>
          </Pressable>
        </View>
      );
    if (status !== "ready" && !friends.length)
      return (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={colors.primary} />
        </View>
      );
    return (
      <FlatList
        data={friends}
        keyExtractor={item => item.id}
        renderItem={({ item }) => <FriendRow friend={item} onPress={() => router.push(`/friend/${item.id}`)} />}
        refreshControl={refreshControl}
        contentContainerStyle={friends.length ? undefined : styles.emptyList}
        ListHeaderComponent={error !== "" ? <Text style={styles.error}>{error}</Text> : undefined}
        ListEmptyComponent={
          <View style={styles.center}>
            <Text style={styles.emptyTitle}>还没有好友</Text>
            <Text style={styles.emptyText}>点上方“添加好友”找到你认识的人</Text>
          </View>
        }
      />
    );
  }

  // 群聊来自会话列表（与“消息”标签共用同一份数据）。
  function groupList() {
    if (conversationsStatus === "error" && !conversations.length)
      return (
        <View style={styles.center}>
          <Text style={styles.emptyTitle}>群聊加载失败</Text>
          <Pressable style={styles.retry} onPress={() => void refreshConversations().catch(() => {})} accessibilityRole="button">
            <Text style={styles.retryText}>重试</Text>
          </Pressable>
        </View>
      );
    if (conversationsStatus !== "ready" && !conversations.length)
      return (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={colors.primary} />
        </View>
      );
    return (
      <FlatList
        data={groups}
        keyExtractor={item => item.id}
        renderItem={({ item }) => (
          <Pressable style={styles.row} onPress={() => router.push(`/chat/${item.id}`)} accessibilityRole="button" accessibilityLabel={titleOf(item)}>
            <Avatar name={titleOf(item)} url={null} size={44} />
            <Text style={styles.name} numberOfLines={1}>
              {titleOf(item)}
            </Text>
            <Text style={styles.count}>{item.memberCount} 人</Text>
          </Pressable>
        )}
        refreshControl={refreshControl}
        contentContainerStyle={groups.length ? undefined : styles.emptyList}
        ListHeaderComponent={
          <Pressable style={styles.row} onPress={() => router.push("/group-create")} accessibilityRole="button" accessibilityLabel="发起群聊">
            <Text style={styles.entryIcon}>➕</Text>
            <Text style={styles.name}>发起群聊</Text>
          </Pressable>
        }
        ListEmptyComponent={
          <View style={styles.center}>
            <Text style={styles.emptyTitle}>还没有加入群聊</Text>
          </View>
        }
      />
    );
  }

  return (
    <SafeAreaView style={styles.page} edges={["top"]}>
      <Text style={styles.header}>联系人</Text>
      <Pressable style={styles.row} onPress={() => router.push("/new-friends")} accessibilityRole="button" accessibilityLabel="新的朋友">
        <Text style={styles.entryIcon}>🔔</Text>
        <Text style={styles.name}>新的朋友</Text>
        {pendingReceived > 0 && (
          <View style={styles.badge} testID="pending-badge">
            <Text style={styles.badgeText}>{pendingReceived > 99 ? "99+" : pendingReceived}</Text>
          </View>
        )}
      </Pressable>
      <Pressable style={styles.row} onPress={() => router.push("/add-friend")} accessibilityRole="button" accessibilityLabel="添加好友">
        <Text style={styles.entryIcon}>➕</Text>
        <Text style={styles.name}>添加好友</Text>
      </Pressable>
      <View style={styles.segments}>
        {(["friends", "groups"] as const).map(key => (
          <Pressable key={key} style={[styles.segment, tab === key && styles.segmentActive]} onPress={() => setTab(key)} accessibilityRole="tab" accessibilityState={{ selected: tab === key }}>
            <Text style={[styles.segmentText, tab === key && styles.segmentTextActive]}>{key === "friends" ? "好友" : "群聊"}</Text>
          </Pressable>
        ))}
      </View>
      {tab === "friends" ? friendList() : groupList()}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  header: { fontSize: 20, fontWeight: "700", color: colors.text, paddingHorizontal: 16, paddingVertical: 12 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 10 },
  entryIcon: { width: 44, fontSize: 24, textAlign: "center" },
  name: { flex: 1, fontSize: 15, color: colors.text },
  count: { fontSize: 13, color: colors.muted },
  onlineDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.success },
  badge: { minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 5, alignItems: "center", justifyContent: "center", backgroundColor: colors.danger },
  badgeText: { fontSize: 11, fontWeight: "600", color: "#ffffff" },
  segments: { flexDirection: "row", borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  segment: { flex: 1, alignItems: "center", paddingVertical: 10, borderBottomWidth: 2, borderBottomColor: "transparent" },
  segmentActive: { borderBottomColor: colors.primary },
  segmentText: { fontSize: 14, color: colors.muted },
  segmentTextActive: { color: colors.primary, fontWeight: "600" },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 8, padding: 24 },
  emptyList: { flexGrow: 1 },
  emptyTitle: { fontSize: 15, fontWeight: "600", color: colors.text },
  emptyText: { fontSize: 13, color: colors.muted, textAlign: "center" },
  retry: { marginTop: 8, backgroundColor: colors.primary, borderRadius: 8, paddingHorizontal: 24, paddingVertical: 10 },
  retryText: { color: "#ffffff", fontSize: 15, fontWeight: "600" },
  error: { fontSize: 13, color: colors.danger, backgroundColor: colors.dangerLight, paddingHorizontal: 16, paddingVertical: 8 },
});
