// 群资料页（从群聊的聊天页顶部进入），对应 apps/web/src/pages/index.vue 的群详情面板与群成员面板：
// 群名、成员与角色、改群名、邀请好友、退出群聊；群主、管理员点按或长按成员可以移出、禁言、设管理员、转让群主。
import { type ConversationMember, getConversation } from "@im-mall/api-client";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { GroupRenameDialog } from "../../src/components/GroupRenameDialog";
import { ActionSheet } from "../../src/components/ui/ActionSheet";
import { Avatar } from "../../src/components/ui/Avatar";
import { Button } from "../../src/components/ui/Button";
import { ConfirmDialog } from "../../src/components/ui/ConfirmDialog";
import { Icon } from "../../src/components/ui/Icon";
import { PushHeader } from "../../src/components/ui/PushHeader";
import { Toast, useToast } from "../../src/components/ui/Toast";
import { titleOf } from "../../src/conversation";
import { describeError } from "../../src/errors";
import { MEMBER_ACTIONS, type MemberAction, memberActions } from "../../src/group";
import { useAuthStore } from "../../src/stores/auth";
import { useConversationsStore } from "../../src/stores/conversations";
import { colors } from "../../src/tokens";

const ROLE_LABELS = {
  owner: "群主",
  admin: "管理员",
  member: "普通成员",
} as const;

/** 成员格子：头像、群主/管理员标签、禁言标记、名字。onManage 有值时这个成员可以管理：点按或长按打开操作菜单。 */
function MemberCell({ member, mine, onManage }: { member: ConversationMember; mine: boolean; onManage?: () => void }) {
  const content = (
    <>
      <View>
        <Avatar name={member.displayName} url={member.avatarUrl} size={48} bot={member.isBot} />
        {member.role !== "member" && (
          <View className={`absolute -bottom-0.5 self-center rounded px-1 ${member.role === "owner" ? "bg-warningBg" : "bg-primary100"}`}>
            <Text className={`text-badge ${member.role === "owner" ? "text-warning" : "text-primary700"}`}>{ROLE_LABELS[member.role]}</Text>
          </View>
        )}
        {member.muted && (
          <View className="absolute -right-0.5 -top-0.5 h-5 w-5 items-center justify-center rounded-full bg-subtle" accessibilityLabel="已禁言">
            <Icon name="volumeOff" size={12} color={colors.surface} strokeWidth={2.4} />
          </View>
        )}
      </View>
      <Text className="w-full px-0.5 text-center text-meta text-muted" numberOfLines={1}>
        {mine ? "我" : member.displayName}
      </Text>
    </>
  );
  if (!onManage) return <View className="w-1/5 items-center gap-1 py-1">{content}</View>;
  return (
    <Pressable
      className="w-1/5 items-center gap-1 rounded-md py-1 active:bg-fillSoft"
      onPress={onManage}
      onLongPress={onManage}
      accessibilityRole="button"
      accessibilityLabel={`管理 ${member.displayName}`}
    >
      {content}
    </Pressable>
  );
}

