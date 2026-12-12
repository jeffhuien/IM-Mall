// “消息”标签：会话列表，对应 apps/web/src/pages/index.vue 的会话列表部分。原型：ui-design/mobile/messages.html。
import type { ConversationSummary } from "@im-mall/api-client";
import { useRouter } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, RefreshControl, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { ActionSheet, type MenuItem } from "../../src/components/ui/ActionSheet";
import { Avatar } from "../../src/components/ui/Avatar";
import { Badge } from "../../src/components/ui/Badge";
import { Button } from "../../src/components/ui/Button";
import { Icon } from "../../src/components/ui/Icon";
import { IconButton } from "../../src/components/ui/IconButton";
import { formatListTime, summaryOf, titleOf } from "../../src/conversation";
import { describeError } from "../../src/errors";
import { useAiStore } from "../../src/stores/ai";
import { useAuthStore } from "../../src/stores/auth";
import { useConversationsStore } from "../../src/stores/conversations";
import { useDraftsStore } from "../../src/stores/drafts";
import { useMessagesStore } from "../../src/stores/messages";
import { useSocketStore } from "../../src/stores/socket";
import { colors, motion } from "../../src/tokens";

/** 断线横幅上的“重试”：丢掉旧连接重新连。 */
function reconnect() {
  const { disconnect, connect } = useSocketStore.getState();
  disconnect();
  connect();
}

function BotTag() {
  return <Text className="flex-none rounded bg-primary50 px-1 text-badge text-primary700">机器人</Text>;
}

type RowProps = {
  conversation: ConversationSummary;
  myId: string;
  draft: string;
  sendFailed: boolean;
  onPress: () => void;
  onLongPress: () => void;
};

function ConversationRow({ conversation, myId, draft, sendFailed, onPress, onLongPress }: RowProps) {
  const title = titleOf(conversation);
  const group = conversation.type === "group";
  const bot = conversation.peer?.isBot ?? false;
  return (
    <Pressable
      className="flex-row items-center gap-3 bg-surface pl-4 active:bg-pressed"
      onPress={onPress}
      onLongPress={onLongPress}
      delayLongPress={motion.longPress}
      accessibilityRole="button"
      accessibilityLabel={`${title}，${conversation.unreadCount} 条未读`}
    >
      <View className="py-3">
        <Avatar name={title} url={group ? null : (conversation.peer?.avatarUrl ?? null)} size={52} group={group} bot={bot} />
      </View>
      <View className="min-w-0 flex-1 justify-center gap-1 self-stretch border-b border-divider pr-4">
        <View className="flex-row items-center justify-between gap-2">
          <View className="min-w-0 flex-1 flex-row items-center gap-1.5">
            <Text className="flex-shrink text-body font-semibold text-ink" numberOfLines={1}>
              {title}
            </Text>
            {group && <Text className="flex-none text-caption text-subtle">({conversation.memberCount})</Text>}
            {bot && <BotTag />}
          </View>
          <Text className="flex-none text-meta text-subtle">{formatListTime(conversation.lastMessageAt ?? conversation.createdAt)}</Text>
        </View>
        <View className="flex-row items-center gap-1.5">
          {sendFailed && (
            <View accessibilityLabel="发送失败" accessibilityRole="image">
              <Icon name="alertCircle" size={16} color={colors.danger} />
            </View>
          )}
          <Text className="min-w-0 flex-1 text-secondary text-subtle" numberOfLines={1}>
            {draft ? <Text className="text-danger">[草稿] </Text> : conversation.mentionedMe ? <Text className="text-danger">[有人@我] </Text> : null}
            {draft || summaryOf(conversation, myId)}
          </Text>
          <Badge count={conversation.unreadCount} />
        </View>
      </View>
    </Pressable>
  );
}

/** 列表首次加载时的占位行。 */
function Skeleton() {
  return (
    <View accessibilityLabel="会话加载中" accessibilityState={{ busy: true }}>
      {Array.from({ length: 8 }, (_, index) => (
        <View key={index} className="flex-row items-center gap-3 px-4 py-3">
          <View className="h-[52px] w-[52px] animate-pulse rounded-full bg-fill" />
          <View className="flex-1 gap-2">
            <View className="h-3.5 w-2/5 animate-pulse rounded bg-fill" />
            <View className="h-3 w-4/5 animate-pulse rounded bg-fill" />
          </View>
        </View>
      ))}
    </View>
  );
}

