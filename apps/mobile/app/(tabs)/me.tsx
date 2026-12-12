import { useRouter } from "expo-router";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Avatar } from "../../src/components/ui/Avatar";
import { Badge } from "../../src/components/ui/Badge";
import { ConfirmDialog } from "../../src/components/ui/ConfirmDialog";
import { Icon } from "../../src/components/ui/Icon";
import { useAuthStore } from "../../src/stores/auth";
import { useNotificationsStore } from "../../src/stores/notifications";
import { colors } from "../../src/tokens";

const ENTRY = "h-[52px] flex-row items-center gap-2 rounded-control border border-line px-4";

export default function MeTab() {
  const router = useRouter();
  const notificationsEnabled = useNotificationsStore(state => state.enabled);
  const unread = useNotificationsStore(state => state.unreadCount);
  const user = useAuthStore(state => state.user);
  const logout = useAuthStore(state => state.logout);
  const [confirming, setConfirming] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  // 成功后状态变为 anonymous，路由自动回到登录页。logout 不会抛错。
  function confirmLogout() {
    setConfirming(false);
    setLoggingOut(true);
    void logout();
  }

  if (!user) return null;

  return (
    <SafeAreaView className="flex-1 bg-surface">
      <View className="flex-1 gap-8 p-6">
        <View className="items-center gap-2 pt-8">
          <Avatar name={user.displayName} url={user.avatarUrl} size={72} />
          <Text className="text-brand text-ink">{user.displayName}</Text>
          <Text className="text-secondary text-subtle">@{user.username}</Text>
        </View>
        <View className="gap-3">
          <Pressable className={ENTRY} onPress={() => router.push("/profile")} accessibilityRole="button" accessibilityLabel="个人资料">
            <Text className="flex-1 text-body text-ink">个人资料</Text>
            <Icon name="chevron" size={16} color={colors.placeholder} />
          </Pressable>
          {notificationsEnabled && (
            <Pressable className={ENTRY} onPress={() => router.push("/notifications")} accessibilityRole="button" accessibilityLabel={unread > 0 ? `通知，${unread} 条未读` : "通知"}>
              <Text className="flex-1 text-body text-ink">通知</Text>
              <Badge count={unread} />
              <Icon name="chevron" size={16} color={colors.placeholder} />
            </Pressable>
          )}
          <Pressable className={ENTRY} onPress={() => router.push("/mall")} accessibilityRole="button" accessibilityLabel="商城">
            <Text className="flex-1 text-body text-ink">商城</Text>
            <Icon name="chevron" size={16} color={colors.placeholder} />
          </Pressable>
        </View>
        <Pressable
          className="h-12 items-center justify-center rounded-control border border-danger disabled:opacity-60"
          onPress={() => setConfirming(true)}
          disabled={loggingOut}
          accessibilityRole="button"
        >
          <Text className="text-body font-semibold text-danger">{loggingOut ? "正在退出…" : "退出登录"}</Text>
        </Pressable>
        {confirming && <ConfirmDialog message="确定要退出登录吗？" confirmLabel="退出" onConfirm={confirmLogout} onCancel={() => setConfirming(false)} />}
      </View>
    </SafeAreaView>
  );
}
