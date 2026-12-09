import { StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { colors } from "../theme";

/** 还没做的标签页的占位；对应的 issue 完成后换成真实页面。 */
export function ComingSoon({ title }: { title: string }) {
  return (
    <SafeAreaView style={styles.page}>
      <View style={styles.center}>
        <Text style={styles.title}>{title}</Text>
        <Text style={styles.text}>即将上线</Text>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 8 },
  title: { fontSize: 20, fontWeight: "700", color: colors.text },
  text: { fontSize: 14, color: colors.muted },
});
