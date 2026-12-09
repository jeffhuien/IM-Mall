// 临时首页：列出演示账号，证明 api-client 在 React Native 中可用。M02 做登录页时删除。
import { type DemoAccounts, listDemoAccounts } from "@im-mall/api-client";
import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Button, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

export default function HomeScreen() {
  const [accounts, setAccounts] = useState<DemoAccounts | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setAccounts(await listDemoAccounts());
    } catch (e) {
      // ApiError、NetworkError 的 message 都是可以直接展示的提示。
      setError(e instanceof Error ? e.message : "无法连接服务器，请稍后重试");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <SafeAreaView style={styles.page}>
      <Text style={styles.title}>IM Mall</Text>
      <Text style={styles.subtitle}>演示账号</Text>
      {loading ? (
        <ActivityIndicator size="large" />
      ) : error ? (
        <View style={styles.center}>
          <Text style={styles.error}>{error}</Text>
          <Button title="重试" onPress={() => void load()} />
        </View>
      ) : !accounts?.rows.length ? (
        <Text style={styles.empty}>没有演示账号</Text>
      ) : (
        <ScrollView>
          {accounts.rows.map(row => (
            <Text key={row.username} style={styles.row}>
              {row.username}（{row.displayName}）
            </Text>
          ))}
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, padding: 24, backgroundColor: "#fff" },
  title: { fontSize: 24, fontWeight: "700" },
  subtitle: { marginVertical: 12, color: "#666" },
  center: { alignItems: "center", gap: 12 },
  error: { color: "#d33" },
  empty: { color: "#666" },
  row: { paddingVertical: 8, fontSize: 16 },
});
