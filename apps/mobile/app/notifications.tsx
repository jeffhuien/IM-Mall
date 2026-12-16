// 通知中心页，对应 apps/web/src/components/NotificationPanel.vue：列表、游标分页、逐条与全部已读，点击进入群聊。原型：ui-design/mobile/notifications.html。
import type { Notification, NotificationType } from "@im-mall/api-client";
import { useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Avatar } from "../src/components/ui/Avatar";
import { Button } from "../src/components/ui/Button";
import { Icon, type IconName } from "../src/components/ui/Icon";
import { PushHeader } from "../src/components/ui/PushHeader";
import { Toast, useToast } from "../src/components/ui/Toast";
import { formatListTime } from "../src/conversation";
import { describeError } from "../src/errors";
import { mentionPreview, notificationAction, notificationText } from "../src/notifications";
import { useConversationsStore } from "../src/stores/conversations";
import { useNotificationsStore } from "../src/stores/notifications";
import { colors } from "../src/tokens";

/** 头像右下角的小圆标：图标和底色按通知类型。 */
const TYPES: Record<NotificationType, { icon: IconName; bg: string }> = {
  mention: { icon: "at", bg: "bg-entryAmber" },
  group_invited: { icon: "userPlus", bg: "bg-entryGreen" },
  group_removed: { icon: "userMinus", bg: "bg-subtle" },
  group_admin_set: { icon: "shield", bg: "bg-primary600" },
  group_admin_unset: { icon: "shield", bg: "bg-subtle" },
  group_owner_transferred: { icon: "crown", bg: "bg-entryAmber" },
  group_muted: { icon: "volumeOff", bg: "bg-danger" },
  group_unmuted: { icon: "speaker", bg: "bg-entryGreen" },
};

