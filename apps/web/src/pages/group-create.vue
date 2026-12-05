<script setup lang="ts">
import { ErrorCode } from "@im-mall/api-client";
import { ApiError } from "@im-mall/api-client";

// 由 ui-design/pages/group-create.html 移植：布局与样式类与原型一致，成员来自真实好友列表，提交走创建群聊接口
// （docs/design/P1-04 2.3 节）。P1 不支持邀请成员、群公告和入群设置，原型里的这些部分先不提供。

const GROUP_TITLE_MAX = 32;
const backHref = "/";

const friendsStore = useFriendsStore();
const { status: friendStatus, friends } = storeToRefs(friendsStore);
const conversationsStore = useConversationsStore();
const { user } = storeToRefs(useAuthStore());

// ---------- 选择成员 ----------
const keyword = ref("");
const picked = ref<string[]>([]);
const friendOf = (id: string) => friends.value.find(f => f.id === id);
const filtered = computed(() => {
  const k = keyword.value.trim().toLowerCase();
  return friends.value.filter(f => !k || f.displayName.toLowerCase().includes(k) || f.username.includes(k));
});
const allSelected = computed(() => filtered.value.length > 0 && filtered.value.every(f => picked.value.includes(f.id)));
function togglePick(id: string) {
  picked.value = picked.value.includes(id) ? picked.value.filter(x => x !== id) : [...picked.value, id];
}
function toggleAll() {
  const ids = filtered.value.map(f => f.id);
  picked.value = allSelected.value ? picked.value.filter(id => !ids.includes(id)) : [...new Set([...picked.value, ...ids])];
}

// ---------- 群资料 ----------
const name = ref("");
// 不填群名称时按成员名生成
const autoName = computed(() => {
  const names = [user.value?.displayName ?? "", ...picked.value.map(id => friendOf(id)?.displayName ?? "")].filter(Boolean);
  return names.length > 1 ? names.slice(0, 3).join("、") + (names.length > 3 ? "等" : "") : "";
});
// 去除首尾空白后按码点计，与服务端的规则一致
const finalName = computed(() =>
  Array.from(name.value.trim() || autoName.value)
    .slice(0, GROUP_TITLE_MAX)
    .join(""),
);
const canSubmit = computed(() => finalName.value.length >= 1);
const hint = computed(() => (picked.value.length ? "群聊共 " + (picked.value.length + 1) + " 人" : "可以不选好友，只建一个人的群，以后再聊"));

// ---------- 提交 ----------
const submitting = ref(false);
const titleError = ref("");
const memberError = ref("");
const done = ref<{ id: string; title: string; count: number } | null>(null);

function showFieldErrors(error: unknown) {
  titleError.value = "";
  memberError.value = "";
  if (!(error instanceof ApiError) || error.code !== ErrorCode.VALIDATION_FAILED) return false;
  const fields = (error.data as { fields?: { field: string; msg: string }[] } | null)?.fields ?? [];
  for (const { field, msg } of fields) {
    if (field === "title") titleError.value = msg;
    else if (field.startsWith("memberIds")) {
      // memberIds.{下标}：标在对应的好友上
      const index = Number(field.split(".")[1]);
      const id = Number.isInteger(index) ? picked.value[index] : undefined;
      memberError.value += (memberError.value ? "；" : "") + (id ? (friendOf(id)?.displayName ?? "") + " " : "") + msg;
    }
  }
  return fields.length > 0;
}

async function submit() {
  if (!canSubmit.value || submitting.value) return;
  submitting.value = true;
  titleError.value = "";
  memberError.value = "";
  try {
    const detail = await conversationsStore.createGroup(finalName.value, picked.value);
    done.value = { id: detail.id, title: detail.title ?? finalName.value, count: detail.memberCount };
    toast("群聊已创建", "success");
  } catch (error) {
    if (!showFieldErrors(error)) toast(describeFriendError(error), "error");
  } finally {
    submitting.value = false;
  }
}
function reset() {
  done.value = null;
  picked.value = [];
  name.value = "";
}

