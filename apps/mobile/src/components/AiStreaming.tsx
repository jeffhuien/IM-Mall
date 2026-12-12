// AI 助手正在生成的回复（不落库，正式消息到达后由 ai store 移除；docs/design/P3-06 第 6 节），对应 Web 端聊天页的 ai-streaming 气泡。
import { StyleSheet, Text, View } from "react-native";
import type { AiStreaming } from "../stores/ai";
import { colors } from "../theme";
import { Avatar } from "./ui/Avatar";

/** 群聊里和别人的消息一样显示头像与名字；私聊只显示气泡。 */
export function AiStreamingBubble({ streaming, group }: { streaming: AiStreaming; group: boolean }) {
  return (
    <View style={styles.line} accessibilityRole="progressbar" accessibilityLabel="AI 助手正在回复" testID="ai-streaming">
      {group && <Avatar name="AI 助手" url={null} size={36} />}
      <View style={styles.column}>
        {group && <Text style={styles.sender}>AI 助手 机器人</Text>}
        {/* 智能体执行工具的进度（docs/design/P3-07 第 7 节） */}
        {streaming.progress.map((line, index) => (
          <Text key={index} style={styles.progress} testID="ai-progress">
            {line}
          </Text>
        ))}
        <View style={styles.bubble}>
          <Text style={streaming.text ? styles.text : styles.waiting}>{streaming.text || "AI 助手正在回复…"}</Text>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  line: { flexDirection: "row", alignItems: "flex-start", gap: 8, marginVertical: 6, paddingHorizontal: 12 },
  column: { maxWidth: "75%", alignItems: "flex-start", gap: 2 },
  sender: { fontSize: 12, color: colors.muted },
  progress: { fontSize: 12, color: colors.muted },
  bubble: { borderRadius: 14, backgroundColor: colors.bubbleOther, paddingHorizontal: 12, paddingVertical: 8 },
  text: { fontSize: 15, lineHeight: 21, color: colors.text },
  waiting: { fontSize: 15, lineHeight: 21, color: colors.muted },
});
