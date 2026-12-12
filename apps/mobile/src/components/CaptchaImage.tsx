import { ActivityIndicator, Image, Pressable, Text } from "react-native";
import { colors } from "../tokens";
import type { useCaptcha } from "../useCaptcha";

/** 图形验证码图片（登录、注册共用）：宽 112、高 48，点一下换一张；加载中和失败也在这里显示。 */
export function CaptchaImage({ captcha, onRefresh }: { captcha: ReturnType<typeof useCaptcha>; onRefresh: () => void }) {
  return (
    <Pressable
      className="h-12 w-28 flex-none items-center justify-center overflow-hidden rounded-control border border-field bg-fillSoft"
      onPress={onRefresh}
      accessibilityRole="button"
      accessibilityLabel={captcha.state === "failed" ? "图形验证码加载失败，点击重试" : "看不清，换一张"}
    >
      {captcha.state === "ready" && captcha.captcha ? (
        <Image source={{ uri: captcha.captcha.image }} className="h-full w-full" resizeMode="cover" />
      ) : captcha.state === "loading" ? (
        <ActivityIndicator color={colors.primary600} />
      ) : (
        <Text className="p-1 text-center text-meta text-subtle">{captcha.failure || "加载失败"}，点击重试</Text>
      )}
    </Pressable>
  );
}
