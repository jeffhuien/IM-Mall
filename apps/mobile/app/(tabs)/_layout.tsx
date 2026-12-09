import { Tabs } from "expo-router";
import { Text } from "react-native";
import { colors } from "../../src/theme";

// 底部 4 个标签：消息、联系人、收藏、我的（PRD 3.5）。图标用 emoji，不引入图标库。
function tabIcon(icon: string) {
  return function TabIcon() {
    return <Text style={{ fontSize: 20 }}>{icon}</Text>;
  };
}

export default function TabsLayout() {
  return (
    <Tabs screenOptions={{ headerShown: false, tabBarActiveTintColor: colors.primary }}>
      <Tabs.Screen name="index" options={{ title: "消息", tabBarIcon: tabIcon("💬") }} />
      <Tabs.Screen name="contacts" options={{ title: "联系人", tabBarIcon: tabIcon("👥") }} />
      <Tabs.Screen name="favorites" options={{ title: "收藏", tabBarIcon: tabIcon("⭐") }} />
      <Tabs.Screen name="me" options={{ title: "我的", tabBarIcon: tabIcon("🙂") }} />
    </Tabs>
  );
}
