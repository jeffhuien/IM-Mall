<script>
// 由 ui-design/pages/group-create.html 移植：模板、样式类与交互逻辑保持与原型一致。
import * as ElementPlusIconsVue from "@element-plus/icons-vue";

const ME = 'alice';
const BLOCKED = '黑名单';
const MAX_MEMBERS = 500;

// ---------- 演示数据（与联系人页一致） ----------
const users = {
  alice: { name: 'Alice', avatar: 'bg-primary-100 text-primary-800', online: true },
  bob: { name: 'Bob', avatar: 'bg-teal-100 text-teal-800', online: true },
  carol: { name: 'Carol', avatar: 'bg-amber-100 text-amber-800', online: false },
  dave: { name: 'Dave', avatar: 'bg-violet-100 text-violet-800', online: true },
  erin: { name: 'Erin', avatar: 'bg-rose-100 text-rose-800', online: true },
  grace: { name: 'Grace', avatar: 'bg-emerald-100 text-emerald-800', online: true },
  ivy: { name: 'Ivy', avatar: 'bg-fuchsia-100 text-fuchsia-800', online: true },
  jack: { name: 'Jack', avatar: 'bg-lime-100 text-lime-800', online: false },
  kate: { name: 'Kate', avatar: 'bg-cyan-100 text-cyan-800', online: true },
};
const friends = [
  { id: 'bob', group: '我的好友', remark: '' },
  { id: 'carol', group: '我的好友', remark: 'Carol（设计）' },
  { id: 'grace', group: '同事', remark: '' },
  { id: 'kate', group: '同事', remark: '' },
  { id: 'erin', group: '出游搭子', remark: '' },
  { id: 'ivy', group: '出游搭子', remark: '' },
  { id: 'jack', group: BLOCKED, remark: '' },
];
const groups = reactive({
  'g-trip': { name: '周末出游小组', groupNo: '6280 1934', members: ['alice', 'bob', 'carol', 'dave', 'erin'] },
  'g-dev': { name: '项目讨论', groupNo: '7731 0285', members: ['carol', 'alice', 'bob', 'grace'] },
  'g-fe': { name: '前端学习交流群', groupNo: '5102 6648', members: ['kate', 'ivy', 'jack', 'alice', 'bob', 'erin', 'grace', 'dave'] },
});

