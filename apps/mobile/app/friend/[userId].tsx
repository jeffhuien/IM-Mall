// 好友资料页，对应 apps/web/src/pages/friends.vue 的好友资料：发消息、删除好友。
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Avatar } from "../../src/components/ui/Avatar";
import { ConfirmDialog } from "../../src/components/ui/ConfirmDialog";
import { describeError } from "../../src/errors";
import { useConversationsStore } from "../../src/stores/conversations";
import { useFriendsStore } from "../../src/stores/friends";
import { colors } from "../../src/theme";

function formatDate(iso: string): string {
  const date = new Date(iso);
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

export default function FriendProfileScreen() {
  const router = useRouter();
  const { userId } = useLocalSearchParams<{ userId: string }>();
  const friend = useFriendsStore(state => state.friends.find(item => item.id === userId));
  const [opening, setOpening] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState("");

  // 创建或获取与好友的私聊（已存在时返回原会话），再进入聊天页；对照 Web 端 messageFriend。
  async function messageFriend() {
    if (!friend || opening) return;
    setOpening(true);
    setError("");
    try {
      const conversation = await useConversationsStore.getState().openDirect(friend.id);
      router.push(`/chat/${conversation.id}`);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setOpening(false);
    }
  }

  async function removeFriend() {
    if (!friend || removing) return;
    setConfirming(false);
    setRemoving(true);
    setError("");
    try {
      await useFriendsStore.getState().remove(friend.id);
      router.back();
    } catch (e) {
      setError(describeError(e));
    } finally {
      setRemoving(false);
    }
  }

  return (
    <SafeAreaView style={styles.page}>
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} hitSlop={12} accessibilityRole="button" accessibilityLabel="返回">
          <Text style={styles.back}>‹</Text>
        </Pressable>
        <Text style={styles.title}>好友资料</Text>
      </View>
      {error !== "" && <Text style={styles.error}>{error}</Text>}
      {friend ? (
        <View style={styles.body}>
          <Avatar name={friend.displayName} url={friend.avatarUrl} size={80} />
          <Text style={styles.name}>{friend.displayName}</Text>
          <Text style={styles.detail}>用户名：{friend.username}</Text>
          <View style={styles.statusLine}>
            <View style={[styles.dot, friend.online && styles.dotOnline]} />
            <Text style={styles.detail}>{friend.online ? "在线" : "离线"}</Text>
          </View>
          <Text style={styles.detail}>成为好友：{formatDate(friend.friendSince)}</Text>
          <Pressable style={[styles.primary, opening && styles.disabled]} onPress={() => void messageFriend()} disabled={opening} accessibilityRole="button" accessibilityLabel="发消息">
            <Text style={styles.primaryText}>{opening ? "正在打开…" : "发消息"}</Text>
          </Pressable>
          <Pressable style={styles.secondary} onPress={() => setConfirming(true)} disabled={removing} accessibilityRole="button" accessibilityLabel="删除好友">
            <Text style={styles.secondaryText}>删除好友</Text>
          </Pressable>
        </View>
      ) : (
        <View style={styles.body}>
          <Text style={styles.detail}>对方已不在你的好友列表中</Text>
        </View>
      )}
      {confirming && friend && <ConfirmDialog message={`确定删除好友“${friend.displayName}”吗？`} confirmLabel="删除" onConfirm={() => void removeFriend()} onCancel={() => setConfirming(false)} />}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  header: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.border },
  back: { fontSize: 32, lineHeight: 32, color: colors.primary },
  title: { flex: 1, fontSize: 17, fontWeight: "600", color: colors.text },
  error: { fontSize: 13, color: colors.danger, backgroundColor: colors.dangerLight, paddingHorizontal: 16, paddingVertical: 8 },
  body: { alignItems: "center", gap: 10, padding: 24 },
  name: { fontSize: 20, fontWeight: "700", color: colors.text },
  detail: { fontSize: 14, color: colors.muted },
  statusLine: { flexDirection: "row", alignItems: "center", gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.border },
  dotOnline: { backgroundColor: colors.success },
  primary: { alignSelf: "stretch", alignItems: "center", marginTop: 16, backgroundColor: colors.primary, borderRadius: 8, paddingVertical: 12 },
  primaryText: { color: "#ffffff", fontSize: 16, fontWeight: "600" },
  disabled: { opacity: 0.6 },
  secondary: { alignSelf: "stretch", alignItems: "center", borderRadius: 8, paddingVertical: 12 },
  secondaryText: { color: colors.danger, fontSize: 16 },
});
