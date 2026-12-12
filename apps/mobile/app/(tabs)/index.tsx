// “消息”标签：会话列表，对应 apps/web/src/pages/index.vue 的会话列表部分。
import type { ConversationSummary } from "@im-mall/api-client";
import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Avatar } from "../../src/components/ui/Avatar";
import { ActionSheet } from "../../src/components/ui/ActionSheet";
import { formatListTime, summaryOf, titleOf } from "../../src/conversation";
import { describeError } from "../../src/errors";
import { useAiStore } from "../../src/stores/ai";
import { useAuthStore } from "../../src/stores/auth";
import { useConversationsStore } from "../../src/stores/conversations";
import { useSocketStore } from "../../src/stores/socket";
import { colors } from "../../src/theme";

function ConversationRow({ conversation, myId, onPress }: { conversation: ConversationSummary; myId: string; onPress: () => void }) {
  const title = titleOf(conversation);
  const group = conversation.type === "group";
  return (
    <Pressable style={styles.row} onPress={onPress} accessibilityRole="button" accessibilityLabel={`${title}，${conversation.unreadCount} 条未读`}>
      {/* 私聊显示对方头像；群聊没有头像，显示群名首字。 */}
      <Avatar name={title} url={group ? null : (conversation.peer?.avatarUrl ?? null)} size={48} />
      <View style={styles.body}>
        <View style={styles.line}>
          <Text style={styles.title} numberOfLines={1}>
            {title}
          </Text>
          <Text style={styles.time}>{formatListTime(conversation.lastMessageAt ?? conversation.createdAt)}</Text>
        </View>
        <View style={styles.line}>
          <Text style={styles.summary} numberOfLines={1}>
            {conversation.mentionedMe && <Text style={styles.mention}>[有人@我] </Text>}
            {summaryOf(conversation, myId)}
          </Text>
          {conversation.unreadCount > 0 && (
            <View style={styles.badge}>
              <Text style={styles.badgeText}>{conversation.unreadCount > 99 ? "99+" : conversation.unreadCount}</Text>
            </View>
          )}
        </View>
      </View>
    </Pressable>
  );
}

