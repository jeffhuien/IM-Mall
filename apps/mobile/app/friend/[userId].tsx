// 好友资料页，对应 apps/web/src/pages/friends.vue 的好友资料：发消息、删除好友。原型：ui-design/mobile/friend.html。
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { ActionSheet } from "../../src/components/ui/ActionSheet";
import { Avatar } from "../../src/components/ui/Avatar";
import { Button } from "../../src/components/ui/Button";
import { ConfirmDialog } from "../../src/components/ui/ConfirmDialog";
import { IconButton } from "../../src/components/ui/IconButton";
import { PushHeader } from "../../src/components/ui/PushHeader";
import { describeError } from "../../src/errors";
import { useConversationsStore } from "../../src/stores/conversations";
import { useFriendsStore } from "../../src/stores/friends";

function formatDate(iso: string): string {
  const date = new Date(iso);
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

export default function FriendProfileScreen() {
  const router = useRouter();
  const { userId } = useLocalSearchParams<{ userId: string }>();
  const friend = useFriendsStore(state => state.friends.find(item => item.id === userId));
  const [opening, setOpening] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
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
    <SafeAreaView className="flex-1 bg-canvas">
      <View className="flex-1">
        <PushHeader right={friend ? <IconButton icon="more" label="更多操作" strokeWidth={3} onPress={() => setMenuOpen(true)} /> : undefined} />
        {error !== "" && (
          <Text className="bg-dangerBg px-4 py-2 text-caption text-danger" accessibilityRole="alert">
            {error}
          </Text>
        )}
        {friend ? (
          <View className="flex-1">
            <View className="flex-1">
              <View className="flex-row items-center gap-4 bg-surface px-5 pb-6 pt-2">
                <View>
                  <Avatar name={friend.displayName} url={friend.avatarUrl} size={72} bot={friend.isBot} />
                  {friend.online && <View className="absolute bottom-0.5 right-0.5 h-4 w-4 rounded-full border-[3px] border-surface bg-online" />}
                </View>
                <View className="min-w-0 flex-1">
                  <View className="flex-row items-center gap-2">
                    <Text className="flex-shrink text-[22px] font-semibold leading-7 text-ink" numberOfLines={1}>
                      {friend.displayName}
                    </Text>
                    {friend.isBot && <Text className="flex-none rounded bg-primary50 px-1.5 text-badge text-primary700">机器人</Text>}
                  </View>
                  <Text className="mt-1 text-secondary text-subtle">用户名：{friend.username}</Text>
                  <Text className={`mt-0.5 text-secondary ${friend.online ? "text-success" : "text-subtle"}`}>{friend.online ? "在线" : "离线"}</Text>
                </View>
              </View>
              <View className="mt-2.5 min-h-[54px] justify-center bg-surface px-4">
                <Text className="text-body text-ink">成为好友：{formatDate(friend.friendSince)}</Text>
              </View>
            </View>
            <View className="border-t border-divider bg-surface px-4 pb-4 pt-3">
              <Button label={opening ? "正在打开…" : "发消息"} accessibilityLabel="发消息" loading={opening} onPress={() => void messageFriend()} />
            </View>
          </View>
        ) : (
          <Text className="px-6 py-14 text-center text-secondary text-subtle">对方已不在你的好友列表中</Text>
        )}
      </View>
      {menuOpen && (
        <ActionSheet
          items={[
            {
              label: "删除好友",
              danger: true,
              onPress: () => {
                setMenuOpen(false);
                setConfirming(true);
              },
            },
          ]}
          onClose={() => setMenuOpen(false)}
        />
      )}
      {confirming && friend && (
        <ConfirmDialog
          message={`删除好友 ${friend.displayName}？\n删除后，双方都不能再发私聊消息，聊天记录会保留。需要时可以重新申请添加。`}
          confirmLabel="删除"
          onConfirm={() => void removeFriend()}
          onCancel={() => setConfirming(false)}
        />
      )}
    </SafeAreaView>
  );
}
