// 群资料页（从群聊的聊天页顶部进入），对应 apps/web/src/pages/index.vue 的群详情面板与群成员面板：
// 群名、成员与角色、改群名、邀请好友、退出群聊。移除成员、禁言、设管理员、转让群主由 M12 补充。
import { type ConversationMember, getConversation } from "@im-mall/api-client";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Avatar } from "../../src/components/Avatar";
import { ConfirmDialog } from "../../src/components/Dialogs";
import { GroupRenameDialog } from "../../src/components/GroupRenameDialog";
import { titleOf } from "../../src/conversation";
import { describeError } from "../../src/errors";
import { useAuthStore } from "../../src/stores/auth";
import { useConversationsStore } from "../../src/stores/conversations";
import { colors } from "../../src/theme";

const ROLE_LABELS = { owner: "群主", admin: "管理员", member: "" } as const;

function MemberRow({ member, mine }: { member: ConversationMember; mine: boolean }) {
  return (
    <View style={styles.member}>
      <Avatar name={member.displayName} url={member.avatarUrl} size={40} />
      <View style={styles.names}>
        <Text style={styles.memberName} numberOfLines={1}>
          {member.displayName}
          {mine ? "（我）" : ""}
          {member.isBot ? " 机器人" : ""}
        </Text>
        <Text style={styles.username}>@{member.username}</Text>
      </View>
      {member.role !== "member" && <Text style={styles.tag}>{ROLE_LABELS[member.role]}</Text>}
      {member.muted && <Text style={[styles.tag, styles.tagMuted]}>已禁言</Text>}
    </View>
  );
}

