import { ActivityIndicator, Pressable, Text } from "react-native";
import { colors } from "../../tokens";

const STYLES = {
  primary: { box: "bg-primary600 active:bg-primary700", text: "text-white" },
  secondary: { box: "border border-field bg-surface active:bg-fill", text: "text-text2" },
  /** 删除这类危险操作：浅红底红字。 */
  danger: { box: "border border-dangerBorder bg-dangerBg active:bg-dangerBorder", text: "text-dangerText" },
} as const;

type ButtonProps = {
  label: string;
  onPress: () => void;
  variant?: keyof typeof STYLES;
  /** 加载中：显示转圈，不能重复点击。文案由调用方改（如“登录中…”）。 */
  loading?: boolean;
  disabled?: boolean;
  /** 矮按钮（高 36，原型的顶栏按钮和卡片内按钮），用在顶栏和卡片里。 */
  compact?: boolean;
  /** 读屏读出的名字；不写时读 label。 */
  accessibilityLabel?: string;
  /** 只用于布局（宽度、边距），颜色和形状不要在这里改。 */
  className?: string;
};

/** 大按钮：高 48（compact 为 36），圆角 10。 */
export function Button({ label, onPress, variant = "primary", loading = false, disabled = false, compact = false, accessibilityLabel, className = "" }: ButtonProps) {
  const style = STYLES[variant];
  return (
    <Pressable
      className={`${compact ? "h-9" : "h-12"} flex-row items-center justify-center gap-2 rounded-control px-4 disabled:opacity-50 ${style.box} ${className}`}
      onPress={onPress}
      disabled={disabled || loading}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: disabled || loading, busy: loading }}
    >
      {loading && <ActivityIndicator size="small" color={variant === "primary" ? colors.surface : colors.primary600} />}
      <Text className={`text-control font-semibold ${style.text}`}>{label}</Text>
    </Pressable>
  );
}