export default function MessagesTab() {
  const router = useRouter();
  const myId = useAuthStore(state => state.user?.id ?? "");
  const status = useConversationsStore(state => state.status);
  const conversations = useConversationsStore(state => state.conversations);
  const refresh = useConversationsStore(state => state.refresh);
  const assistantId = useAiStore(state => state.assistantId);
  const disconnected = useSocketStore(state => state.disconnected);
  const socketStatus = useSocketStore(state => state.status);
  const [pulling, setPulling] = useState(false);
  const [error, setError] = useState("");
  const [openingAi, setOpeningAi] = useState(false);
  const [plusOpen, setPlusOpen] = useState(false);
  /** 已有 AI 助手私聊（发过消息才出现在列表里）后，它作为普通会话显示，不再重复显示入口。 */
  const showAiEntry = !!assistantId && !conversations.some(item => item.type === "direct" && item.peer?.id === assistantId);

  // 进入页面时刷新一次（连接成功后 socket store 也会刷新，两者共用同一次请求）。
  useEffect(() => {
    refresh().catch(() => {});
  }, [refresh]);

  /** 顶部通知栏：打开应用后的连接与首次加载都显示在这里，不用整页的加载动画。 */
  function notice() {
    // 首次连接中不算“已断开”；连接失败后 socket store 的状态变为 reconnecting。
    if (disconnected && socketStatus !== "connecting") return { text: "连接已断开，正在重连…", busy: false };
    if (socketStatus === "connecting") return { text: "连接中…", busy: true };
    if (!conversations.length && (status === "idle" || status === "loading")) return { text: "加载中…", busy: true };
    return null;
  }
  const banner = notice();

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

  /** 点击固定入口：创建（或取得）与 AI 助手的私聊并进入，对照 Web 端 openAiChat。 */
  async function openAiChat() {
    if (!assistantId || openingAi) return;
    setOpeningAi(true);
    setError("");
    try {
      const conversation = await useConversationsStore.getState().openDirect(assistantId);
      router.push(`/chat/${conversation.id}`);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setOpeningAi(false);
    }
  }

  function body() {
    if (status === "error" && !conversations.length)
      return (
        <View style={styles.center}>
          <Text style={styles.emptyTitle}>会话加载失败</Text>
          {error !== "" && <Text style={styles.emptyText}>{error}</Text>}
          <Pressable style={styles.retry} onPress={() => void reload()} accessibilityRole="button">
            <Text style={styles.retryText}>重试</Text>
          </Pressable>
        </View>
      );
    // 首次加载：只在顶部通知栏提示。
    if (status !== "ready" && !conversations.length) return null;
    return (
      <FlatList
        data={conversations}
        keyExtractor={item => item.id}
        renderItem={({ item }) => <ConversationRow conversation={item} myId={myId} onPress={() => router.push(`/chat/${item.id}`)} />}
        refreshControl={<RefreshControl refreshing={pulling} onRefresh={() => void pullToRefresh()} colors={[colors.primary]} />}
        contentContainerStyle={conversations.length ? undefined : styles.emptyList}
        ListHeaderComponent={
          <>
            {error !== "" && <Text style={styles.error}>{error}</Text>}
            {showAiEntry && (
              <Pressable style={styles.row} onPress={() => void openAiChat()} disabled={openingAi} accessibilityRole="button" accessibilityLabel="AI 助手">
                <Avatar name="AI 助手" url={null} size={48} />
                <View style={styles.body}>
                  <Text style={styles.title}>AI 助手 机器人</Text>
                  <Text style={styles.summary}>{openingAi ? "正在打开…" : "有问题随时问我"}</Text>
                </View>
              </Pressable>
            )}
          </>
        }
        ListEmptyComponent={
          <View style={styles.center}>
            <Text style={styles.emptyTitle}>还没有会话</Text>
            <Text style={styles.emptyText}>先添加好友，再从好友列表发起私聊</Text>
          </View>
        }
      />
    );
  }

  return (
    <SafeAreaView style={styles.page} edges={["top"]}>
      <View style={styles.headerBar}>
        <Text style={styles.header}>消息</Text>
        <Pressable onPress={() => setPlusOpen(true)} hitSlop={12} accessibilityRole="button" accessibilityLabel="更多操作">
          <Text style={styles.plus}>＋</Text>
        </Pressable>
      </View>
      {plusOpen && (
        <ActionSheet
          items={[
            {
              label: "发起群聊",
              onPress: () => {
                setPlusOpen(false);
                router.push("/group-create");
              },
            },
          ]}
          onClose={() => setPlusOpen(false)}
        />
      )}
      {banner && (
        <View style={styles.offline} accessibilityRole="alert">
          {banner.busy && <ActivityIndicator size="small" color={colors.primary} />}
          <Text style={styles.offlineText}>{banner.text}</Text>
        </View>
      )}
      {body()}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  headerBar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingRight: 16 },
  header: { fontSize: 20, fontWeight: "700", color: colors.text, paddingHorizontal: 16, paddingVertical: 12 },
  plus: { fontSize: 26, lineHeight: 28, color: colors.primary },
  offline: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: "#fffbeb", paddingHorizontal: 16, paddingVertical: 8 },
  offlineText: { fontSize: 13, color: "#92400e" },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 8, padding: 24 },
  emptyList: { flexGrow: 1 },
  emptyTitle: { fontSize: 15, fontWeight: "600", color: colors.text },
  emptyText: { fontSize: 13, color: colors.muted, textAlign: "center" },
  retry: { marginTop: 8, backgroundColor: colors.primary, borderRadius: 8, paddingHorizontal: 24, paddingVertical: 10 },
  retryText: { color: "#ffffff", fontSize: 15, fontWeight: "600" },
  error: { fontSize: 13, color: colors.danger, backgroundColor: colors.dangerLight, paddingHorizontal: 16, paddingVertical: 8 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 12 },
  body: { flex: 1, gap: 4 },
  line: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  title: { flex: 1, fontSize: 15, fontWeight: "600", color: colors.text },
  time: { fontSize: 12, color: colors.muted },
  summary: { flex: 1, fontSize: 13, color: colors.muted },
  mention: { color: colors.danger },
  badge: { minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 5, alignItems: "center", justifyContent: "center", backgroundColor: colors.danger },
  badgeText: { fontSize: 11, fontWeight: "600", color: "#ffffff" },
});
