// “我的”标签。原型：ui-design/mobile/me.html。
import Constants from "expo-constants";
import { useRouter } from "expo-router";
import { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Avatar } from "../../src/components/ui/Avatar";
import { Badge } from "../../src/components/ui/Badge";
import { BottomSheet } from "../../src/components/ui/BottomSheet";
import { Button } from "../../src/components/ui/Button";
import { ConfirmDialog } from "../../src/components/ui/ConfirmDialog";
import { Icon, type IconName } from "../../src/components/ui/Icon";
import { useAuthStore } from "../../src/stores/auth";
import { useNotificationsStore } from "../../src/stores/notifications";
import { useSocketStore } from "../../src/stores/socket";
import { colors } from "../../src/tokens";

/** 带彩色图标的一行；右边可以放角标。 */
function Row({
  icon,
  iconClass,
  label,
  accessibilityLabel,
  badge = 0,
  onPress,
}: {
  icon: IconName;
  iconClass: string;
  label: string;
  accessibilityLabel?: string;
  badge?: number;
  onPress: () => void;
}) {
  return (
    <Pressable className="min-h-[54px] flex-row items-center gap-3 px-4 active:bg-fill" onPress={onPress} accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label}>
      <View className={`h-[30px] w-[30px] items-center justify-center rounded-[9px] ${iconClass}`}>
        <Icon name={icon} size={18} color={colors.surface} strokeWidth={2} />
      </View>
      <Text className="flex-1 text-body text-ink">{label}</Text>
      <Badge count={badge} />
      <Icon name="chevron" color={colors.placeholder} />
    </Pressable>
  );
}

/** 同一块里两行之间的分隔线，左边与文字对齐。 */
const Divider = () => <View className="ml-14 h-px bg-divider" />;

export default function MeTab() {
  const router = useRouter();
  const notificationsEnabled = useNotificationsStore(state => state.enabled);
  const unread = useNotificationsStore(state => state.unreadCount);
  const online = useSocketStore(state => state.status === "connected");
  const user = useAuthStore(state => state.user);
  const logout = useAuthStore(state => state.logout);
  const [confirming, setConfirming] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [about, setAbout] = useState(false);
  const version = Constants.expoConfig?.version;

  // 成功后状态变为 anonymous，路由自动回到登录页。logout 不会抛错。
  function confirmLogout() {
    setConfirming(false);
    setLoggingOut(true);
    void logout();
  }

  if (!user) return null;

  return (
    <SafeAreaView className="flex-1 bg-canvas">
      <ScrollView contentContainerClassName="pb-6">
        <Pressable
          className="flex-row items-center gap-4 bg-surface px-5 pb-6 pt-6 active:bg-fillSoft"
          onPress={() => router.push("/profile")}
          accessibilityRole="button"
          accessibilityLabel="个人资料"
        >
          <View>
            <Avatar name={user.displayName} url={user.avatarUrl} size={64} />
            <View className={`absolute bottom-0.5 right-0.5 h-4 w-4 rounded-full border-[3px] border-surface ${online ? "bg-online" : "bg-placeholder"}`} />
          </View>
          <View className="min-w-0 flex-1">
            <Text className="text-[22px] font-semibold text-ink" numberOfLines={1}>
              {user.displayName}
            </Text>
            <Text className="mt-0.5 text-secondary text-subtle">用户名：{user.username}</Text>
          </View>
          <Icon name="chevron" color={colors.placeholder} />
        </Pressable>

        <View className="mt-2.5 bg-surface">
          {notificationsEnabled && (
            <>
              <Row
                icon="bell"
                iconClass="bg-primary600"
                label="通知"
                accessibilityLabel={unread > 0 ? `通知，${unread} 条未读` : "通知"}
                badge={unread}
                onPress={() => router.push("/notifications")}
              />
              <Divider />
            </>
          )}
          <Row icon="bag" iconClass="bg-mall" label="商城" onPress={() => router.push("/mall")} />
          <Divider />
          <Row icon="star" iconClass="bg-entryAmber" label="收藏" onPress={() => router.navigate("/favorites")} />
        </View>

        <View className="mt-2.5 bg-surface">
          <Row icon="sparkle" iconClass="bg-subtle" label="关于 IM Mall" onPress={() => setAbout(true)} />
        </View>

        <Pressable
          className="mt-2.5 min-h-[54px] items-center justify-center bg-surface active:bg-fill disabled:opacity-60"
          onPress={() => setConfirming(true)}
          disabled={loggingOut}
          accessibilityRole="button"
          accessibilityLabel="退出登录"
        >
          <Text className="text-body font-semibold text-danger">{loggingOut ? "正在退出…" : "退出登录"}</Text>
        </Pressable>
      </ScrollView>

      {confirming && <ConfirmDialog message="确定要退出登录吗？" confirmLabel="退出" onConfirm={confirmLogout} onCancel={() => setConfirming(false)} />}
      {about && (
        <BottomSheet onClose={() => setAbout(false)}>
          <View className="items-center px-2 pt-6">
            <View className="h-14 w-14 items-center justify-center rounded-card bg-primary600">
              <Icon name="chat" size={28} color={colors.surface} strokeWidth={2} />
            </View>
            <Text className="mt-3 text-brand text-ink" accessibilityRole="header">
              IM Mall
            </Text>
            {version ? <Text className="mt-1 text-caption text-subtle">{`版本 ${version}`}</Text> : null}
            <Text className="mt-4 self-start text-secondary text-muted">学习型演示项目：聊天、好友与群聊、AI 助手、收藏和商城。演示数据对所有访客可见，请勿填写真实敏感信息。</Text>
            <Button className="mt-5 self-stretch" variant="secondary" label="关闭" onPress={() => setAbout(false)} />
          </View>
        </BottomSheet>
      )}
    </SafeAreaView>
  );
}
