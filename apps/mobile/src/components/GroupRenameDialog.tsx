// 修改群名弹窗，对应 apps/web/src/components/GroupRenameDialog.vue：群主、管理员可用。
import { useState } from "react";
import { Modal, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { describeError } from "../errors";
import { GROUP_TITLE_MAX, titleLength } from "../group";
import { useConversationsStore } from "../stores/conversations";
import { colors } from "../theme";

export function GroupRenameDialog({ conversationId, title, onClose }: { conversationId: string; title: string; onClose: () => void }) {
  const [value, setValue] = useState(title);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const length = titleLength(value);
  const canSubmit = length >= 1 && length <= GROUP_TITLE_MAX && !saving;

  async function submit() {
    if (!canSubmit) return;
    setSaving(true);
    setError("");
    try {
      await useConversationsStore.getState().renameGroup(conversationId, value.trim());
      onClose();
    } catch (e) {
      setError(describeError(e));
      setSaving(false);
    }
  }

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.dialog}>
          <Text style={styles.heading}>修改群名</Text>
          <TextInput style={styles.input} value={value} onChangeText={setValue} placeholder="群名称" placeholderTextColor={colors.muted} accessibilityLabel="群名称" autoFocus />
          <Text style={[styles.count, length > GROUP_TITLE_MAX && styles.danger]}>{`${length} / ${GROUP_TITLE_MAX}`}</Text>
          {error !== "" && (
            <Text style={styles.danger} accessibilityRole="alert">
              {error}
            </Text>
          )}
          <View style={styles.buttons}>
            <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="取消">
              <Text style={styles.action}>取消</Text>
            </Pressable>
            <Pressable onPress={() => void submit()} disabled={!canSubmit} accessibilityRole="button" accessibilityLabel="保存" accessibilityState={{ disabled: !canSubmit }}>
              <Text style={[styles.action, !canSubmit && styles.disabled]}>保存</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(15,23,42,0.4)" },
  dialog: { width: 300, borderRadius: 12, backgroundColor: colors.background, padding: 20, gap: 12 },
  heading: { fontSize: 17, fontWeight: "600", color: colors.text },
  input: { borderRadius: 8, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 12, paddingVertical: 8, fontSize: 15, color: colors.text },
  count: { textAlign: "right", fontSize: 12, color: colors.muted },
  danger: { fontSize: 13, color: colors.danger },
  buttons: { flexDirection: "row", justifyContent: "flex-end", gap: 24 },
  action: { fontSize: 15, color: colors.primary },
  disabled: { opacity: 0.4 },
});
