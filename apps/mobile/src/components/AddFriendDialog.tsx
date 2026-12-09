// 添加好友弹窗：填写附言并发送申请，对应 apps/web/src/components/AddFriendDialog.vue。添加好友页、新的朋友（重新申请）和聊天页（重新发送好友申请）共用。
import type { FriendRequest, UserBrief } from "@im-mall/api-client";
import { useState } from "react";
import { KeyboardAvoidingView, Modal, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { describeFriendError } from "../errors";
import { useAuthStore } from "../stores/auth";
import { useFriendsStore } from "../stores/friends";
import { colors } from "../theme";

/** 附言最多 200 个字，与服务端一致。 */
const MAX_MESSAGE = 200;

type Props = {
  target: Pick<UserBrief, "id" | "username" | "displayName">;
  onClose: () => void;
  /** 发送成功；status 为 accepted 表示对方也申请过，已直接成为好友。 */
  onSent: (request: FriendRequest) => void;
  /** 发送失败（弹窗里已显示原因）；409000 时调用方可重新加载列表。 */
  onFailed?: (error: unknown) => void;
};

export function AddFriendDialog({ target, onClose, onSent, onFailed }: Props) {
  const myName = useAuthStore(state => state.user?.displayName ?? "");
  const [message, setMessage] = useState(`你好，我是 ${myName}`);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");

  async function submit() {
    if (sending) return;
    setSending(true);
    setError("");
    try {
      onSent(await useFriendsStore.getState().send(target.id, message.trim()));
    } catch (e) {
      setError(describeFriendError(e));
      onFailed?.(e);
      setSending(false);
    }
  }

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior="padding" style={styles.backdrop}>
        <View style={styles.dialog} accessibilityViewIsModal>
          <Text style={styles.title}>添加好友</Text>
          <Text style={styles.target}>
            {target.displayName}
            <Text style={styles.username}>{`  @${target.username}`}</Text>
          </Text>
          <TextInput
            style={styles.input}
            value={message}
            onChangeText={setMessage}
            maxLength={MAX_MESSAGE}
            multiline
            placeholder="介绍一下自己"
            placeholderTextColor={colors.muted}
            accessibilityLabel="验证消息"
          />
          {error !== "" && (
            <Text style={styles.error} accessibilityRole="alert">
              {error}
            </Text>
          )}
          <View style={styles.buttons}>
            <Pressable onPress={onClose} disabled={sending} accessibilityRole="button" accessibilityLabel="取消">
              <Text style={styles.cancel}>取消</Text>
            </Pressable>
            <Pressable onPress={() => void submit()} disabled={sending} accessibilityRole="button" accessibilityLabel="发送申请" accessibilityState={{ disabled: sending }}>
              <Text style={[styles.cancel, styles.send, sending && styles.sending]}>{sending ? "发送中…" : "发送申请"}</Text>
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(15,23,42,0.4)" },
  dialog: { width: 300, borderRadius: 12, backgroundColor: colors.background, padding: 20, gap: 12 },
  title: { fontSize: 17, fontWeight: "600", color: colors.text },
  target: { fontSize: 15, fontWeight: "600", color: colors.text },
  username: { fontSize: 12, fontWeight: "400", color: colors.muted },
  input: { minHeight: 80, maxHeight: 160, borderWidth: 1, borderColor: colors.border, borderRadius: 8, padding: 10, fontSize: 15, color: colors.text, textAlignVertical: "top" },
  error: { fontSize: 13, color: colors.danger },
  buttons: { flexDirection: "row", justifyContent: "flex-end", gap: 24 },
  cancel: { fontSize: 15, color: colors.muted },
  send: { color: colors.primary, fontWeight: "600" },
  sending: { opacity: 0.5 },
});