export default function MessagesTab() {
  const router = useRouter();
  const myId = useAuthStore(state => state.user?.id ?? "");
  const status = useConversationsStore(state => state.status);
  const conversations = useConversationsStore(state => state.conversations);
  const refresh = useConversationsStore(state => state.refresh);
  const assistantId = useAiStore(state => state.assistantId);
  const disconnected = useSocketStore(state => state.disconnected);
  const socketStatus = useSocketStore(state => state.status);
  const drafts = useDraftsStore(state => state.items);
  const byConversation = useMessagesStore(state => state.byConversation);
  const [pulling, setPulling] = useState(false);
  const [error, setError] = useState("");
  const [openingAi, setOpeningAi] = useState(false);
  const [plusOpen, setPlusOpen] = useState(false);
  const [keyword, setKeyword] = useState("");
  const [sheetTarget, setSheetTarget] = useState<ConversationSummary | null>(null);
  /** 已有 AI 助手私聊（发过消息才出现在列表里）后，它作为普通会话显示，不再重复显示入口。 */
  const showAiEntry = !!assistantId && !conversations.some(item => item.type === "direct" && item.peer?.id === assistantId);

  // 进入页面时刷新一次（连接成功后 socket store 也会刷新，两者共用同一次请求）。
  useEffect(() => {
    refresh().catch(() => {});
  }, [refresh]);

  // 会话行要显示草稿：草稿按用户保存，这里先读出来（已读过时什么也不做）。
  useEffect(() => {
    if (myId) void useDraftsStore.getState().load(myId);
  }, [myId]);

  const keywordText = keyword.trim().toLowerCase();
  const shown = useMemo(() => (keywordText ? conversations.filter(item => titleOf(item).toLowerCase().includes(keywordText)) : conversations), [conversations, keywordText]);

  const loadingFirst = !conversations.length && (status === "idle" || status === "loading");
  // 首次连接中不算“已断开”；连接失败后 socket store 的状态变为 reconnecting。
  const offline = disconnected && socketStatus !== "connecting";
  const syncing = !offline && (socketStatus === "connecting" || loadingFirst);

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

  /** 点击固定入口：创建（或取得）与 AI 助手的私聊并进入，对照 Web 端 openAiChat。 */
  async function openAiChat() {
    if (!assistantId || openingAi) return;
    setOpeningAi(true);
    setError("");
    try {
      const conversation = await useConversationsStore.getState().openDirect(assistantId);
      router.push(`/chat/${conversation.id}`);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setOpeningAi(false);
    }
  }

  /** 长按面板里的操作；目前只有“标为已读”（置顶、免打扰、删除后端没有），没有可用操作时不弹出。 */
  function sheetItems(conversation: ConversationSummary): MenuItem[] {
    if (conversation.unreadCount === 0) return [];
    return [
      {
        label: "标为已读",
        onPress: () => {
          setSheetTarget(null);
          useConversationsStore.getState().markRead(conversation.id);
        },
      },
    ];
  }

  function openSheet(conversation: ConversationSummary) {
    if (sheetItems(conversation).length) setSheetTarget(conversation);
  }

  function emptyState() {
    if (keywordText) return <Text className="px-6 py-16 text-center text-secondary text-subtle">没有名称包含“{keyword.trim()}”的会话</Text>;
    return (
      <View className="flex-1 items-center justify-center px-8 pb-16">
        <View className="h-20 w-20 items-center justify-center rounded-full bg-primary50">
          <Icon name="chat" size={40} color={colors.primary600} strokeWidth={1.6} />
        </View>
        <Text className="mt-4 text-body font-semibold text-ink">还没有会话</Text>
        <Text className="mt-1 text-center text-caption text-subtle">先添加好友，再从联系人发起私聊；{showAiEntry ? "\n也可以直接问 AI 助手。" : ""}</Text>
        <View className="mt-6 w-full max-w-[240px] gap-2.5">
          <Button label="添加好友" onPress={() => router.push("/add-friend")} />
          {showAiEntry && <Button label="和 AI 助手聊聊" variant="secondary" loading={openingAi} onPress={() => void openAiChat()} />}
        </View>
      </View>
    );
  }

  function body() {
    if (status === "error" && !conversations.length)
      return (
        <View className="flex-1 items-center justify-center gap-2 px-6">
          <Text className="text-body font-semibold text-ink">会话加载失败</Text>
          {error !== "" && <Text className="text-center text-caption text-subtle">{error}</Text>}
          <Button label="重试" className="mt-2 px-8" onPress={() => void reload()} />
        </View>
      );
    if (loadingFirst) return <Skeleton />;
    return (
      <FlatList
        data={shown}
        keyExtractor={item => item.id}
        renderItem={({ item }) => (
          <ConversationRow
            conversation={item}
            myId={myId}
            draft={(drafts[item.id]?.text ?? "").trim().replaceAll("\n", " ")}
            sendFailed={byConversation[item.id]?.pending.some(p => p.state === "failed") ?? false}
            onPress={() => router.push(`/chat/${item.id}`)}
            onLongPress={() => openSheet(item)}
          />
        )}
        refreshControl={<RefreshControl refreshing={pulling} onRefresh={() => void pullToRefresh()} colors={[colors.primary600]} />}
        contentContainerClassName={shown.length ? undefined : "grow"}
        ListHeaderComponent={
          <>
            {error !== "" && <Text className="bg-dangerBg px-4 py-2 text-caption text-danger">{error}</Text>}
            {showAiEntry && conversations.length > 0 && !keywordText && (
              <Pressable
                className="flex-row items-center gap-3 bg-surface pl-4 active:bg-pressed"
                onPress={() => void openAiChat()}
                disabled={openingAi}
                accessibilityRole="button"
                accessibilityLabel="AI 助手"
              >
                <View className="py-3">
                  <Avatar name="AI 助手" url={null} size={52} bot />
                </View>
                <View className="min-w-0 flex-1 gap-1 border-b border-divider pb-3 pr-4 pt-0.5">
                  <View className="flex-row items-center gap-1.5">
                    <Text className="text-body font-semibold text-ink">AI 助手</Text>
                    <BotTag />
                  </View>
                  <Text className="text-secondary text-subtle" numberOfLines={1}>
                    {openingAi ? "正在打开…" : "总结聊天、回答问题、推荐商品，点这里开始对话"}
                  </Text>
                </View>
              </Pressable>
            )}
          </>
        }
        ListEmptyComponent={emptyState()}
      />
    );
  }

  return (
    <SafeAreaView className="flex-1 bg-surface" edges={["top"]}>
      <View className="bg-surface px-4 pb-3 pt-2">
        <View className="h-11 flex-row items-center justify-between">
          <View className="min-w-0 flex-row items-center gap-2">
            <Text className="text-tabTitle text-ink" accessibilityRole="header">
              消息
            </Text>
            {syncing && (
              <View className="flex-row items-center gap-1" accessibilityRole="alert">
                <ActivityIndicator size="small" color={colors.subtle} />
                <Text className="text-caption text-subtle">收取中</Text>
              </View>
            )}
            {offline && (
              <Text className="text-caption text-warning" accessibilityRole="alert">
                未连接
              </Text>
            )}
          </View>
          <IconButton icon="plusCircle" label="新建" onPress={() => setPlusOpen(true)} strokeWidth={2} />
        </View>
        <View className="mt-2 h-10 flex-row items-center gap-2 rounded-md bg-fill px-3">
          <Icon name="search" size={18} color={colors.subtle} strokeWidth={2} />
          <TextInput
            className="min-w-0 flex-1 text-control text-ink"
            value={keyword}
            onChangeText={setKeyword}
            placeholder="搜索会话"
            placeholderTextColor={colors.placeholder}
            accessibilityLabel="搜索会话"
            returnKeyType="search"
          />
          {keyword !== "" && (
            <Pressable className="-mr-3 h-10 w-10 items-center justify-center" onPress={() => setKeyword("")} accessibilityRole="button" accessibilityLabel="清空搜索">
              <Icon name="close" size={16} color={colors.subtle} strokeWidth={2} />
            </Pressable>
          )}
        </View>
      </View>

      {offline && (
        <View className="flex-row items-center gap-2 bg-warningBg px-4 py-2" accessibilityRole="alert">
          <Icon name="wifiOff" size={16} color={colors.warningText} strokeWidth={2} />
          <Text className="flex-1 text-caption text-warningText">网络连接已断开，正在重连…</Text>
          <Pressable className="-my-2 h-9 justify-center rounded-lg px-2 active:opacity-60" onPress={reconnect} accessibilityRole="button" accessibilityLabel="重试连接">
            <Text className="text-caption font-semibold text-warningText">重试</Text>
          </Pressable>
        </View>
      )}

      <View className="flex-1 bg-surface">{body()}</View>

      {plusOpen && (
        <ActionSheet
          items={[
            {
              label: "发起群聊",
              onPress: () => {
                setPlusOpen(false);
                router.push("/group-create");
              },
            },
            {
              label: "添加好友",
              onPress: () => {
                setPlusOpen(false);
                router.push("/add-friend");
              },
            },
          ]}
          onClose={() => setPlusOpen(false)}
        />
      )}
      {sheetTarget && <ActionSheet title={titleOf(sheetTarget)} items={sheetItems(sheetTarget)} onClose={() => setSheetTarget(null)} />}
    </SafeAreaView>
  );
}