export default function GroupInfoScreen() {
  const router = useRouter();
  const { conversationId: id } = useLocalSearchParams<{
    conversationId: string;
  }>();
  const myId = useAuthStore(state => state.user?.id ?? "");
  const conversation = useConversationsStore(state => state.conversations.find(item => item.id === id));
  const kicked = useConversationsStore(state => state.kickedIds.includes(id));
  const freshDetail = useConversationsStore(state => state.freshDetail);
  const [members, setMembers] = useState<ConversationMember[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [confirmingLeave, setConfirmingLeave] = useState(false);
  const [leaving, setLeaving] = useState(false);
  /** 操作菜单打开着的成员。 */
  const [menuId, setMenuId] = useState<string | null>(null);
  /** 等待二次确认的成员操作。 */
  const [confirming, setConfirming] = useState<{
    member: ConversationMember;
    action: MemberAction;
  } | null>(null);
  /** 成员操作、退出群聊的结果提示。 */
  const toast = useToast();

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

  // 菜单内容按最新的成员和我的角色计算：打开期间角色变了，菜单随之更新或关闭。
  const myRole = kicked ? null : (conversation?.myRole ?? null);
  const menuMember = members?.find(member => member.id === menuId);
  const menuActions = menuMember ? memberActions(menuMember, myId, myRole) : [];

  async function runMemberAction(member: ConversationMember, action: MemberAction) {
    setConfirming(null);
    const { label, body } = MEMBER_ACTIONS[action];
    try {
      const store = useConversationsStore.getState();
      if (body) await store.updateMember(id, member.id, body);
      else await store.removeMember(id, member.id);
      toast.show(`${label}成功`);
    } catch (error) {
      toast.show(describeError(error));
    }
  }

  function chooseMemberAction(member: ConversationMember, action: MemberAction) {
    setMenuId(null);
    if (MEMBER_ACTIONS[action].confirm) setConfirming({ member, action });
    else void runMemberAction(member, action);
  }

  // 与 Web 端一样：群主、管理员能改群名。
  const canRename = myRole === "owner" || myRole === "admin";

  function askLeave() {
    if (conversation?.myRole === "owner") {
      toast.show("群主不能直接退出，请先在成员列表中转让群主");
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
      toast.show(describeError(error));
      setLeaving(false);
    }
  }

  function memberGrid() {
    if (kicked) return <Text className="px-4 py-6 text-secondary text-subtle">你已被移出该群聊，看不到群成员和之后的消息。</Text>;
    if (members)
      return (
        <View className="flex-row flex-wrap gap-y-2 px-2">
          {members.map(member => (
            <MemberCell key={member.id} member={member} mine={member.id === myId} onManage={memberActions(member, myId, myRole).length ? () => setMenuId(member.id) : undefined} />
          ))}
          <Pressable className="w-1/5 items-center gap-1 py-1" onPress={() => router.push(`/group-invite/${id}`)} accessibilityRole="button" accessibilityLabel="邀请好友入群">
            <View className="h-12 w-12 items-center justify-center rounded-full border-[1.5px] border-dashed border-field">
              <Icon name="plus" size={20} color={colors.subtle} strokeWidth={2} />
            </View>
            <Text className="text-meta text-muted">邀请</Text>
          </Pressable>
        </View>
      );
    if (loadError)
      return (
        <View className="items-center gap-2 px-6 py-8">
          <Text className="text-center text-secondary text-danger">{loadError}</Text>
          <Button label="重新加载" className="mt-2 px-8" onPress={load} />
        </View>
      );
    return (
      <View className="items-center py-8">
        <ActivityIndicator color={colors.primary600} />
      </View>
    );
  }

  return (
    <SafeAreaView className="flex-1 bg-canvas">
      <PushHeader title="群聊资料" />
      {!conversation ? (
        <Text className="px-6 py-8 text-center text-secondary text-subtle">会话不存在，或你已不在这个会话中</Text>
      ) : (
        <ScrollView contentContainerClassName="pb-6">
          <View className="flex-row items-center gap-3.5 bg-surface px-4 pb-5 pt-3">
            <Avatar name={titleOf(conversation)} url={null} size={64} group />
            <View className="min-w-0 flex-1">
              <View className="flex-row items-center gap-1">
                <Text className="min-w-0 flex-shrink text-[20px] font-semibold leading-7 text-ink" numberOfLines={2}>
                  {titleOf(conversation)}
                </Text>
                {canRename && (
                  <Pressable className="-my-2 h-11 w-11 items-center justify-center" onPress={() => setRenaming(true)} accessibilityRole="button" accessibilityLabel="修改群名">
                    <Icon name="edit" size={18} color={colors.subtle} />
                  </Pressable>
                )}
              </View>
              <Text className="mt-0.5 text-caption text-subtle">{conversation.memberCount} 名成员</Text>
            </View>
          </View>

          <View className="mt-2.5 bg-surface pb-3">
            <Text className="px-4 py-3.5 text-body text-ink" accessibilityRole="header">
              群成员
            </Text>
            {memberGrid()}
          </View>

          {!kicked && (
            <>
              <View className="mt-2.5 bg-surface">
                <Pressable className="h-[52px] items-center justify-center active:bg-fill" onPress={askLeave} disabled={leaving} accessibilityRole="button" accessibilityLabel="退出群聊">
                  <Text className="text-body font-semibold text-danger">{leaving ? "正在退出…" : "退出群聊"}</Text>
                </Pressable>
              </View>
              {myRole && <Text className="px-4 pt-3 text-center text-meta text-placeholder">你在本群的身份：{ROLE_LABELS[myRole]}</Text>}
            </>
          )}
        </ScrollView>
      )}
      {menuMember && menuActions.length > 0 && (
        <ActionSheet
          title={`${menuMember.displayName} · ${ROLE_LABELS[menuMember.role]}${menuMember.muted ? " · 已禁言" : ""}`}
          items={menuActions.map(action => ({
            label: MEMBER_ACTIONS[action].label,
            danger: action === "remove",
            onPress: () => chooseMemberAction(menuMember, action),
          }))}
          onClose={() => setMenuId(null)}
        />
      )}
      {confirming && (
        <ConfirmDialog
          message={MEMBER_ACTIONS[confirming.action].confirm!(confirming.member.displayName)}
          confirmLabel={MEMBER_ACTIONS[confirming.action].label}
          onConfirm={() => void runMemberAction(confirming.member, confirming.action)}
          onCancel={() => setConfirming(null)}
        />
      )}
      {renaming && conversation && <GroupRenameDialog conversationId={id} title={conversation.title ?? ""} onClose={() => setRenaming(false)} />}
      {confirmingLeave && <ConfirmDialog message="退出后将不再收到这个群的消息，确定退出？" confirmLabel="退出" onConfirm={() => void leave()} onCancel={() => setConfirmingLeave(false)} />}
      <Toast text={toast.text} />
    </SafeAreaView>
  );
}
