<script setup lang="ts">
// 圆形首字母头像。颜色按 seed（用户 ID；演示账号列表没有 ID，用用户名）的哈希取固定色板，同一个人在各处颜色一致。
const props = withDefaults(defineProps<{ seed: string; name: string; size?: number }>(), { size: 36 });

const COLORS = ["#409eff", "#67c23a", "#e6a23c", "#f56c6c", "#9b59b6", "#16a085", "#e67e22", "#2c7be5"];

function hash(value: string): number {
  let h = 0;
  for (let i = 0; i < value.length; i++) h = (h * 31 + value.charCodeAt(i)) | 0;
  return Math.abs(h);
}

const color = computed(() => COLORS[hash(props.seed) % COLORS.length]);
// 按码点取第一个字符，表情符号不会被拆成半个代理对。
const initial = computed(() => (Array.from(props.name.trim())[0] ?? "?").toUpperCase());
</script>

<template>
  <span
    class="grid shrink-0 select-none place-items-center rounded-full text-white font-semibold"
    :style="{ background: color, width: size + 'px', height: size + 'px', fontSize: Math.round(size * 0.4) + 'px' }"
    aria-hidden="true"
  >
    {{ initial }}
  </span>
</template>
