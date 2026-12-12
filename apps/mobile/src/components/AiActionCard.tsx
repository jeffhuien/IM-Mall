// AI 助手的确认卡片，对应 apps/web/src/components/AiActionCard.vue（docs/design/P3-07 第 9 节）：写入操作在确认之前不会执行。
// 内容由服务端生成（items），这里只负责显示；倒计时到了按已过期显示，不需要服务端推送。
import type { Message } from "@im-mall/api-client";
import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { AI_ACTION_STATUS_TEXT, AI_ACTION_TITLES, effectiveActionStatus, formatRemaining } from "../ai";
import { describeError } from "../errors";
import { useMessagesStore } from "../stores/messages";
import { Button } from "./ui/Button";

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

  const statusClass = status === "succeeded" ? "text-success" : status === "failed" ? "text-danger" : status === "pending" ? "text-warning" : "text-subtle";
  return (
    <View className="w-[268px] max-w-full gap-2 rounded-card border border-line bg-surface p-3.5" testID="ai-action-card">
      <View className="flex-row items-center justify-between gap-2">
        <Text className="flex-1 text-control font-semibold text-ink">请确认：{AI_ACTION_TITLES[action.tool]}</Text>
        <Text className={`text-meta ${statusClass}`} testID="ai-action-status">
          {AI_ACTION_STATUS_TEXT[status]}
          {pending ? ` · ${formatRemaining(action.expiresAt, now)}` : ""}
        </Text>
      </View>
      <View className="gap-1">
        {action.items.map(item => (
          <View key={item.label} className="flex-row gap-2">
            <Text className="text-secondary text-subtle">{item.label}</Text>
            <Text className="min-w-0 flex-1 text-secondary text-ink">{item.value}</Text>
          </View>
        ))}
      </View>
      {action.resultText && !pending ? <Text className={`text-caption ${status === "failed" ? "text-danger" : "text-muted"}`}>{action.resultText}</Text> : null}
      {error ? (
        <Text className="text-caption text-danger" accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
      {pending ? (
        <View className="mt-1 flex-row gap-2">
          <Button
            compact
            className="flex-1"
            variant="secondary"
            label={busy === "cancel" ? "取消中…" : "取消"}
            disabled={busy !== null}
            onPress={() => void decide("cancel")}
            accessibilityLabel="取消操作"
          />
          <Button compact className="flex-1" label={busy === "confirm" ? "确认中…" : "确认"} disabled={busy !== null} onPress={() => void decide("confirm")} accessibilityLabel="确认操作" />
        </View>
      ) : status === "succeeded" && action.resultConversationId ? (
        <Pressable
          className="mt-1 h-10 items-center justify-center rounded-control bg-primary50 active:bg-primary100"
          onPress={() => router.push(`/chat/${action.resultConversationId}`)}
          accessibilityRole="button"
          accessibilityLabel="打开群聊"
        >
          <Text className="text-control font-semibold text-primary700">打开群聊</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
