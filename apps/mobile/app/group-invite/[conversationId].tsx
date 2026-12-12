// 邀请好友入群，对应 apps/web/src/components/GroupInviteDialog.vue：任何成员都可以邀请自己的好友，只列出还不在群里的好友；
// AI 助手启用且不在群里时作为第一个候选，不需要是好友。
import { getConversation } from "@im-mall/api-client";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Pressable, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { FriendPicker, type PickItem } from "../../src/components/FriendPicker";
import { Button } from "../../src/components/ui/Button";
import { describeError } from "../../src/errors";
import { describeInviteError } from "../../src/group";
import { useAiStore } from "../../src/stores/ai";
import { useConversationsStore } from "../../src/stores/conversations";
import { useFriendsStore } from "../../src/stores/friends";
import { colors } from "../../src/tokens";

export default function GroupInviteScreen() {
  const router = useRouter();
  const { conversationId: id } = useLocalSearchParams<{
    conversationId: string;
  }>();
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
    ? [
        ...(assistantId && !memberIds.includes(assistantId)
          ? [
              {
                id: assistantId,
                displayName: "AI 助手",
                username: "",
                avatarUrl: null,
                bot: true,
              },
            ]
          : []),
        ...friends.filter(f => !memberIds.includes(f.id)),
      ]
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

  const header = (
    <Text className={`px-4 pb-1.5 pt-4 text-caption ${error ? "text-danger" : picked.length ? "text-success" : "text-subtle"}`} accessibilityRole={error ? "alert" : undefined}>
      {error || (picked.length ? `将邀请 ${picked.length} 位好友` : "选择要邀请的好友")}
    </Text>
  );

  function body() {
    if (loadError)
      return (
        <View className="items-center gap-2 px-6 py-16">
          <Text className="text-center text-secondary text-danger">{loadError}</Text>
          <Button label="重新加载" className="mt-2 px-8" onPress={load} />
        </View>
      );
    if (!memberIds)
      return (
        <View className="items-center py-16">
          <ActivityIndicator color={colors.primary600} />
        </View>
      );
    return <FriendPicker items={candidates} selected={picked} onToggle={toggle} loading={status !== "ready" && !friends.length} emptyText="好友都已在群里" header={header} />;
  }

  return (
    <SafeAreaView className="flex-1 bg-canvas">
      <KeyboardAvoidingView behavior="padding" className="flex-1">
        <View className="h-[52px] flex-row items-center gap-1 bg-surface px-1">
          <Pressable className="h-11 justify-center px-3" onPress={() => router.back()} accessibilityRole="button" accessibilityLabel="取消">
            <Text className="text-control text-muted">取消</Text>
          </Pressable>
          <Text className="flex-1 text-center text-navTitle text-ink" accessibilityRole="header">
            邀请好友进群
          </Text>
          <Button
            compact
            className="mr-2"
            label={picked.length ? `邀请（${picked.length}）` : "邀请"}
            accessibilityLabel="邀请"
            loading={submitting}
            disabled={!picked.length}
            onPress={() => void submit()}
          />
        </View>
        {body()}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
