// 聊天页（文字、图片、文件消息），对应 apps/web/src/pages/index.vue 的消息区与输入区：界面按手机习惯重新排版，规则与 Web 端相同。
// 含长按菜单（复制、收藏、撤回）、群聊 @ 提及、AI 助手的流式回复与确认卡片。
import { ApiError, type ConversationMember, ErrorCode, type Message, favoriteMessage, getConversation } from "@im-mall/api-client";
import * as Clipboard from "expo-clipboard";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, FlatList, KeyboardAvoidingView, Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { type ChatRow, buildChatRows } from "../../src/chatRows";
import { AddFriendDialog } from "../../src/components/AddFriendDialog";
import { AiStreamingBubble } from "../../src/components/AiStreaming";
import { ActionSheet, type MenuItem } from "../../src/components/ui/ActionSheet";
import { ConfirmDialog } from "../../src/components/ui/ConfirmDialog";
import { MessageRow } from "../../src/components/MessageRow";
import { MAX_LENGTH, canRecall, messageLength, titleOf } from "../../src/conversation";
import { describeError } from "../../src/errors";
import { mentionCandidates, mentionQuery, mentionedIds } from "../../src/mentions";
import { type PickResult, pickDocuments, pickFromLibrary, takePhoto } from "../../src/pickAttachments";
import { useAiStore } from "../../src/stores/ai";
import { useAuthStore } from "../../src/stores/auth";
import { useConversationsStore } from "../../src/stores/conversations";
import { useDraftsStore } from "../../src/stores/drafts";
import { selectConversationMessages, useMessagesStore } from "../../src/stores/messages";
import { useNotificationsStore } from "../../src/stores/notifications";
import { colors } from "../../src/theme";

/** 离底部不到这个距离算“停在底部”。 */
const AT_BOTTOM_PX = 80;
/** 从 @ 通知定位消息时最多向上加载的页数（docs/design/P3-04 Q2）。 */
const JUMP_MAX_PAGES = 20;