export default {
  setup() {
    const go = useGo();
    const toast = (message, type = 'info') => ElMessage({ message, type, grouping: true });

    // ---------- 应用外壳：显示尺寸、我的状态（共享，见 composables/useShell.ts） ----------
    const { sizes, winSize, windowed, winStyle, statuses, myStatus, myStatusInfo, onMeCommand } = useShell();

    // ---------- 模式：新建 / 邀请（?invite=群ID） ----------
    const route = useRoute();
    const inviteParam = () => String(route.query.invite || '');
    const modeSwitch = ref(groups[inviteParam()] ? inviteParam() : '');
    watch(() => route.query.invite, () => { modeSwitch.value = groups[inviteParam()] ? inviteParam() : ''; });
    const inviteGroup = computed(() => groups[modeSwitch.value] || null);
    const backHref = '/';

    // ---------- 选择成员 ----------
    const keyword = ref('');
    const picked = ref([]);
    const nameOf = (id) => { const f = friends.find((x) => x.id === id); return (f && f.remark) || users[id].name; };
    const rows = computed(() => friends.map((f) => {
      const inGroup = inviteGroup.value && inviteGroup.value.members.includes(f.id);
      const blocked = f.group === BLOCKED;
      return { ...f, locked: inGroup || blocked, lockReason: inGroup ? '已在群中' : blocked ? '黑名单' : '' };
    }));
    const pickGroups = computed(() => {
      const k = keyword.value.trim().toLowerCase();
      const list = rows.value.filter((f) => !k || [users[f.id].name, f.remark, f.id].some((t) => t && t.toLowerCase().includes(k)));
      const names = [...new Set(list.map((f) => f.group))].sort((a, b) => (a === BLOCKED) - (b === BLOCKED));
      return names.map((name) => ({ name, items: list.filter((f) => f.group === name) }));
    });
    const selectableIds = computed(() => pickGroups.value.flatMap((g) => g.items).filter((f) => !f.locked).map((f) => f.id));
    const allSelected = computed(() => selectableIds.value.length > 0 && selectableIds.value.every((id) => picked.value.includes(id)));
    const isPicked = (id) => picked.value.includes(id) || (inviteGroup.value && inviteGroup.value.members.includes(id));
    function togglePick(id) {
      picked.value = picked.value.includes(id) ? picked.value.filter((x) => x !== id) : [...picked.value, id];
    }
    function toggleAll() {
      picked.value = allSelected.value
        ? picked.value.filter((id) => !selectableIds.value.includes(id))
        : [...new Set([...picked.value, ...selectableIds.value])];
    }
    watch(modeSwitch, () => { picked.value = []; done.value = null; });

    // ---------- 群资料 ----------
    const form = reactive({ name: '', announcement: '', allowInvite: true, needVerify: false, showHistory: true });
    const autoName = computed(() => {
      const names = ['Alice', ...picked.value.map((id) => users[id].name)];
      return names.length > 1 ? names.slice(0, 3).join('、') + (names.length > 3 ? '等' : '') : '';
    });
    const finalName = computed(() => form.name.trim() || autoName.value || '新群聊');
    const avatarUrl = ref('');
    const avatarInput = ref();
    function onPickAvatar(e) {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      if (!file.type.startsWith('image/')) { toast('请选择图片文件', 'warning'); return; }
      avatarUrl.value = URL.createObjectURL(file);
    }

    // 只校验两项：成员人数（新建至少再选 2 人）、群名称长度（输入框限制 30 字）
    const canSubmit = computed(() => (inviteGroup.value ? picked.value.length >= 1 : picked.value.length >= 2));
    const hint = computed(() => {
      if (inviteGroup.value) {
        const total = inviteGroup.value.members.length + picked.value.length;
        return { text: picked.value.length ? '邀请后群成员共 ' + total + ' 人，新成员会收到入群通知' : '已在群中的好友不能重复邀请', warn: false };
      }
      const need = 2 - picked.value.length;
      if (need > 0) return { text: '再选择 ' + need + ' 位好友即可创建（群聊至少 3 人）', warn: picked.value.length > 0 };
      return { text: '群聊共 ' + (picked.value.length + 1) + ' 人，上限 ' + MAX_MEMBERS + ' 人', warn: false };
    });

    // ---------- 提交 ----------
    const submitting = ref(false);
    const done = ref(null);
    function submit() {
      if (!canSubmit.value) return;
      submitting.value = true;
      setTimeout(() => {
        submitting.value = false;
        if (inviteGroup.value) {
          const g = inviteGroup.value;
          const names = picked.value.map((id) => users[id].name).join('、');
          g.members.push(...picked.value);
          done.value = { title: '邀请已发送', desc: names + ' 已加入群聊', name: g.name, count: g.members.length, avatar: '' };
        } else {
          done.value = { title: '群聊已创建', desc: '已通知所有成员，现在可以开始聊天了', name: finalName.value, count: picked.value.length + 1, avatar: avatarUrl.value };
        }
        toast(done.value.title, 'success');
      }, 700);
    }
    function reset() {
      done.value = null;
      picked.value = [];
      form.name = '';
      form.announcement = '';
      avatarUrl.value = '';
    }

    return {
      users, sizes, winSize, windowed, winStyle, statuses, myStatus, myStatusInfo, onMeCommand,
      modeSwitch, inviteGroup, backHref, keyword, picked, nameOf, pickGroups, selectableIds, allSelected, isPicked, togglePick, toggleAll,
      form, autoName, finalName, avatarUrl, avatarInput, onPickAvatar, canSubmit, hint, submitting, done, submit, reset,
      icons: ElementPlusIconsVue,
    };
  },
};
</script>

