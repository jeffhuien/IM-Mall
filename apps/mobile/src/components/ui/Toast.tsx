import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { motion } from "../../tokens";

/** 轻提示的状态：show(文字) 显示 1.8 秒后自动消失；把 text 交给 <Toast /> 渲染。 */
export function useToast() {
  const [text, setText] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const show = useCallback((message: string) => {
    clearTimeout(timer.current);
    setText(message);
    timer.current = setTimeout(() => setText(""), motion.toast);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);
  return { text, show };
}

/** 轻提示：放在页面最外层，居中偏上显示，不挡点击。 */
export function Toast({ text }: { text: string }) {
  if (!text) return null;
  return (
    <View className="absolute inset-x-0 top-[42%] items-center px-10" pointerEvents="none" accessibilityRole="alert">
      <View className="rounded-md bg-toastBg px-4 py-2.5">
        <Text className="text-center text-secondary text-white">{text}</Text>
      </View>
    </View>
  );
}
