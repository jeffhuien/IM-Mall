import { Pressable, ScrollView, Text, View } from "react-native";

// 与原型 ui-design/mobile/chat.html 的 emojis 基本相同；表情只是普通字符，直接插进输入框。
// 🥹、🤝、⛰️ 在 Android 12 上显示成方框或黑三角，换成了 😊、👋、🌙。
const EMOJIS = [
  "😀",
  "😂",
  "😊",
  "😍",
  "😎",
  "🤔",
  "😴",
  "😭",
  "😅",
  "🙃",
  "😮",
  "🤗",
  "👍",
  "👏",
  "🙏",
  "💪",
  "🎉",
  "❤️",
  "🔥",
  "✅",
  "👌",
  "🙌",
  "👋",
  "👀",
  "☕",
  "🍜",
  "🍉",
  "🌙",
  "🚗",
  "☔",
  "🔋",
  "🎒",
];

/** 输入框下方的表情面板：每行 8 个，点一个插入一个。 */
export function EmojiPanel({ onPick }: { onPick: (emoji: string) => void }) {
  return (
    <ScrollView className="h-[236px] border-t border-divider bg-fillSoft" keyboardShouldPersistTaps="handled" accessibilityLabel="表情面板">
      <View className="flex-row flex-wrap px-3 py-3">
        {EMOJIS.map(emoji => (
          <Pressable
            key={emoji}
            className="h-11 w-[12.5%] items-center justify-center rounded-control active:bg-fill"
            onPress={() => onPick(emoji)}
            accessibilityRole="button"
            accessibilityLabel={`插入表情 ${emoji}`}
          >
            <Text className="text-[26px]">{emoji}</Text>
          </Pressable>
        ))}
      </View>
    </ScrollView>
  );
}
