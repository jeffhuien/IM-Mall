// AI 助手正在生成的回复（不落库，正式消息到达后由 ai store 移除；docs/design/P3-06 第 6 节），对应 Web 端聊天页的 ai-streaming 气泡。
import { Text, View } from "react-native";
import type { AiStreaming } from "../stores/ai";
import { Avatar } from "./ui/Avatar";

/** 群聊里和别人的消息一样显示头像与名字；私聊只显示气泡。 */
export function AiStreamingBubble({ streaming, group }: { streaming: AiStreaming; group: boolean }) {
  return (
    <View className="mt-3 flex-row items-end gap-2 px-3" accessibilityRole="progressbar" accessibilityLabel="AI 助手正在回复" testID="ai-streaming">
      {group && <Avatar name="AI 助手" url={null} size={36} bot />}
      <View className="max-w-[78%] items-start">
        {group && <Text className="mb-1 ml-1 text-meta text-subtle">AI 助手 机器人</Text>}
        {/* 智能体执行工具的进度（docs/design/P3-07 第 7 节） */}
        {streaming.progress.map((line, index) => (
          <Text key={index} className="mb-0.5 ml-1 text-meta text-subtle" testID="ai-progress">
            {line}
          </Text>
        ))}
        <View className="rounded-bubble rounded-bl-bubbleTail bg-surface px-3.5 py-2.5 shadow-sm">
          <Text className={`text-body ${streaming.text ? "text-ink" : "text-subtle"}`}>{streaming.text || "AI 助手正在回复…"}</Text>
        </View>
      </View>
    </View>
  );
}
