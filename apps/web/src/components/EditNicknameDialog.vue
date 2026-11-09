<script setup lang="ts">
import { ErrorCode } from "@im-mall/api-client";
import { ApiError } from "@im-mall/im-core";
import type { FormInstance, FormRules } from "element-plus";

// 修改昵称对话框：去除首尾空白后 1～32 个字符，规则以服务端为准，422000 的字段错误标在输入框下。
const visible = defineModel<boolean>({ required: true });
const { user, updateProfile } = useAuth();

const formRef = ref<FormInstance>();
const form = reactive({ displayName: "" });
const rules: FormRules<typeof form> = {
  displayName: [{ required: true, whitespace: true, message: "请输入昵称", trigger: "blur" }],
};
const serverError = ref("");
const pending = ref(false);

watch(visible, open => {
  if (!open) return;
  form.displayName = user.value?.displayName ?? "";
  serverError.value = "";
  void nextTick(() => formRef.value?.clearValidate());
});
watch(
  () => form.displayName,
  () => (serverError.value = ""),
);

async function submit() {
  if (!(await formRef.value?.validate().catch(() => false))) return;
  // el-form-item 只在 error 的值变化时显示，先清空，服务端再次返回同样的错误时也能显示。
  serverError.value = "";
  await nextTick();
  pending.value = true;
  try {
    await updateProfile({ displayName: form.displayName });
    ElMessage.success("昵称已修改");
    visible.value = false;
  } catch (error) {
    const fields = error instanceof ApiError && error.code === ErrorCode.VALIDATION_FAILED ? ((error.data as { fields?: { field: string; msg: string }[] } | null)?.fields ?? []) : [];
    const field = fields.find(item => item.field === "displayName");
    if (field) serverError.value = field.msg;
    else ElMessage.error(describeError(error));
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <el-dialog v-model="visible" title="修改昵称" width="400px" align-center append-to-body>
    <el-form ref="formRef" :model="form" :rules="rules" @submit.prevent="submit">
      <el-form-item prop="displayName" :error="serverError">
        <el-input v-model="form.displayName" placeholder="昵称" maxlength="32" show-word-limit autofocus />
      </el-form-item>
      <p class="m-0 text-xs text-[var(--el-text-color-secondary)]">可以使用中文和表情符号，可以与他人重名。</p>
    </el-form>
    <template #footer>
      <el-button @click="visible = false">取消</el-button>
      <el-button type="primary" :loading="pending" @click="submit">保存</el-button>
    </template>
  </el-dialog>
</template>
