import type { ComponentRef, ReactNode, Ref } from "react";
import { Text, TextInput, type TextInputProps, View } from "react-native";
import { colors } from "../../tokens";

type TextFieldProps = Omit<TextInputProps, "style" | "className" | "placeholderTextColor"> & {
  label: string;
  /** 错误文案：显示在输入框下（红色），并把边框变红。 */
  error?: string;
  /** 辅助说明：没有错误时显示在输入框下（灰色）。 */
  help?: string;
  /** 输入框右侧的内容（验证码图片、发送按钮），和输入框排成一行。 */
  right?: ReactNode;
  ref?: Ref<ComponentRef<typeof TextInput>>;
};

/** 带标签的输入框：标签在上，高 48，聚焦时边框变主色。现有输入框都是必填，标签前统一带红色星号（原型的必填标记）。 */
export function TextField({ label, error, help, right, ref, ...input }: TextFieldProps) {
  return (
    <View className="gap-1">
      <Text className="text-secondary font-medium text-ink">
        <Text className="text-danger">* </Text>
        {label}
      </Text>
      <View className="flex-row gap-2.5">
        <TextInput
          ref={ref}
          className={`h-12 min-w-0 flex-1 rounded-control border bg-surface px-3 text-control text-ink focus:border-primary600 ${error ? "border-danger" : "border-field"}`}
          placeholderTextColor={colors.placeholder}
          accessibilityLabel={label}
          {...input}
        />
        {right}
      </View>
      {error ? (
        <Text className="text-meta text-danger" accessibilityRole="alert">
          {error}
        </Text>
      ) : help ? (
        <Text className="text-meta text-subtle">{help}</Text>
      ) : null}
    </View>
  );
}