export default function GroupInfoScreen() {
  const router = useRouter();
  const { conversationId: id } = useLocalSearchParams<{ conversationId: string }>();
  const myId = useAuthStore(state => state.user?.id ?? "");
  const conversation = useConversationsStore(state => state.conversations.find(item => item.id === id));
  const kicked = useConversationsStore(state => state.kickedIds.includes(id));
  const freshDetail = useConversationsStore(state => state.freshDetail);
  const [members, setMembers] = useState<ConversationMember[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [confirmingLeave, setConfirmingLeave] = useState(false);
  const [leaving, setLeaving] = useState(false);
  /** 退出群聊的结果提示。 */
  const [notice, setNotice] = useState("");

  // 被移出后服务端返回 404，不再请求。
  const load = useCallback(() => {
    setLoadError("");
    getConversation(id)
      .then(detail => setMembers(detail.members))
      .catch(error => setLoadError(describeError(error)));
  }, [id]);
  // 和聊天页一样，成员数或自己的角色变化时重新加载（断线期间错过的事件靠这个补上）；重新被邀请回群后也会重新加载。
  const membersKey = `${conversation?.memberCount}-${conversation?.myRole}`;
  useEffect(() => {
    if (!kicked) load();
  }, [kicked, load, membersKey]);

  // 群名、成员、角色、禁言有变化后 store 重新拉取了详情（实时事件、改名、邀请）：直接替换成员列表。
  useEffect(() => {
    if (freshDetail?.id === id) setMembers(freshDetail.members);
  }, [freshDetail, id]);

  // 与 Web 端一样：群主、管理员能改群名。
  const canRename = !kicked && (conversation?.myRole === "owner" || conversation?.myRole === "admin");

  function askLeave() {
    setNotice("");
    if (conversation?.myRole === "owner") {
      setNotice("群主不能直接退出，请先在成员列表中转让群主");
      return;
    }
    setConfirmingLeave(true);
  }

  async function leave() {
    setConfirmingLeave(false);
    setLeaving(true);
    try {
      await useConversationsStore.getState().leaveGroup(id);
      // 退出后群聊已不在会话列表中：回到标签页，不留下指向这个群的聊天页。
      router.dismissTo("/(tabs)");
    } catch (error) {
      setNotice(describeError(error));
      setLeaving(false);
    }
  }

  function memberList() {
    if (kicked) return <Text style={styles.muted}>你已被移出该群聊，看不到群成员和之后的消息。</Text>;
    if (members) return members.map(member => <MemberRow key={member.id} member={member} mine={member.id === myId} />);
    if (loadError)
      return (
        <View style={styles.center}>
          <Text style={styles.error}>{loadError}</Text>
          <Pressable onPress={load} accessibilityRole="button" accessibilityLabel="重新加载">
            <Text style={styles.link}>重新加载</Text>
          </Pressable>
        </View>
      );
    return (
      <View style={styles.center}>
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }

  return (
    <SafeAreaView style={styles.page}>
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} hitSlop={12} accessibilityRole="button" accessibilityLabel="返回">
          <Text style={styles.back}>‹</Text>
        </Pressable>
        <Text style={styles.title}>群资料</Text>
      </View>
      {!conversation ? (
        <Text style={styles.notice}>会话不存在，或你已不在这个会话中</Text>
      ) : (
        <ScrollView>
          <View style={styles.nameRow}>
            <Avatar name={titleOf(conversation)} url={null} size={56} />
            <View style={styles.names}>
              <Text style={styles.groupName} numberOfLines={2}>
                {titleOf(conversation)}
              </Text>
              <Text style={styles.muted}>{conversation.memberCount} 名成员</Text>
            </View>
            {canRename && (
              <Pressable onPress={() => setRenaming(true)} accessibilityRole="button" accessibilityLabel="修改群名">
                <Text style={styles.link}>修改群名</Text>
              </Pressable>
            )}
          </View>
          <View style={styles.sectionHead}>
            <Text style={styles.section}>群聊成员</Text>
            {!kicked && (
              <Pressable onPress={() => router.push(`/group-invite/${id}`)} accessibilityRole="button" accessibilityLabel="邀请好友入群">
                <Text style={styles.link}>＋ 邀请</Text>
              </Pressable>
            )}
          </View>
          {memberList()}
          {!kicked && (
            <Pressable style={styles.leave} onPress={askLeave} disabled={leaving} accessibilityRole="button" accessibilityLabel="退出群聊">
              <Text style={styles.leaveText}>{leaving ? "正在退出…" : "退出群聊"}</Text>
            </Pressable>
          )}
          {notice !== "" && (
            <Text style={styles.noticeText} accessibilityRole="alert">
              {notice}
            </Text>
          )}
        </ScrollView>
      )}
      {renaming && conversation && <GroupRenameDialog conversationId={id} title={conversation.title ?? ""} onClose={() => setRenaming(false)} />}
      {confirmingLeave && <ConfirmDialog message="退出后将不再收到这个群的消息，确定退出？" confirmLabel="退出" onConfirm={() => void leave()} onCancel={() => setConfirmingLeave(false)} />}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  header: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.border },
  back: { fontSize: 32, lineHeight: 32, color: colors.primary },
  title: { flex: 1, fontSize: 17, fontWeight: "600", color: colors.text },
  notice: { padding: 24, textAlign: "center", fontSize: 14, color: colors.muted },
  nameRow: { flexDirection: "row", alignItems: "center", gap: 12, padding: 16 },
  names: { flex: 1 },
  groupName: { fontSize: 17, fontWeight: "600", color: colors.text },
  muted: { fontSize: 13, color: colors.muted, paddingHorizontal: 16 },
  sectionHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16, paddingVertical: 8 },
  section: { fontSize: 15, fontWeight: "600", color: colors.text },
  link: { fontSize: 14, color: colors.primary },
  center: { alignItems: "center", gap: 8, padding: 24 },
  error: { fontSize: 13, color: colors.danger },
  member: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 8 },
  memberName: { fontSize: 15, color: colors.text },
  username: { fontSize: 12, color: colors.muted },
  tag: { borderRadius: 4, backgroundColor: colors.primaryLight, paddingHorizontal: 6, paddingVertical: 2, fontSize: 12, color: colors.primaryDark },
  tagMuted: { backgroundColor: colors.bubbleOther, color: colors.muted },
  leave: { alignItems: "center", marginTop: 16, paddingVertical: 14, borderTopWidth: 1, borderTopColor: colors.border },
  leaveText: { fontSize: 15, color: colors.danger },
  noticeText: { textAlign: "center", padding: 12, fontSize: 13, color: colors.danger },
});