export default function NotificationsScreen() {
  const router = useRouter();
  const toast = useToast();
  const items = useNotificationsStore(state => state.items);
  const loaded = useNotificationsStore(state => state.loaded);
  const loading = useNotificationsStore(state => state.loading);
  const hasMore = useNotificationsStore(state => state.hasMore);
  const unreadCount = useNotificationsStore(state => state.unreadCount);
  /** 第一页或下一页加载失败的原因。 */
  const [error, setError] = useState("");
  const [marking, setMarking] = useState(false);

  const loadFirst = useCallback(() => {
    setError("");
    useNotificationsStore
      .getState()
      .loadFirst()
      .catch(e => setError(describeError(e)));
  }, []);

  // 第一次打开时加载第一页；之后靠实时事件和重连刷新保持最新。
  useEffect(() => {
    if (!useNotificationsStore.getState().loaded) loadFirst();
  }, [loadFirst]);

  function loadMore() {
    setError("");
    useNotificationsStore
      .getState()
      .loadMore()
      .catch(e => setError(describeError(e)));
  }

  async function markAll() {
    setMarking(true);
    try {
      await useNotificationsStore.getState().markAllRead();
      toast.show("已全部标为已读");
    } catch (e) {
      toast.show(describeError(e));
    } finally {
      setMarking(false);
    }
  }

  /** 点一条通知：标为已读，打开对应的群聊；@ 通知还要定位到那条消息。已不在群里时只提示。 */
  function open(n: Notification) {
    void useNotificationsStore.getState().markRead(n.id);
    const id = n.conversation.id;
    const found = useConversationsStore.getState().conversations.some(c => c.id === id);
    if (!found) {
      toast.show("你已不在这个群聊中");
      return;
    }
    if (n.type === "mention" && n.message && !n.message.recalled) useNotificationsStore.getState().setJumpTarget({ conversationId: id, messageId: n.message.id, seq: n.message.seq });
    router.push(`/chat/${id}`);
  }

  function renderItem({ item }: { item: Notification }) {
    const unread = !item.readAt;
    const type = TYPES[item.type];
    const preview = mentionPreview(item);
    const text = notificationText(item);
    return (
      <Pressable
        className={`flex-row items-start gap-3 px-4 py-3.5 active:bg-fill ${unread ? "bg-primary50/50" : ""}`}
        onPress={() => open(item)}
        accessibilityRole="button"
        accessibilityLabel={unread ? `未读，${text}` : text}
      >
        <View>
          <Avatar name={item.actor.displayName} url={item.actor.avatarUrl ?? null} size={44} />
          <View className={`absolute -bottom-1 -right-1 h-[22px] w-[22px] items-center justify-center rounded-full border-2 border-surface ${type.bg}`}>
            <Icon name={type.icon} size={12} color={colors.surface} strokeWidth={2.4} />
          </View>
        </View>
        <View className="min-w-0 flex-1 gap-1">
          <Text className={`text-control ${unread ? "text-ink" : "text-muted"}`}>
            <Text className="font-semibold">{item.actor.displayName}</Text>
            {` ${notificationAction(item)}`}
          </Text>
          {preview !== "" && (
            <Text className="rounded-lg bg-fill px-2.5 py-1.5 text-caption text-muted" numberOfLines={2}>
              {preview}
            </Text>
          )}
          <Text className="text-meta text-subtle">{formatListTime(item.createdAt)}</Text>
        </View>
        {unread && <View className="mt-1.5 h-2 w-2 rounded-full bg-danger" testID="unread-dot" accessibilityLabel="未读" />}
      </Pressable>
    );
  }

  function footer() {
    if (!items.length) return undefined;
    if (loading)
      return (
        <View className="flex-row items-center justify-center gap-1.5 py-5">
          <ActivityIndicator size="small" color={colors.placeholder} />
          <Text className="text-meta text-placeholder">加载中…</Text>
        </View>
      );
    if (hasMore)
      return (
        <Pressable className="h-11 items-center justify-center" onPress={loadMore} accessibilityRole="button" accessibilityLabel="加载更多">
          <Text className="text-caption font-semibold text-primary700">加载更多</Text>
        </Pressable>
      );
    return <Text className="py-5 text-center text-meta text-placeholder">没有更多通知了</Text>;
  }

  function content() {
    if (!loaded && !error)
      return (
        <View className="bg-surface" accessibilityLabel="通知加载中">
          {[0, 1, 2, 3, 4, 5].map(i => (
            <View key={i} className="flex-row gap-3 px-4 py-3.5">
              <View className="h-11 w-11 animate-pulse rounded-full bg-fill" />
              <View className="flex-1 gap-2 pt-1">
                <View className="h-3.5 w-4/5 animate-pulse rounded bg-fill" />
                <View className="h-3 w-1/4 animate-pulse rounded bg-fill" />
              </View>
            </View>
          ))}
        </View>
      );
    if (!loaded)
      return (
        <View className="flex-1 items-center justify-center gap-2 px-8">
          <Text className="text-body font-semibold text-ink">通知加载失败</Text>
          <Text className="text-center text-secondary text-subtle">{error}</Text>
          <Button className="mt-4 w-[160px]" label="重试" onPress={loadFirst} />
        </View>
      );
    return (
      <FlatList
        testID="notification-list"
        className="bg-surface"
        data={items}
        keyExtractor={item => item.id}
        renderItem={renderItem}
        ItemSeparatorComponent={() => <View className="h-px bg-divider" />}
        onEndReached={loadMore}
        onEndReachedThreshold={0.5}
        contentContainerClassName={items.length ? undefined : "flex-grow"}
        ListHeaderComponent={
          error ? (
            <Text className="bg-dangerBg px-4 py-2 text-caption text-dangerText" accessibilityRole="alert">
              {error}
            </Text>
          ) : undefined
        }
        ListEmptyComponent={
          <View className="flex-1 items-center justify-center px-8 pb-24">
            <View className="h-20 w-20 items-center justify-center rounded-full bg-primary50">
              <Icon name="bell" size={40} color={colors.primary600} strokeWidth={1.5} />
            </View>
            <Text className="mt-4 text-body font-semibold text-ink">暂无通知</Text>
            <Text className="mt-1 text-center text-caption text-subtle">{"群里有人 @你、邀请你进群、\n你的身份或禁言状态变化时，会在这里提醒"}</Text>
          </View>
        }
        ListFooterComponent={footer()}
      />
    );
  }

  return (
    <SafeAreaView className="flex-1 bg-canvas">
      <PushHeader
        title={
          unreadCount > 0 ? (
            <>
              通知<Text className="font-normal text-subtle"> ({unreadCount})</Text>
            </>
          ) : (
            "通知"
          )
        }
        right={
          <Pressable
            className="h-11 justify-center px-3"
            onPress={() => void markAll()}
            disabled={!unreadCount || marking}
            accessibilityRole="button"
            accessibilityLabel="全部已读"
            accessibilityState={{ disabled: !unreadCount || marking }}
          >
            <Text className={`text-control font-semibold ${!unreadCount || marking ? "text-field" : "text-primary700"}`}>{marking ? "处理中" : "全部已读"}</Text>
          </Pressable>
        }
      />
      {content()}
      <Toast text={toast.text} />
    </SafeAreaView>
  );
}
