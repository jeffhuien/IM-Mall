import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { colors } from "../src/theme";

/** 启动画面：恢复登录期间显示（见 _layout.tsx）。 */
export default function SplashScreen() {
  return (
    <View style={styles.page}>
      <Text style={styles.title}>IM Mall</Text>
      <ActivityIndicator size="large" color={colors.primary} />
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, alignItems: "center", justifyContent: "center", gap: 16, backgroundColor: colors.background },
  title: { fontSize: 28, fontWeight: "700", color: colors.primaryDark },
});
