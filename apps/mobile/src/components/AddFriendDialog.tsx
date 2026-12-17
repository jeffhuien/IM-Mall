// 添加好友的申请面板（底部弹出）：填写附言并发送申请，对应 apps/web/src/components/AddFriendDialog.vue。添加好友页、新的朋友（重新申请）和聊天页（重新发送好友申请）共用。
import type { FriendRequest, UserBrief } from "@im-mall/api-client";
import { useState } from "react";
import { KeyboardAvoidingView, Modal, Pressable, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { describeFriendError } from "../errors";
import { useAuthStore } from "../stores/auth";
import { useFriendsStore } from "../stores/friends";
import { colors } from "../tokens";
import { Avatar } from "./ui/Avatar";
import { Button } from "./ui/Button";

/** 附言最多 200 个字，与服务端一致。 */
const MAX_MESSAGE = 200;

type Props = {
  target: Pick<UserBrief, "id" | "username" | "displayName"> & { avatarUrl?: string | null };
  onClose: () => void;
  /** 发送成功；status 为 accepted 表示对方也申请过，已直接成为好友。 */
  onSent: (request: FriendRequest) => void;
  /** 发送失败（面板里已显示原因）；409000 时调用方可重新加载列表。 */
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
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior="padding" className="flex-1 justify-end bg-mask">
        <Pressable className="flex-1" onPress={onClose} accessibilityLabel="关闭" />
        <SafeAreaView edges={["bottom"]} className="rounded-t-sheet bg-surface">
          <View className="px-4 pb-4" accessibilityViewIsModal>
            <View className="h-14 flex-row items-center justify-between">
              <Pressable className="-ml-2 h-11 justify-center px-2" onPress={onClose} disabled={sending} accessibilityRole="button" accessibilityLabel="取消">
                <Text className="text-control text-muted">取消</Text>
              </Pressable>
              <Text className="min-w-0 flex-1 px-2 text-center text-navTitle text-ink" accessibilityRole="header" numberOfLines={1}>
                申请添加 {target.displayName}
              </Text>
              <View className="w-11" />
            </View>
            <View className="mb-3 flex-row items-center gap-3 rounded-md bg-fillSoft p-3">
              <Avatar name={target.displayName} url={target.avatarUrl ?? null} size={40} />
              <View className="min-w-0 flex-1">
                <Text className="text-control font-semibold text-ink" numberOfLines={1}>
                  {target.displayName}
                </Text>
                <Text className="text-meta text-subtle" numberOfLines={1}>{`@${target.username}`}</Text>
              </View>
            </View>
            <TextInput
              className="max-h-40 min-h-20 rounded-control border border-field px-3 py-2.5 text-control text-ink focus:border-primary600"
              value={message}
              onChangeText={setMessage}
              maxLength={MAX_MESSAGE}
              multiline
              textAlignVertical="top"
              placeholder="介绍一下自己"
              placeholderTextColor={colors.placeholder}
              accessibilityLabel="验证消息"
            />
            {error !== "" && (
              <Text className="mt-2 text-meta text-danger" accessibilityRole="alert">
                {error}
              </Text>
            )}
            <Button label={sending ? "发送中…" : "发送申请"} accessibilityLabel="发送申请" className="mt-4" loading={sending} onPress={() => void submit()} />
          </View>
        </SafeAreaView>
      </KeyboardAvoidingView>
    </Modal>
  );
}