<template>
  <div class="contents page-group-create">
    <!-- ===== 2. 主体 ===== -->
    <main class="flex min-w-0 flex-1 flex-col">
      <header class="flex h-16 flex-none items-center gap-2 border-b px-3 md:px-6">
        <a :href="backHref" class="icon-btn" aria-label="返回"><el-icon :size="20"><arrow-left></arrow-left></el-icon></a>
        <div class="flex min-w-0 flex-col">
          <h1 class="truncate text-[17px] font-semibold">{{ inviteGroup ? '邀请成员' : '发起群聊' }}</h1>
          <p class="truncate text-xs text-subtle">{{ inviteGroup ? '邀请好友加入「' + inviteGroup.name + '」' : '从好友中选择成员，群聊至少 3 人（含你）' }}</p>
        </div>
      </header>

      <!-- 完成 -->
      <div v-if="done" class="scroll-y flex flex-1 items-center justify-center px-4 py-10">
        <div class="flex w-full max-w-[440px] flex-col items-center gap-5 rounded-2xl bg-white px-6 py-10 text-center" role="status">
          <span class="flex h-14 w-14 items-center justify-center rounded-full bg-emerald-50 text-success" aria-hidden="true"><el-icon :size="30"><circle-check-filled></circle-check-filled></el-icon></span>
          <div class="flex flex-col gap-1.5">
            <p class="text-lg font-semibold">{{ done.title }}</p>
            <p class="text-sm text-muted">{{ done.desc }}</p>
          </div>
          <div class="flex items-center gap-3 rounded-xl bg-slate-50 px-4 py-3">
            <span v-if="done.avatar" class="h-12 w-12 flex-none overflow-hidden rounded-2xl"><img :src="done.avatar" alt="" class="h-full w-full object-cover"></span>
            <span v-else class="flex h-12 w-12 flex-none items-center justify-center rounded-2xl bg-primary-600 text-lg font-bold text-white" aria-hidden="true">{{ done.name.charAt(0) }}</span>
            <span class="flex min-w-0 flex-col text-left">
              <span class="truncate text-[15px] font-semibold">{{ done.name }}</span>
              <span class="text-xs text-subtle">{{ done.count }} 名成员</span>
            </span>
          </div>
          <div class="flex gap-2">
            <el-button size="large" @click="reset">{{ inviteGroup ? '继续邀请' : '再建一个' }}</el-button>
            <el-button type="primary" size="large" tag="a" href="/">进入群聊</el-button>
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
                <el-button link type="primary" :disabled="!selectableIds.length" @click="toggleAll">{{ allSelected ? '取消全选' : '全选' }}</el-button>
              </div>
              <el-input v-model="keyword" placeholder="搜索好友昵称、备注或用户名" :prefix-icon="icons.Search" clearable aria-label="搜索好友"></el-input>
            </div>

            <div class="scroll-y min-h-[240px] flex-1 p-2" role="group" aria-label="好友列表">
              <template v-for="g in pickGroups" :key="g.name">
                <p class="px-3 pb-1 pt-3 text-xs font-medium text-subtle">{{ g.name }}（{{ g.items.length }}）</p>
                <ul>
                  <li v-for="f in g.items" :key="f.id" class="pick-row">
                    <el-checkbox :model-value="isPicked(f.id)" :disabled="f.locked" @change="togglePick(f.id)">
                      <span class="flex items-center gap-3">
                        <span class="flex h-10 w-10 flex-none items-center justify-center rounded-full text-sm font-bold" :class="[users[f.id].avatar, f.locked ? 'opacity-60' : '']" aria-hidden="true">{{ users[f.id].name.charAt(0) }}</span>
                        <span class="flex min-w-0 flex-1 flex-col">
                          <span class="truncate text-[15px] font-medium text-ink">{{ f.remark || users[f.id].name }}<span v-if="f.remark" class="ml-1 text-xs font-normal text-subtle">({{ users[f.id].name }})</span></span>
                          <span class="truncate text-xs text-subtle">@{{ f.id }} · {{ users[f.id].online ? '在线' : '离线' }}</span>
                        </span>
                        <el-tag v-if="f.lockReason" size="small" type="info" effect="plain" class="flex-none">{{ f.lockReason }}</el-tag>
                      </span>
                    </el-checkbox>
                  </li>
                </ul>
              </template>
              <el-empty v-if="!pickGroups.length" :image-size="80" :description="keyword ? '没有找到“' + keyword + '”' : '还没有好友'">
                <el-button v-if="!keyword" type="primary" tag="a" href="/friends">去添加好友</el-button>
              </el-empty>
            </div>
          </section>

          <!-- 右：已选 + 群资料 -->
          <section aria-labelledby="picked-title" class="flex w-full flex-col gap-4 lg:w-[400px] lg:flex-none">
            <div class="rounded-2xl bg-white p-4">
              <div class="flex items-center justify-between">
                <h2 id="picked-title" class="text-[15px] font-semibold">已选择 <span class="text-primary-700">{{ picked.length }}</span> 人</h2>
                <el-button v-if="picked.length" link type="primary" @click="picked = []">清空</el-button>
              </div>
              <ul class="mt-3 flex flex-wrap gap-2" aria-live="polite">
                <li v-if="!inviteGroup" class="flex items-center gap-1.5 rounded-full bg-slate-100 py-1 pl-1 pr-3 text-[13px]">
                  <span class="flex h-6 w-6 items-center justify-center rounded-full bg-primary-100 text-[11px] font-bold text-primary-800" aria-hidden="true">A</span>Alice（我）
                </li>
                <li v-for="id in picked" :key="id" class="flex items-center gap-1.5 rounded-full bg-primary-50 py-1 pl-1 pr-1 text-[13px] text-primary-900">
                  <span class="flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-bold" :class="users[id].avatar" aria-hidden="true">{{ users[id].name.charAt(0) }}</span>
                  {{ nameOf(id) }}
                  <button type="button" class="flex h-6 w-6 items-center justify-center rounded-full text-primary-700 hover:bg-primary-100" :aria-label="'移除 ' + nameOf(id)" @click="togglePick(id)">
                    <el-icon :size="12"><close></close></el-icon>
                  </button>
                </li>
                <li v-if="!picked.length && inviteGroup" class="text-[13px] text-subtle">从左侧选择要邀请的好友</li>
              </ul>
              <p class="mt-3 text-xs" :class="hint.warn ? 'text-warning' : 'text-subtle'">{{ hint.text }}</p>
            </div>

            <!-- 新建：群资料 -->
            <div v-if="!inviteGroup" class="rounded-2xl bg-white p-4">
              <h2 class="mb-3 text-[15px] font-semibold">群资料</h2>
              <div class="mb-4 flex items-center gap-3">
                <span v-if="avatarUrl" class="h-14 w-14 flex-none overflow-hidden rounded-2xl"><img :src="avatarUrl" alt="群头像预览" class="h-full w-full object-cover"></span>
                <span v-else class="flex h-14 w-14 flex-none items-center justify-center rounded-2xl bg-primary-600 text-xl font-bold text-white" aria-hidden="true">{{ finalName.charAt(0) }}</span>
                <div class="flex flex-col gap-1">
                  <div class="flex gap-2">
                    <el-button size="small" @click="avatarInput.click()">{{ avatarUrl ? '更换头像' : '上传头像' }}</el-button>
                    <el-button v-if="avatarUrl" size="small" link type="danger" @click="avatarUrl = ''">移除</el-button>
                  </div>
                  <span class="text-xs text-subtle">不上传时使用群名称首字</span>
                </div>
                <input ref="avatarInput" type="file" accept="image/*" class="hidden" aria-hidden="true" tabindex="-1" @change="onPickAvatar">
              </div>
              <el-form label-position="top" @submit.prevent>
                <el-form-item label="群名称">
                  <el-input v-model="form.name" maxlength="30" show-word-limit :placeholder="autoName || '不填将按成员名自动生成'"></el-input>
                </el-form-item>
                <el-form-item label="群公告">
                  <el-input v-model="form.announcement" type="textarea" :rows="3" maxlength="300" show-word-limit resize="none" placeholder="选填，所有成员可见"></el-input>
                </el-form-item>
              </el-form>
              <div class="flex flex-col">
                <div class="switch-row">
                  <span class="flex flex-col"><span id="sw-invite" class="text-sm">允许成员邀请好友</span><span class="text-xs text-subtle">关闭后只有群主和管理员可以邀请</span></span>
                  <el-switch v-model="form.allowInvite" aria-labelledby="sw-invite"></el-switch>
                </div>
                <div class="switch-row">
                  <span class="flex flex-col"><span id="sw-verify" class="text-sm">加群需要验证</span><span class="text-xs text-subtle">通过群号申请加入时需群主或管理员同意</span></span>
                  <el-switch v-model="form.needVerify" aria-labelledby="sw-verify"></el-switch>
                </div>
                <div class="switch-row">
                  <span class="flex flex-col"><span id="sw-history" class="text-sm">新成员可查看历史消息</span><span class="text-xs text-subtle">关闭后只能看到入群之后的消息</span></span>
                  <el-switch v-model="form.showHistory" aria-labelledby="sw-history"></el-switch>
                </div>
              </div>
            </div>

            <!-- 邀请：群信息 -->
            <div v-else class="flex items-center gap-3 rounded-2xl bg-white p-4">
              <span class="flex h-12 w-12 flex-none items-center justify-center rounded-2xl bg-primary-600 text-lg font-bold text-white" aria-hidden="true">{{ inviteGroup.name.charAt(0) }}</span>
              <span class="flex min-w-0 flex-1 flex-col">
                <span class="truncate text-[15px] font-semibold">{{ inviteGroup.name }}</span>
                <span class="text-xs text-subtle">群号 {{ inviteGroup.groupNo }} · 当前 {{ inviteGroup.members.length }} 人</span>
              </span>
            </div>

            <div class="flex justify-end gap-2">
              <el-button size="large" tag="a" :href="backHref">取消</el-button>
              <el-button type="primary" size="large" :disabled="!canSubmit" :loading="submitting" @click="submit">
                {{ inviteGroup ? '邀请' : '创建群聊' }}<span v-if="picked.length">（{{ inviteGroup ? picked.length : picked.length + 1 }} 人）</span>
              </el-button>
            </div>
          </section>
        </div>
      </div>
    </main>
  </div>
</template>
