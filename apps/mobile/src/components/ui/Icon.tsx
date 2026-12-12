// 线性图标：24 × 24 网格的描边图标，路径取自 ui-design/mobile/chat.html 的 ICONS。
// 用到新图标时从原型的 ICONS 里复制进来，名字保持一致。
import { View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { colors } from "../../tokens";

const ICONS = {
  back: ["m15 18-6-6 6-6"],
  chevron: ["m9 18 6-6-6-6"],
  close: ["M18 6 6 18", "m6 6 12 12"],
  check: ["M20 6 9 17l-5-5"],
  search: ["M18 11a7 7 0 1 1-14 0 7 7 0 0 1 14 0z", "m20 20-3.5-3.5"],
  plus: ["M12 5v14", "M5 12h14"],
  users: ["M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2", "M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0z", "M22 21v-2a4 4 0 0 0-3-3.9", "M16 3.1a4 4 0 0 1 0 7.8"],
  chat: ["M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"],
  star: ["M12 2.5l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.4l-5.9 3.1 1.2-6.5-4.8-4.6 6.6-.9z"],
  // 标签栏“我的”：原型里是 circle + path，这里把圆写成路径。
  me: ["M16.2 8a4.2 4.2 0 1 1-8.4 0 4.2 4.2 0 0 1 8.4 0z", "M4 21a8 8 0 0 1 16 0"],
} as const;

export type IconName = keyof typeof ICONS;

type IconProps = {
  name: IconName;
  size?: number;
  /** 图标色；默认 text2（图标按钮的图标色）。 */
  color?: string;
  /** 线宽，默认 1.8；返回箭头用 2.2。 */
  strokeWidth?: number;
  /** 实心（只用于“已激活”状态，如当前标签的消息图标）。 */
  fill?: boolean;
};

/** 装饰性图标，对读屏隐藏；只有图标的按钮要在外层按钮上写 accessibilityLabel。 */
export function Icon({ name, size = 24, color = colors.text2, strokeWidth = 1.8, fill = false }: IconProps) {
  return (
    // 读屏隐藏写在外层 View 上：react-native-svg 在浏览器里会把 importantForAccessibility 原样写进 DOM，React 报错。
    <View aria-hidden>
      <Svg width={size} height={size} viewBox="0 0 24 24" fill={fill ? color : "none"} stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round">
        {ICONS[name].map(d => (
          <Path key={d} d={d} />
        ))}
      </Svg>
    </View>
  );
}