export default function ChatScreen() {
  const router = useRouter();
  const { conversationId: id } = useLocalSearchParams<{ conversationId: string }>();
  const me = useAuthStore(state => state.user);
  const listStatus = useConversationsStore(state => state.status);
  const conversation = useConversationsStore(state => state.conversations.find(item => item.id === id));
  const kicked = useConversationsStore(state => state.kickedIds.includes(id));
  const thread = useMessagesStore(selectConversationMessages(id));
  /** AI 助手正在生成的回复；没有时为 undefined。 */
  const aiStreaming = useAiStore(state => state.streaming[id]);

  const list = useRef<FlatList<ChatRow>>(null);
  const atBottom = useRef(true);
  const lastKey = useRef<string | undefined>(undefined);
  const [loadError, setLoadError] = useState("");
  const [olderError, setOlderError] = useState("");
  /** 不在底部时来了别人的新消息：显示“有新消息”，在回到底部之前不标为已读。 */
  const [newBelow, setNewBelow] = useState(false);
  /** newBelow 的即时值：同一次渲染里的 effect 之间要读到最新的判断，不能等下一次渲染。 */
  const newBelowNow = useRef(false);
  function markNewBelow(value: boolean) {
    newBelowNow.current = value;
    setNewBelow(value);
  }
  const [text, setText] = useState("");
  const [draftReady, setDraftReady] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  /** 选择图片、文件后没通过检查的提示。 */
  const [pickNotice, setPickNotice] = useState("");
  const [cameraDenied, setCameraDenied] = useState(false);
  /** 群成员（会话详情里的成员列表）：@ 提及和撤回的权限判断用。按会话记，切换会话时不会用到上一个会话的。 */
  const [loadedMembers, setLoadedMembers] = useState<{ id: string; list: ConversationMember[] }>({ id: "", list: [] });
  const members = loadedMembers.id === id ? loadedMembers.list : [];
  /** 长按菜单对应的消息；确认撤回对话框对应的消息。 */
  const [menuFor, setMenuFor] = useState<Message | null>(null);
  const [recallFor, setRecallFor] = useState<Message | null>(null);
  /** 复制、收藏、撤回的结果提示。 */
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);
  /** 已不是好友的私聊：是否正在填写“重新发送好友申请”。 */
  const [reAdding, setReAdding] = useState(false);
  /** 输入框光标位置，用来判断是否正在输入“@关键词”。选中成员后用 forcedSelection 把光标放到插入的文字之后。 */
  const [cursor, setCursor] = useState(0);
  const [forcedSelection, setForcedSelection] = useState<{ start: number; end: number } | undefined>();

  // 进入会话：加载最新一页（已加载过则补齐）。被移出的群聊只读，不再请求服务端（会返回 404）。
  const enter = useCallback(() => {
    setLoadError("");
    useMessagesStore
      .getState()
      .open(id)
      .catch(error => setLoadError(describeError(error)));
  }, [id]);
  useEffect(() => {
    useMessagesStore.getState().setViewing(id);
    if (!useConversationsStore.getState().kickedIds.includes(id)) enter();
    return () => useMessagesStore.getState().setViewing(null);
  }, [id, enter]);

  // 群聊加载成员；成员数、自己的角色或禁言状态变化时（conversation.updated）重新加载。被移出后请求会返回 404，保留已有的成员。
  const isGroup = conversation?.type === "group";
  const membersKey = `${conversation?.memberCount}-${conversation?.myRole}-${conversation?.canSend}`;
  useEffect(() => {
    if (!isGroup || kicked) return;
    let current = true;
    getConversation(id)
      .then(detail => current && setLoadedMembers({ id, list: detail.members }))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [id, isGroup, kicked, membersKey]);

  // 成功提示 2 秒后消失；失败原因保留到下一次操作。
  useEffect(() => {
    if (!notice || notice.error) return;
    const timer = setTimeout(() => setNotice(null), 2000);
    return () => clearTimeout(timer);
  }, [notice]);

  // 恢复草稿：读取完成之前输入框不可编辑，避免输入被草稿覆盖。
  const myId = me?.id ?? "";
  useEffect(() => {
    let current = true;
    setDraftReady(false);
    useDraftsStore
      .getState()
      .load(myId)
      .then(() => {
        if (!current) return;
        setText(useDraftsStore.getState().get(id));
        setDraftReady(true);
      });
    return () => {
      current = false;
    };
  }, [id, myId]);

  const rows = useMemo(
    () =>
      buildChatRows(
        thread.messages,
        thread.pending,
        { id: myId, displayName: me?.displayName ?? "", avatarUrl: me?.avatarUrl ?? null },
        new Date(),
        members.map(m => ({ id: m.id, name: m.displayName })),
      ),
    [thread.messages, thread.pending, myId, me?.displayName, me?.avatarUrl, members],
  );

  function scrollToBottom() {
    markNewBelow(false);
    list.current?.scrollToOffset({ offset: 0, animated: true });
  }

  // 末尾出现新的一行时：自己发的消息或本来就在底部则滚到底，否则提示“有新消息”。
  useEffect(() => {
    const previous = lastKey.current;
    const last = rows.at(-1);
    lastKey.current = last?.key;
    if (!previous || !last || previous === last.key) return;
    if (atBottom.current || (last.kind === "msg" && last.mine)) scrollToBottom();
    else markNewBelow(true);
  }, [rows]);

  // 正在看的会话有未读时标为已读：打开会话、停在底部时来了新消息、回到前台补齐之后、滚回底部。
  // 往上翻历史时来了新消息（newBelow 为 true）不算看到。必须排在上面“新的一行”的 effect 之后：同一次渲染里先判断出有新消息，再决定是否标为已读。
  const unread = conversation?.unreadCount ?? 0;
  useEffect(() => {
    if (unread > 0 && !newBelowNow.current) useConversationsStore.getState().markRead(id);
  }, [id, unread, newBelow]);

  // ---------- 从 @ 通知定位到消息（docs/design/P3-04 Q2） ----------
  const jumpTarget = useNotificationsStore(state => state.jumpTarget);
  const jumpPages = useRef(0);
  /** 刚定位到的消息：高亮 2 秒。 */
  const [flashId, setFlashId] = useState<string | null>(null);
  // 离开聊天页时放弃还没完成的定位。
  useEffect(() => () => useNotificationsStore.getState().setJumpTarget(null), [id]);
  useEffect(() => {
    if (jumpTarget?.conversationId !== id || thread.status !== "ready" || thread.loadingBefore) return;
    const first = thread.messages[0];
    // 缓存的会话还没补齐到这条消息：等补齐完成。
    if ((thread.messages.at(-1)?.seq ?? 0) < jumpTarget.seq) return;
    // 消息更早时向上逐页加载，直到出现它。
    if (first && first.seq > jumpTarget.seq && thread.hasMoreBefore && jumpPages.current < JUMP_MAX_PAGES) {
      jumpPages.current++;
      useMessagesStore
        .getState()
        .loadOlder(id)
        .catch(error => {
          setOlderError(describeError(error));
          useNotificationsStore.getState().setJumpTarget(null);
        });
      return;
    }
    jumpPages.current = 0;
    useNotificationsStore.getState().setJumpTarget(null);
    if (thread.messages.some(m => m.id === jumpTarget.messageId)) setFlashId(jumpTarget.messageId);
  }, [id, jumpTarget, thread]);

  // 等这条消息渲染进列表后滚动过去（打开会话时的滚到底部已经完成）。
  useEffect(() => {
    if (!flashId) return;
    const frame = requestAnimationFrame(() => scrollToMessage(flashId));
    const timer = setTimeout(() => setFlashId(null), 2000);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [flashId]);

  function scrollToMessage(messageId: string) {
    // 倒置列表的下标从最新一条算起。
    const index = rows.toReversed().findIndex(row => row.key === messageId);
    if (index >= 0) list.current?.scrollToIndex({ index, viewPosition: 0.5, animated: false });
  }

  function loadOlder() {
    setOlderError("");
    useMessagesStore
      .getState()
      .loadOlder(id)
      .catch(error => setOlderError(describeError(error)));
  }

  function onChangeText(value: string) {
    setText(value);
    useDraftsStore.getState().set(id, value);
  }

  const length = messageLength(text);
  const canSubmit = length >= 1 && length <= MAX_LENGTH;
  function submit() {
    if (!canSubmit) return;
    const content = text.replace(/\r\n?/g, "\n").trim();
    // 群聊：正文中出现“@昵称”的成员；私聊不提供 @。
    const mentions = isGroup
      ? mentionedIds(
          content,
          members.filter(m => m.id !== myId).map(m => ({ id: m.id, name: m.displayName })),
        )
      : [];
    useMessagesStore.getState().send(id, content, mentions);
    onChangeText("");
    scrollToBottom();
  }

  // ---------- @提及 ----------
  // 输入框内容变化后，光标位置由 onSelectionChange 随后更新，所以用 min 防止光标暂时超出文字。
  const mentionPick = isGroup && draftReady ? mentionQuery(text, Math.min(cursor, text.length)) : null;
  const candidates = mentionPick ? mentionCandidates(members, myId, mentionPick.query) : [];

  /** 选中一个成员：把“@关键词”替换为“@昵称 ”，光标移到空格之后。 */
  function pickMention(member: ConversationMember) {
    if (!mentionPick) return;
    const inserted = `@${member.displayName} `;
    onChangeText(text.slice(0, mentionPick.start) + inserted + text.slice(Math.min(cursor, text.length)));
    const end = mentionPick.start + inserted.length;
    setCursor(end);
    setForcedSelection({ start: end, end });
  }

  // ---------- 长按消息：复制、收藏、撤回 ----------
  /** 与 Web 端 canRecallMessage 相同：自己 2 分钟内的消息；群主、管理员可撤回成员的消息；被禁言、被移出时不能。 */
  function canRecallMessage(message: Message): boolean {
    if (!conversation || kicked) return false;
    return canRecall({
      conversationType: conversation.type,
      myId,
      myRole: conversation.myRole,
      // 群聊的 canSend 为 false 只有被禁言一种情况（被移出的已由 kicked 排除）。
      muted: conversation.type === "group" && !conversation.canSend,
      senderId: message.sender.id,
      senderRole: members.find(m => m.id === message.sender.id)?.role,
      createdAt: message.createdAt,
      now: Date.now(),
    });
  }

  /** 与 Web 端 canFavoriteMessage 相同：未撤回的文字、图片、文件消息；被移出时不能。 */
  function canFavoriteMessage(message: Message): boolean {
    return !kicked && !message.recall && (message.type === "text" || message.type === "image" || message.type === "file");
  }

  function menuItems(message: Message): MenuItem[] {
    const items: MenuItem[] = [];
    if (message.type === "text") items.push({ label: "复制", onPress: () => copy(message) });
    if (canFavoriteMessage(message)) items.push({ label: "收藏", onPress: () => favorite(message) });
    if (canRecallMessage(message)) items.push({ label: "撤回", danger: true, onPress: () => askRecall(message) });
    return items;
  }

  function openMenu(message: Message) {
    setNotice(null);
    if (menuItems(message).length) setMenuFor(message);
  }

  async function copy(message: Message) {
    setMenuFor(null);
    try {
      await Clipboard.setStringAsync(message.content);
      setNotice({ text: "已复制", error: false });
    } catch {
      setNotice({ text: "复制失败，请重试", error: true });
    }
  }

  async function favorite(message: Message) {
    setMenuFor(null);
    try {
      await favoriteMessage(message.id);
      setNotice({ text: "已收藏", error: false });
    } catch (error) {
      // 重复收藏不算错误（F01 PRD D12）。
      if (error instanceof ApiError && error.code === ErrorCode.CONFLICT && error.message === "已收藏") setNotice({ text: "已收藏", error: false });
      else setNotice({ text: describeError(error), error: true });
    }
  }

  function askRecall(message: Message) {
    setMenuFor(null);
    setRecallFor(message);
  }

  async function recall(message: Message) {
    setRecallFor(null);
    try {
      await useMessagesStore.getState().recall(id, message);
    } catch (error) {
      setNotice({ text: describeError(error), error: true });
    }
  }

  /** 选择图片或文件：通过检查的按选择顺序逐条发送，其余提示原因，不上传。 */
  async function pick(picker: () => Promise<PickResult>) {
    setMenuOpen(false);
    setPickNotice("");
    setCameraDenied(false);
    let result: PickResult;
    try {
      result = await picker();
    } catch {
      setPickNotice("无法读取所选文件，请重试");
      return;
    }
    setCameraDenied(result.permissionDenied);
    setPickNotice(result.errors.join("\n"));
    for (const file of result.files) useMessagesStore.getState().sendAttachment(id, file);
    if (result.files.length) scrollToBottom();
  }

  /** 不能发言的原因，文案与 Web 端相同；可以发言时为 null。 */
  function blockedReason(): string | null {
    if (kicked) return "你已被移出该群聊，无法发送消息，已加载的历史消息仍可查看。";
    if (conversation?.canSend !== false) return null;
    return conversation.type === "group" ? "你已被禁言，暂时不能发言，历史消息仍可查看。" : "你们已不是好友，无法发送新消息，历史消息仍可查看。";
  }
  const blocked = blockedReason();
  /** 对方已不是好友的私聊可以重新发送好友申请；被禁言、被移出的群聊不行。 */
  const reAddTarget = !kicked && conversation?.type === "direct" && conversation.canSend === false ? conversation.peer : null;

  // 重新发送好友申请成功；对方也向我申请过时直接成为好友，可以继续聊天。
  function onReAddSent(accepted: boolean) {
    setReAdding(false);
    if (accepted) useConversationsStore.getState().setCanSend(id, true);
    setNotice({ text: accepted ? "对方也向你发送过申请，已重新成为好友" : "好友申请已发送，等待对方验证", error: false });
  }

  const missing = !conversation && !kicked && listStatus === "ready";

  function body() {
    if (missing) return <Text style={styles.notice}>会话不存在，或你已不在这个会话中</Text>;
    if (thread.status === "error")
      return (
        <View style={styles.center}>
          <Text style={styles.notice}>{loadError || "消息加载失败"}</Text>
          <Pressable onPress={enter} accessibilityRole="button" accessibilityLabel="重新加载">
            <Text style={styles.link}>重新加载</Text>
          </Pressable>
        </View>
      );
    if (thread.status !== "ready" && !thread.readOnly)
      return (
        <View style={styles.center}>
          <ActivityIndicator color={colors.primary} />
        </View>
      );
    return (
      <View style={styles.flex}>
        <FlatList
          ref={list}
          testID="chat-list"
          // 倒置列表：最新的消息在底部，数据从新到旧排列；停在底部时来了新消息自然可见。
          inverted
          data={rows.toReversed()}
          keyExtractor={row => row.key}
          renderItem={({ item }) => (
            <MessageRow
              row={item}
              group={isGroup}
              myId={myId}
              flash={item.key === flashId}
              onLongPress={openMenu}
              onRetry={cid => useMessagesStore.getState().retry(id, cid)}
              onDiscard={cid => useMessagesStore.getState().discard(id, cid)}
            />
          )}
          // 倒置列表的“头部”在最底部：正在生成的 AI 回复显示在最新一条消息之后。
          ListHeaderComponent={aiStreaming ? <AiStreamingBubble streaming={aiStreaming} group={isGroup} /> : undefined}
          // 目标消息还没渲染过时 scrollToIndex 会失败：先按平均高度滚过去，渲染出来后再对准。
          onScrollToIndexFailed={({ index, averageItemLength }) => {
            list.current?.scrollToOffset({ offset: averageItemLength * index, animated: false });
            setTimeout(() => list.current?.scrollToIndex({ index, viewPosition: 0.5, animated: false }), 100);
          }}
          onEndReached={loadOlder}
          onEndReachedThreshold={0.5}
          onScroll={event => {
            atBottom.current = event.nativeEvent.contentOffset.y < AT_BOTTOM_PX;
            if (atBottom.current) markNewBelow(false);
          }}
          scrollEventThrottle={100}
          keyboardShouldPersistTaps="handled"
          ListEmptyComponent={<Text style={[styles.notice, styles.flipped]}>还没有消息，打个招呼吧</Text>}
          ListFooterComponent={
            thread.hasMoreBefore ? (
              <Pressable onPress={loadOlder} style={styles.older} accessibilityRole="button" accessibilityLabel="查看更早的消息">
                <Text style={styles.link}>{thread.loadingBefore ? "加载中…" : "查看更早的消息"}</Text>
                {olderError ? <Text style={styles.error}>{olderError}</Text> : null}
              </Pressable>
            ) : undefined
          }
        />
        {newBelow && (
          <Pressable style={styles.newBelow} onPress={scrollToBottom} accessibilityRole="button" accessibilityLabel="有新消息">
            <Text style={styles.newBelowText}>有新消息</Text>
          </Pressable>
        )}
      </View>
    );
  }

  return (
    <SafeAreaView style={styles.page}>
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} hitSlop={12} accessibilityRole="button" accessibilityLabel="返回">
          <Text style={styles.back}>‹</Text>
        </Pressable>
        <Text style={styles.title} numberOfLines={1}>
          {conversation ? titleOf(conversation) : "聊天"}
        </Text>
        {isGroup && (
          <Pressable onPress={() => router.push(`/group/${id}`)} hitSlop={12} accessibilityRole="button" accessibilityLabel="群资料">
            <Text style={styles.more}>⋯</Text>
          </Pressable>
        )}
      </View>
      {notice && (
        <View style={styles.banner} accessibilityRole="alert">
          <Text style={notice.error ? styles.error : styles.noticeOk}>{notice.text}</Text>
        </View>
      )}
      {reAdding && reAddTarget && <AddFriendDialog target={reAddTarget} onClose={() => setReAdding(false)} onSent={request => onReAddSent(request.status === "accepted")} />}
      {menuFor && <ActionSheet items={menuItems(menuFor)} onClose={() => setMenuFor(null)} />}
      {recallFor && <ConfirmDialog message="确定撤回这条消息吗？" confirmLabel="确认撤回" onConfirm={() => recall(recallFor)} onCancel={() => setRecallFor(null)} />}
      <KeyboardAvoidingView behavior="padding" style={styles.flex}>
        {body()}
        {blocked ? (
          <View style={styles.blocked} accessibilityRole="alert">
            <Text style={styles.blockedText}>{blocked}</Text>
            {reAddTarget && (
              <Pressable onPress={() => setReAdding(true)} accessibilityRole="button" accessibilityLabel="重新发送好友申请">
                <Text style={[styles.link, styles.reAdd]}>重新发送好友申请</Text>
              </Pressable>
            )}
          </View>
        ) : (
          <View>
            {candidates.length > 0 && (
              <ScrollView style={styles.mentions} keyboardShouldPersistTaps="handled" accessibilityLabel="可 @ 的成员">
                {candidates.map(member => (
                  <Pressable key={member.id} style={styles.mentionItem} onPress={() => pickMention(member)} accessibilityRole="button" accessibilityLabel={`@${member.displayName}`}>
                    <Text style={styles.mentionName}>{member.displayName}</Text>
                    <Text style={styles.mentionUser}>{member.username}</Text>
                  </Pressable>
                ))}
              </ScrollView>
            )}
            {menuOpen && (
              <View style={styles.menu}>
                <Pressable onPress={() => pick(pickFromLibrary)} accessibilityRole="button" accessibilityLabel="从相册选择">
                  <Text style={styles.menuItem}>相册</Text>
                </Pressable>
                <Pressable onPress={() => pick(takePhoto)} accessibilityRole="button" accessibilityLabel="拍照">
                  <Text style={styles.menuItem}>拍照</Text>
                </Pressable>
                <Pressable onPress={() => pick(pickDocuments)} accessibilityRole="button" accessibilityLabel="选择文件">
                  <Text style={styles.menuItem}>文件</Text>
                </Pressable>
              </View>
            )}
            {cameraDenied && (
              <View style={styles.pickNotice} accessibilityRole="alert">
                <Text style={styles.error}>没有相机权限，请在系统设置中开启后重试</Text>
                <Pressable onPress={() => Linking.openSettings()} accessibilityRole="button" accessibilityLabel="去系统设置">
                  <Text style={styles.link}>去设置</Text>
                </Pressable>
              </View>
            )}
            {pickNotice ? (
              <View style={styles.pickNotice} accessibilityRole="alert">
                <Text style={styles.error}>{pickNotice}</Text>
              </View>
            ) : null}
            <View style={styles.composer}>
              <Pressable style={styles.attach} onPress={() => setMenuOpen(open => !open)} accessibilityRole="button" accessibilityLabel="添加图片或文件">
                <Text style={styles.attachText}>+</Text>
              </Pressable>
              <TextInput
                style={styles.input}
                value={text}
                onChangeText={onChangeText}
                onSelectionChange={event => {
                  setCursor(event.nativeEvent.selection.start);
                  setForcedSelection(undefined);
                }}
                selection={forcedSelection}
                editable={draftReady}
                multiline
                placeholder="输入消息"
                placeholderTextColor={colors.muted}
                accessibilityLabel="消息输入框"
              />
              {length > 1800 && <Text style={[styles.count, length > MAX_LENGTH && styles.error]}>{`${length} / ${MAX_LENGTH}`}</Text>}
              <Pressable
                style={[styles.send, !canSubmit && styles.sendDisabled]}
                onPress={submit}
                disabled={!canSubmit}
                accessibilityRole="button"
                accessibilityLabel="发送"
                accessibilityState={{ disabled: !canSubmit }}
              >
                <Text style={styles.sendText}>发送</Text>
              </Pressable>
            </View>
          </View>
        )}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  flex: { flex: 1 },
  header: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.border },
  back: { fontSize: 32, lineHeight: 32, color: colors.primary },
  title: { flex: 1, fontSize: 17, fontWeight: "600", color: colors.text },
  more: { fontSize: 24, lineHeight: 24, color: colors.primary },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 8 },
  banner: { borderBottomWidth: 1, borderBottomColor: colors.border, paddingHorizontal: 16, paddingVertical: 8 },
  noticeOk: { fontSize: 13, color: colors.success },
  mentions: { maxHeight: 200, borderTopWidth: 1, borderTopColor: colors.border },
  mentionItem: { flexDirection: "row", alignItems: "baseline", gap: 8, paddingHorizontal: 16, paddingVertical: 10 },
  mentionName: { fontSize: 15, color: colors.text },
  mentionUser: { fontSize: 12, color: colors.muted },
  notice: { padding: 24, textAlign: "center", fontSize: 14, color: colors.muted },
  // 倒置列表里的内容是上下翻转的，空状态文字翻回来。
  flipped: { transform: [{ scaleY: -1 }] },
  link: { fontSize: 14, color: colors.primary },
  error: { fontSize: 12, color: colors.danger },
  older: { alignItems: "center", gap: 4, padding: 12 },
  newBelow: { position: "absolute", bottom: 12, alignSelf: "center", borderRadius: 16, backgroundColor: colors.primary, paddingHorizontal: 14, paddingVertical: 6 },
  newBelowText: { fontSize: 13, color: "#ffffff" },
  blocked: { borderTopWidth: 1, borderTopColor: colors.border, padding: 16 },
  reAdd: { textAlign: "center", marginTop: 8 },
  blockedText: { textAlign: "center", fontSize: 14, color: colors.muted },
  composer: { flexDirection: "row", alignItems: "flex-end", gap: 8, borderTopWidth: 1, borderTopColor: colors.border, paddingHorizontal: 12, paddingVertical: 8 },
  input: { flex: 1, maxHeight: 120, borderRadius: 18, backgroundColor: colors.bubbleOther, paddingHorizontal: 14, paddingVertical: 8, fontSize: 15, color: colors.text },
  menu: { flexDirection: "row", gap: 24, borderTopWidth: 1, borderTopColor: colors.border, paddingHorizontal: 16, paddingVertical: 12 },
  menuItem: { fontSize: 15, color: colors.primary },
  pickNotice: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 6 },
  attach: { width: 36, height: 36, alignItems: "center", justifyContent: "center", borderRadius: 18, backgroundColor: colors.bubbleOther },
  attachText: { fontSize: 22, lineHeight: 24, color: colors.muted },
  count: { fontSize: 11, color: colors.muted },
  send: { borderRadius: 18, backgroundColor: colors.primary, paddingHorizontal: 16, paddingVertical: 9 },
  sendDisabled: { opacity: 0.4 },
  sendText: { fontSize: 15, fontWeight: "600", color: "#ffffff" },
});
