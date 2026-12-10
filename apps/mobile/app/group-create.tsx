// 发起群聊，对应 apps/web/src/pages/group-create.vue：从好友中选成员（可以不选，只建一个人的群），不填群名时按成员名生成。
import { useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { FriendPicker } from "../src/components/FriendPicker";
import { describeError, describeFriendError } from "../src/errors";
import { GROUP_TITLE_MAX, createGroupFieldErrors, defaultGroupName, finalGroupName } from "../src/group";
import { useAuthStore } from "../src/stores/auth";
import { useConversationsStore } from "../src/stores/conversations";
import { useFriendsStore } from "../src/stores/friends";
import { colors } from "../src/theme";

export default function GroupCreateScreen() {
  const router = useRouter();
  const me = useAuthStore(state => state.user);
  const status = useFriendsStore(state => state.status);
  const friends = useFriendsStore(state => state.friends);
  const [picked, setPicked] = useState<string[]>([]);
  const [name, setName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [titleError, setTitleError] = useState("");
  const [memberError, setMemberError] = useState("");
  const [loadError, setLoadError] = useState("");

  const load = useCallback(() => {
    setLoadError("");
    useFriendsStore
      .getState()
      .refresh()
      .catch(error => setLoadError(describeError(error)));
  }, []);
  useEffect(load, [load]);

  const nameOf = (id: string) => friends.find(f => f.id === id)?.displayName;
  const autoName = defaultGroupName(
    me?.displayName ?? "",
    picked.map(id => nameOf(id) ?? ""),
  );
  const title = finalGroupName(name, autoName);
  const canSubmit = title.length >= 1 && !submitting;

  function toggle(id: string) {
    setPicked(current => (current.includes(id) ? current.filter(x => x !== id) : [...current, id]));
  }

  async function submit() {
    if (!canSubmit) return;
    setSubmitting(true);
    setTitleError("");
    setMemberError("");
    try {
      const detail = await useConversationsStore.getState().createGroup(title, picked);
      // 用新群的聊天页替换本页：在聊天页点返回回到建群之前的页面。
      router.replace(`/chat/${detail.id}`);
    } catch (error) {
      const fields = createGroupFieldErrors(error, picked, nameOf);
      if (fields) {
        setTitleError(fields.title);
        setMemberError(fields.members);
      } else {
        setMemberError(describeFriendError(error));
      }
      setSubmitting(false);
    }
  }

  return (
    <SafeAreaView style={styles.page}>
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} hitSlop={12} accessibilityRole="button" accessibilityLabel="返回">
          <Text style={styles.back}>‹</Text>
        </Pressable>
        <Text style={styles.title}>发起群聊</Text>
      </View>
      <KeyboardAvoidingView behavior="padding" style={styles.flex}>
        <View style={styles.nameBox}>
          <TextInput
            style={styles.input}
            value={name}
            onChangeText={setName}
            maxLength={GROUP_TITLE_MAX}
            placeholder={autoName || "请输入群名称"}
            placeholderTextColor={colors.muted}
            accessibilityLabel="群名称"
          />
          {titleError !== "" && (
            <Text style={styles.error} accessibilityRole="alert">
              {titleError}
            </Text>
          )}
        </View>
        {loadError !== "" && (
          <View style={styles.loadError}>
            <Text style={styles.error}>{loadError}</Text>
            <Pressable onPress={load} accessibilityRole="button" accessibilityLabel="重新加载">
              <Text style={styles.link}>重新加载</Text>
            </Pressable>
          </View>
        )}
        <FriendPicker
          items={friends}
          selected={picked}
          onToggle={toggle}
          loading={status !== "ready" && !friends.length && !loadError}
          emptyText={loadError ? "好友加载失败" : "还没有好友，可以只建一个人的群，或先去添加好友"}
        />
        <View style={styles.footer}>
          <Text style={[styles.hint, memberError !== "" && styles.error]} accessibilityRole={memberError ? "alert" : undefined}>
            {memberError || (picked.length ? `群聊共 ${picked.length + 1} 人` : "可以不选好友，只建一个人的群，以后再聊")}
          </Text>
          <Pressable
            style={[styles.submit, !canSubmit && styles.submitDisabled]}
            onPress={() => void submit()}
            disabled={!canSubmit}
            accessibilityRole="button"
            accessibilityLabel="创建群聊"
            accessibilityState={{ disabled: !canSubmit }}
          >
            {submitting ? <ActivityIndicator color="#ffffff" /> : <Text style={styles.submitText}>{picked.length ? `创建群聊（${picked.length + 1} 人）` : "创建群聊"}</Text>}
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
  nameBox: { paddingHorizontal: 16, paddingTop: 12, gap: 4 },
  input: { borderRadius: 8, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 12, paddingVertical: 8, fontSize: 15, color: colors.text },
  error: { fontSize: 13, color: colors.danger },
  loadError: { flexDirection: "row", gap: 12, paddingHorizontal: 16, paddingTop: 8 },
  link: { fontSize: 13, color: colors.primary },
  flex: { flex: 1 },
  footer: { borderTopWidth: 1, borderTopColor: colors.border, padding: 16, gap: 8 },
  hint: { fontSize: 12, color: colors.muted },
  submit: { alignItems: "center", borderRadius: 8, backgroundColor: colors.primary, paddingVertical: 12 },
  submitDisabled: { opacity: 0.4 },
  submitText: { fontSize: 15, fontWeight: "600", color: "#ffffff" },
});
