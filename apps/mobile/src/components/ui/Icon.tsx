// 线性图标：24 × 24 网格的描边图标，路径取自 ui-design/mobile/chat.html 的 ICONS。
// 用到新图标时从原型的 ICONS 里复制进来，名字保持一致。
import { View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { colors } from "../../tokens";

const ICONS = {
  back: ["m15 18-6-6 6-6"],
  chevron: ["m9 18 6-6-6-6"],
  chevDown: ["m6 9 6 6 6-6"],
  close: ["M18 6 6 18", "m6 6 12 12"],
  check: ["M20 6 9 17l-5-5"],
  search: ["M18 11a7 7 0 1 1-14 0 7 7 0 0 1 14 0z", "m20 20-3.5-3.5"],
  plus: ["M12 5v14", "M5 12h14"],
  users: ["M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2", "M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0z", "M22 21v-2a4 4 0 0 0-3-3.9", "M16 3.1a4 4 0 0 1 0 7.8"],
  plusCircle: ["M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0z", "M12 8v8", "M8 12h8"],
  sparkle: ["M12 3l1.9 4.6L18.5 9.5 13.9 11.4 12 16l-1.9-4.6L5.5 9.5l4.6-1.9z", "M19 15l.8 1.9 1.9.8-1.9.8L19 20.4l-.8-1.9-1.9-.8 1.9-.8z"],
  userPlus: ["M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2", "M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0z", "M19 8v6", "M22 11h-6"],
  wifiOff: ["M2 8.8a15 15 0 0 1 4.2-2.6", "M9.9 5.1A15 15 0 0 1 22 8.8", "M5 12.9a10 10 0 0 1 5.2-2.7", "M16.8 11.3A10 10 0 0 1 19 12.9", "M8.5 16.4a5 5 0 0 1 7 0", "M12 20h.01", "M2 2l20 20"],
  // 发送失败的提示：原型用 Element Plus 的 warning-filled，这里用描边圆 + 感叹号。
  alertCircle: ["M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z", "M12 8v5", "M12 16h.01"],
  more: ["M5 12h.01", "M12 12h.01", "M19 12h.01"],
  smile: ["M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0z", "M8 14s1.5 2 4 2 4-2 4-2", "M9 9h.01", "M15 9h.01"],
  keyboard: ["M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z", "M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M18 13h.01", "M8 16h8", "M10 13h4"],
  arrowDown: ["M12 5v14", "m19 12-7 7-7-7"],
  image: ["M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z", "m21 15-5-5L5 21", "M11 9a2 2 0 1 1-4 0 2 2 0 0 1 4 0z"],
  camera: ["M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3z", "M15 13a3 3 0 1 1-6 0 3 3 0 0 1 6 0z"],
  file: ["M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z", "M14 2v6h6"],
  edit: ["M12 20h9", "M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"],
  volumeOff: ["M11 5 6 9H2v6h4l5 4z", "m22 9-6 6", "m16 9 6 6"],
  chat: ["M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"],
  copy: ["M10 8h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2z", "M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"],
  recall: ["M3 7v6h6", "M21 17a9 9 0 0 0-15-6.7L3 13"],
  trash: ["M3 6h18", "M8 6V4h8v2", "M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6", "M10 11v6", "M14 11v6"],
  tag: ["M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L2 12V2h10l8.6 8.6a2 2 0 0 1 0 2.8z", "M7 7h.01"],
  external: ["M15 3h6v6", "M10 14 21 3", "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"],
  star: ["M12 2.5l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.4l-5.9 3.1 1.2-6.5-4.8-4.6 6.6-.9z"],
  bell: ["M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9", "M10.3 21a1.94 1.94 0 0 0 3.4 0"],
  bag: ["M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z", "M3 6h18", "M16 10a4 4 0 0 1-8 0"],
  at: ["M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0z", "M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-3.9 7.9"],
  userMinus: ["M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2", "M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0z", "M22 11h-6"],
  shield: ["M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"],
  crown: ["M2 18h20", "M3 7l4 5 5-7 5 7 4-5-2 11H5z"],
  speaker: ["M11 5 6 9H2v6h4l5 4z", "M15.5 8.5a5 5 0 0 1 0 7", "M19 5a10 10 0 0 1 0 14"],
  refresh: ["M21 12a9 9 0 1 1-2.6-6.4L21 8", "M21 3v5h-5"],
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
