import { useState } from "react";
import { Alert, Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Avatar } from "../../src/components/Avatar";
import { useAuthStore } from "../../src/stores/auth";
import { colors } from "../../src/theme";

export default function MeTab() {
  const user = useAuthStore(state => state.user);
  const logout = useAuthStore(state => state.logout);
  const [loggingOut, setLoggingOut] = useState(false);

  // 二次确认后退出；成功后状态变为 anonymous，路由自动回到登录页。logout 不会抛错。
  function confirmLogout() {
    Alert.alert("退出登录", "确定要退出登录吗？", [
      { text: "取消", style: "cancel" },
      {
        text: "退出登录",
        style: "destructive",
        onPress: () => {
          setLoggingOut(true);
          void logout();
        },
      },
    ]);
  }

  if (!user) return null;

  return (
    <SafeAreaView style={styles.page}>
      <View style={styles.profile}>
        <Avatar name={user.displayName} url={user.avatarUrl} size={72} />
        <Text style={styles.name}>{user.displayName}</Text>
        <Text style={styles.username}>@{user.username}</Text>
      </View>
      <Pressable style={[styles.logout, loggingOut && styles.disabled]} onPress={confirmLogout} disabled={loggingOut} accessibilityRole="button">
        <Text style={styles.logoutText}>{loggingOut ? "正在退出…" : "退出登录"}</Text>
      </Pressable>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, padding: 24, gap: 32, backgroundColor: colors.background },
  profile: { alignItems: "center", gap: 8, paddingTop: 32 },
  name: { fontSize: 22, fontWeight: "700", color: colors.text },
  username: { fontSize: 14, color: colors.muted },
  logout: { height: 48, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: colors.danger, borderRadius: 10 },
  disabled: { opacity: 0.6 },
  logoutText: { fontSize: 16, fontWeight: "600", color: colors.danger },
});
