// “联系人”标签：好友（按首字母分组）与群聊，对应 apps/web/src/pages/friends.vue 的好友列表。原型：ui-design/mobile/contacts.html。
// 入口“新的朋友”（角标为待处理申请数）、“发起群聊”；右上角“添加好友”。
import type { ConversationSummary, Friend } from "@im-mall/api-client";
import { useRouter } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { FlatList, Pressable, RefreshControl, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { ActionSheet } from "../../src/components/ui/ActionSheet";
import { Avatar } from "../../src/components/ui/Avatar";
import { Button } from "../../src/components/ui/Button";
import { ConfirmDialog } from "../../src/components/ui/ConfirmDialog";
import { Icon, type IconName } from "../../src/components/ui/Icon";
import { IconButton } from "../../src/components/ui/IconButton";
import { Segmented } from "../../src/components/ui/Segmented";
import { Toast, useToast } from "../../src/components/ui/Toast";
import { groupFriends } from "../../src/contactGroups";
import { titleOf } from "../../src/conversation";
import { describeError } from "../../src/errors";
import { useConversationsStore } from "../../src/stores/conversations";
import { useFriendsStore } from "../../src/stores/friends";
import { colors, motion } from "../../src/tokens";

type Tab = "friends" | "groups";

/** 好友列表里的一行：字母分组标题，或一位好友。 */
type Row = { kind: "letter"; letter: string } | { kind: "friend"; friend: Friend } | { kind: "group"; group: ConversationSummary };

const ROLE_LABELS: Record<string, string> = { owner: "群主", admin: "管理员" };

function Entry({ icon, color, label, badge, onPress }: { icon: IconName; color: string; label: string; badge?: number; onPress: () => void }) {
  return (
    <Pressable className="min-h-16 flex-row items-center gap-3 bg-surface px-4 py-2.5 active:bg-pressed" onPress={onPress} accessibilityRole="button" accessibilityLabel={label}>
      <View className="h-11 w-11 items-center justify-center rounded-groupAvatar" style={{ backgroundColor: color }}>
        <Icon name={icon} size={22} color={colors.surface} strokeWidth={2} />
      </View>
      <Text className="flex-1 text-body text-ink">{label}</Text>
      {!!badge && (
        <View className="h-5 min-w-5 items-center justify-center rounded-full bg-danger px-1.5" testID="pending-badge" accessibilityLabel={`${badge} 个待处理的申请`}>
          <Text className="text-badge text-white">{badge > 99 ? "99+" : badge}</Text>
        </View>
      )}
      <Icon name="chevron" size={20} color={colors.placeholder} />
    </Pressable>
  );
}

function FriendRow({ friend, onPress, onLongPress }: { friend: Friend; onPress: () => void; onLongPress: () => void }) {
  return (
    <Pressable
      className="min-h-16 flex-row items-center gap-3 bg-surface px-4 py-2.5 active:bg-pressed"
      onPress={onPress}
      onLongPress={onLongPress}
      delayLongPress={motion.longPress}
      accessibilityRole="button"
      accessibilityLabel={`${friend.displayName}，${friend.online ? "在线" : "离线"}`}
    >
      <View>
        <Avatar name={friend.displayName} url={friend.avatarUrl} size={44} bot={friend.isBot} />
        {friend.online && <View className="absolute bottom-0 right-0 h-3 w-3 rounded-full border-2 border-surface bg-online" testID="online-dot" />}
      </View>
      <View className="min-w-0 flex-1">
        <View className="flex-row items-center gap-1.5">
          <Text className="flex-shrink text-body text-ink" numberOfLines={1}>
            {friend.displayName}
          </Text>
          {friend.isBot && <Text className="flex-none rounded bg-primary50 px-1 text-badge text-primary700">机器人</Text>}
        </View>
        <Text className="text-caption text-subtle">{friend.online ? "在线" : "离线"}</Text>
      </View>
    </Pressable>
  );
}

function GroupRow({ group, onPress, onInfo }: { group: ConversationSummary; onPress: () => void; onInfo: () => void }) {
  const role = ROLE_LABELS[group.myRole];
  return (
    <View className="min-h-16 flex-row items-center bg-surface pr-2 active:bg-pressed">
      <Pressable className="min-w-0 flex-1 flex-row items-center gap-3 px-4 py-2.5" onPress={onPress} accessibilityRole="button" accessibilityLabel={titleOf(group)}>
        <Avatar name={titleOf(group)} url={null} size={44} group />
        <View className="min-w-0 flex-1">
          <View className="flex-row items-center gap-1.5">
            <Text className="flex-shrink text-body text-ink" numberOfLines={1}>
              {titleOf(group)}
            </Text>
            {role && <Text className={`flex-none rounded px-1 text-badge ${group.myRole === "owner" ? "bg-warningBg text-warning" : "bg-primary50 text-primary700"}`}>{role}</Text>}
          </View>
          <Text className="text-caption text-subtle">{group.memberCount} 人</Text>
        </View>
      </Pressable>
      <IconButton icon="more" label={`${titleOf(group)} 的群聊资料`} strokeWidth={3} onPress={onInfo} />
    </View>
  );
}

function Skeleton() {
  return (
    <View accessibilityLabel="加载中" accessibilityState={{ busy: true }}>
      {Array.from({ length: 6 }, (_, index) => (
        <View key={index} className="flex-row items-center gap-3 px-4 py-2.5">
          <View className="h-11 w-11 animate-pulse rounded-full bg-fill" />
          <View className="flex-1 gap-2">
            <View className="h-3.5 w-1/3 animate-pulse rounded bg-fill" />
            <View className="h-3 w-2/3 animate-pulse rounded bg-fill" />
          </View>
        </View>
      ))}
    </View>
  );
}

export default function ContactsTab() {
  const router = useRouter();
  const status = useFriendsStore(state => state.status);
  const friends = useFriendsStore(state => state.friends);
  const pendingReceived = useFriendsStore(state => state.pendingReceived);
  const refresh = useFriendsStore(state => state.refresh);
  const conversations = useConversationsStore(state => state.conversations);
  const conversationsStatus = useConversationsStore(state => state.status);
  const refreshConversations = useConversationsStore(state => state.refresh);
  const kickedIds = useConversationsStore(state => state.kickedIds);
  const [tab, setTab] = useState<Tab>("friends");
  const [keyword, setKeyword] = useState("");
  const [pulling, setPulling] = useState(false);
  const [error, setError] = useState("");
  const [sheetFriend, setSheetFriend] = useState<Friend | null>(null);
  const [deleting, setDeleting] = useState<Friend | null>(null);
  const toast = useToast();

  // 当前加入的群：被移出的群聊还留在会话列表里（只读），不算“加入的群”。
  const groups = useMemo(() => conversations.filter(item => item.type === "group" && !kickedIds.includes(item.id)), [conversations, kickedIds]);
  const keywordText = keyword.trim().toLowerCase();
  const shownFriends = useMemo(() => (keywordText ? friends.filter(item => item.displayName.toLowerCase().includes(keywordText)) : friends), [friends, keywordText]);
  const shownGroups = useMemo(() => (keywordText ? groups.filter(item => titleOf(item).toLowerCase().includes(keywordText)) : groups), [groups, keywordText]);
  const onlineCount = friends.filter(item => item.online).length;

  const rows = useMemo<Row[]>(() => {
    if (tab === "groups") return shownGroups.map(group => ({ kind: "group", group }));
    return groupFriends(shownFriends).flatMap(section => [{ kind: "letter" as const, letter: section.letter }, ...section.friends.map(friend => ({ kind: "friend" as const, friend }))]);
  }, [tab, shownFriends, shownGroups]);

  // 进入页面时刷新一次（连接成功后 socket store 也会刷新，两者共用同一次请求）。
  useEffect(() => {
    refresh().catch(() => {});
  }, [refresh]);

  async function reload() {
    setError("");
    try {
      await refresh();
    } catch (e) {
      setError(describeError(e));
    }
  }

  async function pullToRefresh() {
    setPulling(true);
    await reload();
    setPulling(false);
  }

  /** 长按面板里的“发消息”：创建或获取私聊后进入聊天页，对照好友资料页。 */
  async function messageFriend(friend: Friend) {
    setSheetFriend(null);
    try {
      const conversation = await useConversationsStore.getState().openDirect(friend.id);
      router.push(`/chat/${conversation.id}`);
    } catch (e) {
      toast.show(describeError(e));
    }
  }

  async function removeFriend(friend: Friend) {
    setDeleting(null);
    try {
      await useFriendsStore.getState().remove(friend.id);
      toast.show(`已删除好友 ${friend.displayName}`);
    } catch (e) {
      toast.show(describeError(e));
    }
  }

  const loading = tab === "friends" ? status !== "ready" && !friends.length : conversationsStatus !== "ready" && !conversations.length;
  const failed = tab === "friends" ? status === "error" && !friends.length : conversationsStatus === "error" && !conversations.length;

  function emptyState() {
    if (failed)
      return (
        <View className="items-center gap-2 px-6 py-14">
          <Text className="text-body font-semibold text-ink">{tab === "friends" ? "好友加载失败" : "群聊加载失败"}</Text>
          {error !== "" && <Text className="text-center text-caption text-subtle">{error}</Text>}
          <Button label="重试" className="mt-2 px-8" onPress={() => void (tab === "friends" ? reload() : refreshConversations().catch(() => {}))} />
        </View>
      );
    if (loading) return <Skeleton />;
    if (keywordText)
      return (
        <Text className="px-6 py-14 text-center text-secondary text-subtle">
          没有名称包含“{keyword.trim()}”的{tab === "friends" ? "好友" : "群聊"}
        </Text>
      );
    if (tab === "groups") return <Text className="px-6 py-14 text-center text-secondary text-subtle">还没有加入群聊</Text>;
    return (
      <View className="items-center px-8 py-14">
        <View className="h-20 w-20 items-center justify-center rounded-full bg-primary50">
          <Icon name="users" size={40} color={colors.primary600} strokeWidth={1.6} />
        </View>
        <Text className="mt-4 text-body font-semibold text-ink">还没有好友</Text>
        <Text className="mt-1 text-center text-caption text-subtle">按用户名或昵称搜索，发送好友申请</Text>
        <Button label="添加好友" className="mt-6 w-[220px]" onPress={() => router.push("/add-friend")} />
      </View>
    );
  }

  const header = (
    <>
      {error !== "" && !failed && <Text className="bg-dangerBg px-4 py-2 text-caption text-danger">{error}</Text>}
      {!keywordText && (
        <View className="border-b-[10px] border-canvas">
          <Entry icon="userPlus" color={colors.entryAmber} label="新的朋友" badge={pendingReceived} onPress={() => router.push("/new-friends")} />
          <Entry icon="users" color={colors.entryGreen} label="发起群聊" onPress={() => router.push("/group-create")} />
        </View>
      )}
      <View className="bg-surface px-4 pb-2 pt-3">
        <Segmented
          label="联系人分类"
          value={tab}
          onChange={setTab}
          options={[
            { key: "friends", label: "好友", count: friends.length },
            { key: "groups", label: "群聊", count: groups.length },
          ]}
        />
        {tab === "friends" && !failed && !loading && friends.length > 0 && <Text className="mt-2 text-meta text-subtle">{onlineCount} 位好友在线</Text>}
      </View>
    </>
  );

  return (
    <SafeAreaView className="flex-1 bg-surface" edges={["top"]}>
      <View className="bg-surface px-4 pb-3 pt-2">
        <View className="h-11 flex-row items-center justify-between">
          <Text className="text-tabTitle text-ink" accessibilityRole="header">
            联系人
          </Text>
          <IconButton icon="userPlus" label="添加好友" onPress={() => router.push("/add-friend")} />
        </View>
        <View className="mt-2 h-10 flex-row items-center gap-2 rounded-md bg-fill px-3">
          <Icon name="search" size={18} color={colors.subtle} strokeWidth={2} />
          <TextInput
            className="min-w-0 flex-1 text-control text-ink"
            value={keyword}
            onChangeText={setKeyword}
            placeholder={tab === "friends" ? "搜索好友" : "搜索群聊"}
            placeholderTextColor={colors.placeholder}
            accessibilityLabel={tab === "friends" ? "搜索好友" : "搜索群聊"}
            returnKeyType="search"
          />
          {keyword !== "" && (
            <Pressable className="-mr-3 h-10 w-10 items-center justify-center" onPress={() => setKeyword("")} accessibilityRole="button" accessibilityLabel="清空搜索">
              <Icon name="close" size={16} color={colors.subtle} strokeWidth={2} />
            </Pressable>
          )}
        </View>
      </View>

      <FlatList
        className="flex-1 bg-surface"
        data={failed || loading ? [] : rows}
        keyExtractor={row => (row.kind === "letter" ? `letter-${row.letter}` : row.kind === "friend" ? row.friend.id : row.group.id)}
        keyboardShouldPersistTaps="handled"
        renderItem={({ item }) => {
          if (item.kind === "letter") return <Text className="bg-canvas px-4 py-1 text-caption font-semibold text-subtle">{item.letter}</Text>;
          if (item.kind === "friend") return <FriendRow friend={item.friend} onPress={() => router.push(`/friend/${item.friend.id}`)} onLongPress={() => setSheetFriend(item.friend)} />;
          return <GroupRow group={item.group} onPress={() => router.push(`/chat/${item.group.id}`)} onInfo={() => router.push(`/group/${item.group.id}`)} />;
        }}
        refreshControl={<RefreshControl refreshing={pulling} onRefresh={() => void pullToRefresh()} colors={[colors.primary600]} />}
        ListHeaderComponent={header}
        ListEmptyComponent={emptyState()}
        ListFooterComponent={
          rows.length === 0 || keywordText ? undefined : tab === "friends" ? (
            <Text className="py-5 text-center text-meta text-placeholder">{friends.length} 位好友 · 长按可发消息或删除</Text>
          ) : (
            <View className="items-center py-5">
              <Pressable
                className="h-10 flex-row items-center gap-1 rounded-full px-4 active:bg-primary50"
                onPress={() => router.push("/group-create")}
                accessibilityRole="button"
                accessibilityLabel="发起群聊"
              >
                <Icon name="plus" size={16} color={colors.primary700} strokeWidth={2.4} />
                <Text className="text-secondary font-semibold text-primary700">发起群聊</Text>
              </Pressable>
            </View>
          )
        }
      />

      {sheetFriend && (
        <ActionSheet
          title={sheetFriend.displayName}
          items={[
            { label: "发消息", onPress: () => void messageFriend(sheetFriend) },
            {
              label: "查看资料",
              onPress: () => {
                setSheetFriend(null);
                router.push(`/friend/${sheetFriend.id}`);
              },
            },
            {
              label: "删除好友",
              danger: true,
              onPress: () => {
                setSheetFriend(null);
                setDeleting(sheetFriend);
              },
            },
          ]}
          onClose={() => setSheetFriend(null)}
        />
      )}
      {deleting && (
        <ConfirmDialog
          message={`删除好友 ${deleting.displayName}？\n删除后，双方都不能再发私聊消息，聊天记录会保留。需要时可以重新申请添加。`}
          confirmLabel="删除"
          onConfirm={() => void removeFriend(deleting)}
          onCancel={() => setDeleting(null)}
        />
      )}
      <Toast text={toast.text} />
    </SafeAreaView>
  );
}
