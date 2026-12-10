// 邀请好友入群，对应 apps/web/src/components/GroupInviteDialog.vue：任何成员都可以邀请自己的好友，只列出还不在群里的好友；
// AI 助手启用且不在群里时作为第一个候选，不需要是好友。
import { getConversation } from "@im-mall/api-client";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { FriendPicker, type PickItem } from "../../src/components/FriendPicker";
import { describeError } from "../../src/errors";
import { describeInviteError } from "../../src/group";
import { useAiStore } from "../../src/stores/ai";
import { useConversationsStore } from "../../src/stores/conversations";
import { useFriendsStore } from "../../src/stores/friends";
import { colors } from "../../src/theme";

export default function GroupInviteScreen() {
  const router = useRouter();
  const { conversationId: id } = useLocalSearchParams<{ conversationId: string }>();
  const status = useFriendsStore(state => state.status);
  const friends = useFriendsStore(state => state.friends);
  const assistantId = useAiStore(state => state.assistantId);
  /** 群里现有成员的 ID：进入页面时取最新的成员列表，null 表示还没取到。 */
  const [memberIds, setMemberIds] = useState<string[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  // 好友和群成员都拿到才能列出候选人，任何一个失败都提示并可重试。
  const load = useCallback(() => {
    setLoadError("");
    Promise.all([getConversation(id), useFriendsStore.getState().refresh()])
      .then(([detail]) => setMemberIds(detail.members.map(m => m.id)))
      .catch(e => setLoadError(describeError(e)));
  }, [id]);
  useEffect(load, [load]);

  const candidates: PickItem[] = memberIds
    ? [...(assistantId && !memberIds.includes(assistantId) ? [{ id: assistantId, displayName: "AI 助手", username: "", avatarUrl: null }] : []), ...friends.filter(f => !memberIds.includes(f.id))]
    : [];

  function toggle(personId: string) {
    setPicked(current => (current.includes(personId) ? current.filter(x => x !== personId) : [...current, personId]));
  }

  async function submit() {
    if (!picked.length || submitting) return;
    setSubmitting(true);
    setError("");
    try {
      await useConversationsStore.getState().inviteMembers(id, picked);
      router.back();
    } catch (e) {
      setError(describeInviteError(e, picked, personId => candidates.find(c => c.id === personId)?.displayName));
      setSubmitting(false);
    }
  }

  function body() {
    if (loadError)
      return (
        <View style={styles.center}>
          <Text style={styles.error}>{loadError}</Text>
          <Pressable onPress={load} accessibilityRole="button" accessibilityLabel="重新加载">
            <Text style={styles.link}>重新加载</Text>
          </Pressable>
        </View>
      );
    if (!memberIds)
      return (
        <View style={styles.center}>
          <ActivityIndicator color={colors.primary} />
        </View>
      );
    return <FriendPicker items={candidates} selected={picked} onToggle={toggle} loading={status !== "ready" && !friends.length} emptyText="好友都已在群里" />;
  }

  return (
    <SafeAreaView style={styles.page}>
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} hitSlop={12} accessibilityRole="button" accessibilityLabel="返回">
          <Text style={styles.back}>‹</Text>
        </Pressable>
        <Text style={styles.title}>邀请好友入群</Text>
      </View>
      <KeyboardAvoidingView behavior="padding" style={styles.flex}>
        {body()}
        <View style={styles.footer}>
          {error !== "" && (
            <Text style={styles.error} accessibilityRole="alert">
              {error}
            </Text>
          )}
          <Pressable
            style={[styles.submit, (!picked.length || submitting) && styles.submitDisabled]}
            onPress={() => void submit()}
            disabled={!picked.length || submitting}
            accessibilityRole="button"
            accessibilityLabel="邀请"
            accessibilityState={{ disabled: !picked.length || submitting }}
          >
            {submitting ? <ActivityIndicator color="#ffffff" /> : <Text style={styles.submitText}>{picked.length ? `邀请（${picked.length} 人）` : "邀请"}</Text>}
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  header: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.border },
  back: { fontSize: 32, lineHeight: 32, color: colors.primary },
  title: { flex: 1, fontSize: 17, fontWeight: "600", color: colors.text },
  flex: { flex: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 8, padding: 24 },
  error: { fontSize: 13, color: colors.danger },
  link: { fontSize: 14, color: colors.primary },
  footer: { borderTopWidth: 1, borderTopColor: colors.border, padding: 16, gap: 8 },
  submit: { alignItems: "center", borderRadius: 8, backgroundColor: colors.primary, paddingVertical: 12 },
  submitDisabled: { opacity: 0.4 },
  submitText: { fontSize: 15, fontWeight: "600", color: "#ffffff" },
});
