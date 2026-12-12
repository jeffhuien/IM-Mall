// 发起群聊，对应 apps/web/src/pages/group-create.vue：从好友中选成员（可以不选，只建一个人的群），不填群名时按成员名生成。
import { useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { KeyboardAvoidingView, Pressable, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { FriendPicker } from "../src/components/FriendPicker";
import { Button } from "../src/components/ui/Button";
import { describeError, describeFriendError } from "../src/errors";
import { GROUP_TITLE_MAX, createGroupFieldErrors, defaultGroupName, finalGroupName } from "../src/group";
import { useAuthStore } from "../src/stores/auth";
import { useConversationsStore } from "../src/stores/conversations";
import { useFriendsStore } from "../src/stores/friends";
import { colors } from "../src/tokens";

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

  const header = (
    <>
      <View className="mt-2.5 bg-surface px-4 py-3">
        <Text className="text-secondary text-subtle">群名称（选填）</Text>
        <TextInput
          className="mt-1 text-body text-ink"
          value={name}
          onChangeText={setName}
          maxLength={GROUP_TITLE_MAX}
          placeholder={autoName || "请输入群名称"}
          placeholderTextColor={colors.placeholder}
          accessibilityLabel="群名称"
        />
        {titleError !== "" && (
          <Text className="mt-1 text-meta text-danger" accessibilityRole="alert">
            {titleError}
          </Text>
        )}
      </View>
      {loadError !== "" && (
        <View className="flex-row items-center gap-3 px-4 pt-3">
          <Text className="min-w-0 flex-1 text-meta text-danger">{loadError}</Text>
          <Pressable className="h-11 justify-center" onPress={load} accessibilityRole="button" accessibilityLabel="重新加载">
            <Text className="text-secondary text-primary600">重新加载</Text>
          </Pressable>
        </View>
      )}
      <Text className={`px-4 pb-1.5 pt-4 text-caption ${memberError ? "text-danger" : picked.length ? "text-success" : "text-subtle"}`} accessibilityRole={memberError ? "alert" : undefined}>
        {memberError || (picked.length ? `群聊共 ${picked.length + 1} 人，你是群主` : "可以不选好友，只建一个人的群，以后再聊")}
      </Text>
    </>
  );

  return (
    <SafeAreaView className="flex-1 bg-canvas">
      <KeyboardAvoidingView behavior="padding" className="flex-1">
        <View className="h-[52px] flex-row items-center gap-1 bg-surface px-1">
          <Pressable className="h-11 justify-center px-3" onPress={() => router.back()} accessibilityRole="button" accessibilityLabel="取消">
            <Text className="text-control text-muted">取消</Text>
          </Pressable>
          <Text className="flex-1 text-center text-navTitle text-ink" accessibilityRole="header">
            发起群聊
          </Text>
          <Button
            compact
            className="mr-2"
            label={picked.length ? `完成（${picked.length}）` : "完成"}
            accessibilityLabel="创建群聊"
            loading={submitting}
            disabled={!canSubmit}
            onPress={() => void submit()}
          />
        </View>
        <FriendPicker
          items={friends}
          selected={picked}
          onToggle={toggle}
          loading={status !== "ready" && !friends.length && !loadError}
          emptyText={loadError ? "好友加载失败" : "还没有好友，可以只建一个人的群，或先去添加好友"}
          header={header}
        />
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