onMounted(() => {
  friendsStore.refresh().catch(error => toast(describeError(error), "error"));
});
</script>

<template>
  <div class="contents page-group-create">
    <!-- ===== 2. 主体 ===== -->
    <main class="flex min-w-0 flex-1 flex-col">
      <header class="flex h-16 flex-none items-center gap-2 border-b px-3 md:px-6">
        <a :href="backHref" class="icon-btn" aria-label="返回"
          ><el-icon :size="20"><arrow-left></arrow-left></el-icon
        ></a>
        <div class="flex min-w-0 flex-col">
          <h1 class="truncate text-[17px] font-semibold">发起群聊</h1>
          <p class="truncate text-xs text-subtle">从好友中选择成员，也可以只建一个人的群</p>
        </div>
      </header>

      <!-- 完成 -->
      <div v-if="done" class="scroll-y flex flex-1 items-center justify-center px-4 py-10">
        <div class="flex w-full max-w-[440px] flex-col items-center gap-5 rounded-2xl bg-white px-6 py-10 text-center" role="status">
          <span class="flex h-14 w-14 items-center justify-center rounded-full bg-emerald-50 text-success" aria-hidden="true"
            ><el-icon :size="30"><circle-check-filled></circle-check-filled></el-icon
          ></span>
          <div class="flex flex-col gap-1.5">
            <p class="text-lg font-semibold">群聊已创建</p>
            <p class="text-sm text-muted">已通知其他成员，现在可以开始聊天了</p>
          </div>
          <div class="flex items-center gap-3 rounded-xl bg-slate-50 px-4 py-3">
            <span class="flex h-12 w-12 flex-none items-center justify-center rounded-2xl bg-primary-600 text-lg font-bold text-white" aria-hidden="true">{{ initialOfName(done.title) }}</span>
            <span class="flex min-w-0 flex-col text-left">
              <span class="truncate text-[15px] font-semibold">{{ done.title }}</span>
              <span class="text-xs text-subtle">{{ done.count }} 名成员</span>
            </span>
          </div>
          <div class="flex gap-2">
            <el-button size="large" @click="reset">再建一个</el-button>
            <el-button type="primary" size="large" tag="a" :href="'/?c=' + done.id">进入群聊</el-button>
          </div>
        </div>
      </div>

      <!-- 选择成员 + 群资料 -->
      <div v-else class="scroll-y flex-1 px-3 py-4 md:px-6 md:py-6">
        <div class="mx-auto flex max-w-[1000px] flex-col gap-4 lg:flex-row lg:items-start">
          <!-- 左：好友 -->
          <section aria-labelledby="pick-title" class="flex min-w-0 flex-1 flex-col rounded-2xl bg-white lg:h-[calc(var(--win-h,100vh)_-_160px)] lg:max-h-[640px]">
            <div class="flex flex-col gap-3 border-b p-4">
              <div class="flex items-center justify-between">
                <h2 id="pick-title" class="text-[15px] font-semibold">选择好友</h2>
                <el-button link type="primary" :disabled="!filtered.length" @click="toggleAll">{{ allSelected ? "取消全选" : "全选" }}</el-button>
              </div>
              <el-input v-model="keyword" placeholder="搜索好友昵称或用户名" :prefix-icon="icons.Search" clearable aria-label="搜索好友"></el-input>
            </div>

            <div class="scroll-y min-h-[240px] flex-1 p-2" role="group" aria-label="好友列表" :aria-busy="friendStatus === 'loading'">
              <ul>
                <li v-for="f in filtered" :key="f.id" class="pick-row">
                  <el-checkbox :model-value="picked.includes(f.id)" @change="togglePick(f.id)">
                    <span class="flex items-center gap-3">
                      <span class="flex h-10 w-10 flex-none items-center justify-center rounded-full text-sm font-bold" :class="avatarClassOf(f.id)" aria-hidden="true">{{
                        initialOfName(f.displayName)
                      }}</span>
                      <span class="flex min-w-0 flex-1 flex-col">
                        <span class="truncate text-[15px] font-medium text-ink">{{ f.displayName }}</span>
                        <span class="truncate text-xs text-subtle">@{{ f.username }}</span>
                      </span>
                    </span>
                  </el-checkbox>
                </li>
              </ul>
              <p v-if="friendStatus === 'loading' && !friends.length" class="py-10 text-center text-[13px] text-subtle" role="status">加载中…</p>
              <el-empty v-else-if="!filtered.length" :image-size="80" :description="keyword ? '没有找到“' + keyword + '”' : '还没有好友，可以只建一个人的群，或先去添加好友'">
                <el-button v-if="!keyword" type="primary" tag="a" href="/friends">去添加好友</el-button>
              </el-empty>
            </div>
          </section>

          <!-- 右：已选 + 群资料 -->
          <section aria-labelledby="picked-title" class="flex w-full flex-col gap-4 lg:w-[400px] lg:flex-none">
            <div class="rounded-2xl bg-white p-4">
              <div class="flex items-center justify-between">
                <h2 id="picked-title" class="text-[15px] font-semibold">
                  已选择 <span class="text-primary-700">{{ picked.length }}</span> 人
                </h2>
                <el-button v-if="picked.length" link type="primary" @click="picked = []">清空</el-button>
              </div>
              <ul class="mt-3 flex flex-wrap gap-2" aria-live="polite">
                <li class="flex items-center gap-1.5 rounded-full bg-slate-100 py-1 pl-1 pr-3 text-[13px]">
                  <span class="flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-bold" :class="avatarClassOf(user?.id ?? '')" aria-hidden="true">{{
                    initialOfName(user?.displayName ?? "")
                  }}</span
                  >{{ user?.displayName }}（我）
                </li>
                <li v-for="id in picked" :key="id" class="flex items-center gap-1.5 rounded-full bg-primary-50 py-1 pl-1 pr-1 text-[13px] text-primary-900">
                  <span class="flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-bold" :class="avatarClassOf(id)" aria-hidden="true">{{
                    initialOfName(friendOf(id)?.displayName ?? "")
                  }}</span>
                  {{ friendOf(id)?.displayName }}
                  <button
                    type="button"
                    class="flex h-6 w-6 items-center justify-center rounded-full text-primary-700 hover:bg-primary-100"
                    :aria-label="'移除 ' + friendOf(id)?.displayName"
                    @click="togglePick(id)"
                  >
                    <el-icon :size="12"><close></close></el-icon>
                  </button>
                </li>
              </ul>
              <p class="mt-3 text-xs" :class="memberError ? 'text-danger' : 'text-subtle'" :role="memberError ? 'alert' : undefined">{{ memberError || hint }}</p>
            </div>

            <!-- 群资料 -->
            <div class="rounded-2xl bg-white p-4">
              <h2 class="mb-3 text-[15px] font-semibold">群资料</h2>
              <div class="mb-4 flex items-center gap-3">
                <span class="flex h-14 w-14 flex-none items-center justify-center rounded-2xl bg-primary-600 text-xl font-bold text-white" aria-hidden="true">{{
                  initialOfName(finalName || "群")
                }}</span>
                <span class="text-xs text-subtle">使用群名称首字作为头像</span>
              </div>
              <el-form label-position="top" @submit.prevent="submit">
                <el-form-item label="群名称" :error="titleError">
                  <el-input v-model="name" :maxlength="GROUP_TITLE_MAX" show-word-limit :placeholder="autoName || '请输入群名称'"></el-input>
                </el-form-item>
              </el-form>
            </div>

            <div class="flex justify-end gap-2">
              <el-button size="large" tag="a" :href="backHref">取消</el-button>
              <el-button type="primary" size="large" :disabled="!canSubmit" :loading="submitting" @click="submit">
                创建群聊<span v-if="picked.length">（{{ picked.length + 1 }} 人）</span>
              </el-button>
            </div>
          </section>
        </div>
      </div>
    </main>
  </div>
</template>
