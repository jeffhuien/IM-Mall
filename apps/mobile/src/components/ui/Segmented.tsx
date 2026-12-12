import { Pressable, Text, View } from "react-native";

export type SegmentOption<Key extends string> = {
  key: Key;
  label: string;
  /** 段名后的数量（不加粗、60% 透明）。 */
  count?: number;
  /** 段名后的红色角标（待处理数）；0 不显示。 */
  badge?: number;
};

/** 分段器：fill 底的外框，选中的一段是白色块。切换时没有滑动动画（直接换）。 */
export function Segmented<Key extends string>({ options, value, onChange, label }: { options: SegmentOption<Key>[]; value: Key; onChange: (key: Key) => void; label: string }) {
  return (
    <View className="h-12 flex-row rounded-control bg-fill p-1" accessibilityRole="tablist" accessibilityLabel={label}>
      {options.map(option => {
        const selected = option.key === value;
        return (
          <Pressable
            key={option.key}
            className={`flex-1 flex-row items-center justify-center gap-1 rounded-segmentThumb ${selected ? "bg-surface" : ""}`}
            onPress={() => onChange(option.key)}
            accessibilityRole="tab"
            accessibilityLabel={option.label}
            accessibilityState={{ selected }}
          >
            <Text className={`text-secondary font-semibold ${selected ? "text-ink" : "text-subtle"}`}>{option.label}</Text>
            {option.count !== undefined && <Text className={`text-secondary opacity-60 ${selected ? "text-ink" : "text-subtle"}`}>{option.count}</Text>}
            {!!option.badge && (
              <View className="h-[18px] min-w-[18px] items-center justify-center rounded-full bg-danger px-1" accessibilityLabel={`${option.badge} 个待处理`}>
                <Text className="text-badge text-white">{option.badge > 99 ? "99+" : option.badge}</Text>
              </View>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}
