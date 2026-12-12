import { Tabs } from "expo-router";
import { useEffect } from "react";
import { AppState } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Icon, type IconName } from "../../src/components/ui/Icon";
import { selectTotalUnread, useConversationsStore } from "../../src/stores/conversations";
import { useFriendsStore } from "../../src/stores/friends";
import { useNotificationsStore } from "../../src/stores/notifications";
import { useSocketStore } from "../../src/stores/socket";
import { colors, size } from "../../src/tokens";

/** 标签角标：0 不显示，超过 99 显示 99+。 */
const badge = (count: number) => (count > 0 ? (count > 99 ? "99+" : count) : undefined);

/** 读屏读出的标签名：有未读时带上数量。 */
const tabLabel = (name: string, count: number) => (count > 0 ? `${name}，${count} 条未读` : name);

// 底部 4 个标签：消息、联系人、收藏、我的（PRD 3.5）。当前的消息标签用实心图标。
function tabIcon(name: IconName) {
  return function TabIcon({ focused }: { focused: boolean }) {
    return <Icon name={name} size={size.tabIcon} color={focused ? colors.primary600 : colors.subtle} fill={focused && name === "chat"} />;
  };
}

export default function TabsLayout() {
  const insets = useSafeAreaInsets();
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
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.primary600,
        tabBarInactiveTintColor: colors.subtle,
        tabBarLabelStyle: { fontSize: 11, lineHeight: 14, fontWeight: "500" },
        // 每项至少 56 高，下面再加安全区。
        tabBarStyle: { height: size.tabItem + insets.bottom, backgroundColor: colors.surface, borderTopColor: colors.divider, borderTopWidth: 1 },
        tabBarBadgeStyle: {
          backgroundColor: colors.danger,
          color: colors.surface,
          fontSize: 10,
          fontWeight: "700",
          minWidth: 18,
          height: 18,
          lineHeight: 14,
          borderRadius: 9,
          borderWidth: 2,
          borderColor: colors.surface,
        },
      }}
    >
      <Tabs.Screen name="index" options={{ title: "消息", tabBarIcon: tabIcon("chat"), tabBarBadge: badge(totalUnread), tabBarAccessibilityLabel: tabLabel("消息", totalUnread) }} />
      <Tabs.Screen
        name="contacts"
        options={{
          title: "联系人",
          tabBarIcon: tabIcon("users"),
          tabBarBadge: badge(pendingFriends),
          tabBarAccessibilityLabel: pendingFriends > 0 ? `联系人，${pendingFriends} 个好友申请` : "联系人",
        }}
      />
      <Tabs.Screen name="favorites" options={{ title: "收藏", tabBarIcon: tabIcon("star"), tabBarAccessibilityLabel: "收藏" }} />
      <Tabs.Screen name="me" options={{ title: "我的", tabBarIcon: tabIcon("me"), tabBarBadge: badge(unreadNotifications), tabBarAccessibilityLabel: tabLabel("我的", unreadNotifications) }} />
    </Tabs>
  );
}
