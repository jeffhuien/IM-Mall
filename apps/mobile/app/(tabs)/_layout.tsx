import { Tabs } from "expo-router";
import { useEffect } from "react";
import { AppState, Text } from "react-native";
import { selectTotalUnread, useConversationsStore } from "../../src/stores/conversations";
import { useFriendsStore } from "../../src/stores/friends";
import { useNotificationsStore } from "../../src/stores/notifications";
import { useSocketStore } from "../../src/stores/socket";
import { colors } from "../../src/theme";

/** 标签角标：0 不显示，超过 99 显示 99+。 */
const badge = (count: number) => (count > 0 ? (count > 99 ? "99+" : count) : undefined);

// 底部 4 个标签：消息、联系人、收藏、我的（PRD 3.5）。图标用 emoji，不引入图标库。
function tabIcon(icon: string) {
  return function TabIcon() {
    return <Text style={{ fontSize: 20 }}>{icon}</Text>;
  };
}

export default function TabsLayout() {
  const totalUnread = useConversationsStore(selectTotalUnread);
  const pendingFriends = useFriendsStore(state => state.pendingReceived);
  const unreadNotifications = useNotificationsStore(state => (state.enabled ? state.unreadCount : 0));

  // 只有登录后才会进入标签页（见 app/_layout.tsx）：进入时连接实时连接，切到后台断开、回到前台重连。
  // 退出登录时由 platform 的统一入口断开。
  useEffect(() => {
    const { connect, appStateChanged } = useSocketStore.getState();
    connect();
    const subscription = AppState.addEventListener("change", appStateChanged);
    return () => subscription.remove();
  }, []);

  return (
    <Tabs screenOptions={{ headerShown: false, tabBarActiveTintColor: colors.primary }}>
      <Tabs.Screen name="index" options={{ title: "消息", tabBarIcon: tabIcon("💬"), tabBarBadge: badge(totalUnread) }} />
      <Tabs.Screen name="contacts" options={{ title: "联系人", tabBarIcon: tabIcon("👥"), tabBarBadge: badge(pendingFriends) }} />
      <Tabs.Screen name="favorites" options={{ title: "收藏", tabBarIcon: tabIcon("⭐") }} />
      <Tabs.Screen name="me" options={{ title: "我的", tabBarIcon: tabIcon("🙂"), tabBarBadge: badge(unreadNotifications) }} />
    </Tabs>
  );
}
