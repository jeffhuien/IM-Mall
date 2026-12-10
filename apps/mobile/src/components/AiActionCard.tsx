// AI 助手的确认卡片，对应 apps/web/src/components/AiActionCard.vue（docs/design/P3-07 第 9 节）：写入操作在确认之前不会执行。
// 内容由服务端生成（items），这里只负责显示；倒计时到了按已过期显示，不需要服务端推送。
import type { Message } from "@im-mall/api-client";
import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { AI_ACTION_STATUS_TEXT, AI_ACTION_TITLES, effectiveActionStatus, formatRemaining } from "../ai";
import { describeError } from "../errors";
import { useMessagesStore } from "../stores/messages";
import { colors } from "../theme";

/** message.action 不为 null（调用方只对带 action 的 ai_action 消息使用）。 */
export function AiActionCard({ message }: { message: Message }) {
  const router = useRouter();
  const action = message.action!;
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState<"confirm" | "cancel" | null>(null);
  const [error, setError] = useState("");
  const status = effectiveActionStatus(action, now);
  const pending = status === "pending";

  // 待确认时每秒刷新倒计时；到期后显示为已过期，不再刷新。
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [pending]);

  async function decide(decision: "confirm" | "cancel") {
    if (busy) return;
    setBusy(decision);
    setError("");
    try {
      await useMessagesStore.getState().decideAction(message, decision);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(null);
    }
  }

  const statusColor = status === "succeeded" ? colors.success : status === "failed" ? colors.danger : status === "pending" ? "#d97706" : colors.muted;
  return (
    <View style={styles.card} testID="ai-action-card">
      <View style={styles.head}>
        <Text style={styles.title}>请确认：{AI_ACTION_TITLES[action.tool]}</Text>
        <Text style={[styles.status, { color: statusColor }]} testID="ai-action-status">
          {AI_ACTION_STATUS_TEXT[status]}
          {pending ? ` · ${formatRemaining(action.expiresAt, now)}` : ""}
        </Text>
      </View>
      {action.items.map(item => (
        <View key={item.label} style={styles.item}>
          <Text style={styles.label}>{item.label}</Text>
          <Text style={styles.value}>{item.value}</Text>
        </View>
      ))}
      {action.resultText && !pending ? <Text style={[styles.result, status === "failed" && styles.failed]}>{action.resultText}</Text> : null}
      {error ? (
        <Text style={styles.failed} accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
      {pending ? (
        <View style={styles.buttons}>
          <Pressable
            style={[styles.button, styles.cancel]}
            onPress={() => void decide("cancel")}
            disabled={busy !== null}
            accessibilityRole="button"
            accessibilityLabel="取消操作"
            accessibilityState={{ disabled: busy !== null }}
          >
            <Text style={styles.cancelText}>{busy === "cancel" ? "取消中…" : "取消"}</Text>
          </Pressable>
          <Pressable
            style={[styles.button, styles.confirm]}
            onPress={() => void decide("confirm")}
            disabled={busy !== null}
            accessibilityRole="button"
            accessibilityLabel="确认操作"
            accessibilityState={{ disabled: busy !== null }}
          >
            <Text style={styles.confirmText}>{busy === "confirm" ? "确认中…" : "确认"}</Text>
          </Pressable>
        </View>
      ) : status === "succeeded" && action.resultConversationId ? (
        <Pressable style={styles.open} onPress={() => router.push(`/chat/${action.resultConversationId}`)} accessibilityRole="button" accessibilityLabel="打开群聊">
          <Text style={styles.openText}>打开群聊</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { width: 280, maxWidth: "100%", gap: 6, borderRadius: 14, backgroundColor: colors.bubbleOther, padding: 12 },
  head: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", gap: 8 },
  title: { flex: 1, fontSize: 15, fontWeight: "600", color: colors.text },
  status: { fontSize: 12 },
  item: { flexDirection: "row", gap: 8 },
  label: { fontSize: 13, color: colors.muted },
  value: { flex: 1, fontSize: 13, color: colors.text },
  result: { fontSize: 13, color: colors.muted },
  failed: { fontSize: 13, color: colors.danger },
  buttons: { flexDirection: "row", justifyContent: "flex-end", gap: 8, marginTop: 4 },
  button: { borderRadius: 14, paddingHorizontal: 16, paddingVertical: 6 },
  cancel: { borderWidth: 1, borderColor: colors.border, backgroundColor: colors.background },
  cancelText: { fontSize: 14, color: colors.text },
  confirm: { backgroundColor: colors.primary },
  confirmText: { fontSize: 14, fontWeight: "600", color: "#ffffff" },
  open: { alignSelf: "flex-end", marginTop: 4 },
  openText: { fontSize: 14, color: colors.primary },
});
