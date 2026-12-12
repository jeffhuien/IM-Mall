// 修改群名面板（底部弹出），对应 apps/web/src/components/GroupRenameDialog.vue：群主、管理员可用。
import { useState } from "react";
import { KeyboardAvoidingView, Modal, Pressable, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { describeError } from "../errors";
import { GROUP_TITLE_MAX, titleLength } from "../group";
import { useConversationsStore } from "../stores/conversations";
import { colors } from "../tokens";
import { Button } from "./ui/Button";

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
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior="padding" className="flex-1 justify-end bg-mask">
        <Pressable className="flex-1" onPress={onClose} accessibilityLabel="关闭" />
        <SafeAreaView edges={["bottom"]} className="rounded-t-sheet bg-surface">
          <View className="px-4 pb-4" accessibilityViewIsModal>
            <View className="h-14 flex-row items-center justify-between">
              <Pressable className="-ml-2 h-11 justify-center px-2" onPress={onClose} disabled={saving} accessibilityRole="button" accessibilityLabel="取消">
                <Text className="text-control text-muted">取消</Text>
              </Pressable>
              <Text className="text-navTitle text-ink" accessibilityRole="header">
                修改群名
              </Text>
              <Button compact label="保存" loading={saving} disabled={!canSubmit} onPress={() => void submit()} />
            </View>
            <TextInput
              className="h-12 rounded-control border border-field px-3 text-control text-ink focus:border-primary600"
              value={value}
              onChangeText={setValue}
              placeholder="群名称"
              placeholderTextColor={colors.placeholder}
              accessibilityLabel="群名称"
              autoFocus
            />
            <Text className={`mt-1 text-right text-meta ${length > GROUP_TITLE_MAX ? "text-danger" : "text-subtle"}`}>{`${length} / ${GROUP_TITLE_MAX}`}</Text>
            {error !== "" && (
              <Text className="mt-1 text-meta text-danger" accessibilityRole="alert">
                {error}
              </Text>
            )}
          </View>
        </SafeAreaView>
      </KeyboardAvoidingView>
    </Modal>
  );
}
