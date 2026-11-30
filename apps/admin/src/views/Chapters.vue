<script setup lang="ts">
import { onMounted, ref } from "vue";
import { api } from "../api";

type Chapter = {
  id: string;
  name: string;
  coverUrl: string | null;
  recommendedThemeId: string | null;
  sortOrder: number;
  status: string;
};
type ChapterDetail = Chapter & {
  levels: { levelId: string; position: number; status: string }[];
};
type Level = { id: string; size: number; status: string };
type PublishPreview = {
  count: number;
  proposedStartSequence: number;
  canPublish: boolean;
  blockers: string[];
  items: { levelId: string; size: number; proposedSequence: number }[];
};

const chapters = ref<Chapter[]>([]);
const availableLevels = ref<Level[]>([]);
const error = ref("");
const message = ref("");
const busy = ref(false);
const editorOpen = ref(false);
const mappingOpen = ref(false);
const editing = ref<Chapter | null>(null);
const selected = ref<ChapterDetail | null>(null);
const form = ref({ name: "", coverUrl: "", recommendedThemeId: "" });
const levelIds = ref<string[]>([]);
const addLevelId = ref("");
const levelSearch = ref("");
const levelTotal = ref(0);
const batchSize = ref(4);
const batchCount = ref(1);
const preview = ref<PublishPreview | null>(null);
const blockerLabels: Record<string, string> = {
  CHAPTER_NOT_DRAFT: "章节不是草稿",
  CHAPTER_EMPTY: "章节没有关卡",
  LEVEL_OFFLINE: "包含已下架关卡",
  MAPPING_ALREADY_PUBLISHED: "包含已发布映射",
  DIFFICULTY_UNCALIBRATED: "难度分级尚未校准",
};

function failure(cause: unknown) {
  const result = cause as { response?: { data?: { code?: string } } };
  const code = result.response?.data?.code;
  if (code === "DUPLICATE_CHAPTER") return "章节名称已存在。";
  if (code === "LEVEL_ALREADY_ASSIGNED") return "关卡已分配到其他章节。";
  if (code === "LEVEL_NOT_FOUND") return "所选关卡不存在。";
  if (code === "CHAPTER_LOCKED") return "已发布章节或映射不能修改。";
  if (code === "INVALID_CHAPTER_ORDER")
    return "章节顺序与现有章节不一致，请刷新后重试。";
  if (code === "INSUFFICIENT_LEVELS") return "该规格未分配的草稿关卡数量不足。";
  if (code === "CHAPTER_CAPACITY") return "每章最多编排 100 道草稿关卡。";
  return "操作失败，请检查服务状态后重试。";
}

async function load() {
  try {
    const response = await api.get<{ items: Chapter[] }>("/admin/chapters");
    chapters.value = response.data.items;
    error.value = "";
  } catch (cause) {
    error.value = failure(cause);
  }
}

function openCreate() {
  editing.value = null;
  form.value = { name: "", coverUrl: "", recommendedThemeId: "" };
  message.value = "";
  editorOpen.value = true;
}

function openEdit(chapter: Chapter) {
  editing.value = chapter;
  form.value = {
    name: chapter.name,
    coverUrl: chapter.coverUrl || "",
    recommendedThemeId: chapter.recommendedThemeId || "",
  };
  message.value = "";
  editorOpen.value = true;
}

async function saveChapter() {
  if (busy.value) return;
  if (!form.value.name.trim()) {
    message.value = "请输入章节名称。";
    return;
  }
  busy.value = true;
  message.value = "";
  try {
    const payload = { ...form.value, name: form.value.name.trim() };
    if (editing.value)
      await api.put(`/admin/chapters/${editing.value.id}`, payload);
    else await api.post("/admin/chapters", payload);
    editorOpen.value = false;
    await load();
  } catch (cause) {
    message.value = failure(cause);
  } finally {
    busy.value = false;
  }
}

async function openMapping(chapter: Chapter) {
  error.value = "";
  message.value = "";
  try {
    const detail = await api.get<ChapterDetail>(
      `/admin/chapters/${chapter.id}`,
    );
    selected.value = detail.data;
    levelIds.value = detail.data.levels.map((item) => item.levelId);
    levelSearch.value = "";
    await searchLevels();
    addLevelId.value = "";
    preview.value = null;
    mappingOpen.value = true;
  } catch (cause) {
    error.value = failure(cause);
  }
}

async function loadPreview() {
  if (!selected.value) return;
  if (
    selected.value.levels.map((item) => item.levelId).join("|") !==
    levelIds.value.join("|")
  ) {
    message.value = "请先保存手动调整的关卡顺序，再查看发布预检。";
    return;
  }
  try {
    const response = await api.get<PublishPreview>(
      `/admin/chapters/${selected.value.id}/publish-preview`,
    );
    preview.value = response.data;
    message.value = "";
  } catch (cause) {
    message.value = failure(cause);
  }
}

async function appendBySize() {
  if (!selected.value || busy.value) return;
  if (
    selected.value.levels.map((item) => item.levelId).join("|") !==
    levelIds.value.join("|")
  ) {
    message.value = "请先保存手动调整的关卡顺序，再批量加入。";
    return;
  }
  busy.value = true;
  try {
    await api.post(`/admin/chapters/${selected.value.id}/levels/append`, {
      size: batchSize.value,
      count: batchCount.value,
    });
    const detail = await api.get<ChapterDetail>(
      `/admin/chapters/${selected.value.id}`,
    );
    selected.value = detail.data;
    levelIds.value = detail.data.levels.map((item) => item.levelId);
    preview.value = null;
    await searchLevels();
  } catch (cause) {
    message.value = failure(cause);
  } finally {
    busy.value = false;
  }
}

async function searchLevels() {
  try {
    const levels = await api.get<{ items: Level[]; total: number }>(
      "/admin/levels",
      {
        params: {
          page: 1,
          pageSize: 100,
          keyword: levelSearch.value.trim() || undefined,
        },
      },
    );
    availableLevels.value = levels.data.items;
    levelTotal.value = levels.data.total;
    message.value = "";
  } catch (cause) {
    message.value = failure(cause);
  }
}

async function moveChapter(index: number, offset: number) {
  const next = chapters.value.map((chapter) => chapter.id);
  const target = index + offset;
  if (target < 0 || target >= next.length || busy.value) return;
  [next[index], next[target]] = [next[target], next[index]];
  busy.value = true;
  try {
    await api.put("/admin/chapters/order", { chapterIds: next });
    await load();
  } catch (cause) {
    error.value = failure(cause);
  } finally {
    busy.value = false;
  }
}

function addLevel() {
  if (addLevelId.value && !levelIds.value.includes(addLevelId.value))
    levelIds.value.push(addLevelId.value);
  addLevelId.value = "";
}

function move(index: number, offset: number) {
  const target = index + offset;
  if (target < 0 || target >= levelIds.value.length) return;
  [levelIds.value[index], levelIds.value[target]] = [
    levelIds.value[target],
    levelIds.value[index],
  ];
}

async function saveMapping() {
  if (!selected.value || busy.value) return;
  busy.value = true;
  message.value = "";
  try {
    await api.put(`/admin/chapters/${selected.value.id}/levels`, {
      levelIds: levelIds.value,
    });
    mappingOpen.value = false;
    await load();
  } catch (cause) {
    message.value = failure(cause);
  } finally {
    busy.value = false;
  }
}

onMounted(load);
</script>

<template>
  <div class="heading">
    <div>
      <h1>章节草稿</h1>
      <p>调整草稿章节与关卡顺序。正式经典序号和发布流程尚未接入。</p>
    </div>
    <el-button type="primary" @click="openCreate">新建章节</el-button>
  </div>
  <el-alert
    v-if="error"
    :title="error"
    type="error"
    :closable="false"
    class="alert"
  />
  <el-table :data="chapters" border empty-text="暂无章节">
    <el-table-column prop="sortOrder" label="顺序" width="80" />
    <el-table-column prop="name" label="章节名称" min-width="180" />
    <el-table-column prop="status" label="状态" width="100" />
    <el-table-column label="操作" width="300">
      <template #default="scope">
        <el-button
          link
          :disabled="
            busy ||
            chapters.some((item) => item.status !== 'draft') ||
            scope.$index === 0
          "
          @click="moveChapter(scope.$index, -1)"
          >上移</el-button
        >
        <el-button
          link
          :disabled="
            busy ||
            chapters.some((item) => item.status !== 'draft') ||
            scope.$index === chapters.length - 1
          "
          @click="moveChapter(scope.$index, 1)"
          >下移</el-button
        >
        <el-button
          link
          :disabled="scope.row.status !== 'draft'"
          @click="openEdit(scope.row)"
          >编辑</el-button
        >
        <el-button link @click="openMapping(scope.row)">关卡顺序</el-button>
      </template>
    </el-table-column>
  </el-table>

  <el-dialog
    v-model="editorOpen"
    :title="editing ? '编辑章节' : '新建章节'"
    width="min(560px, 94vw)"
  >
    <el-alert
      v-if="message"
      :title="message"
      type="error"
      :closable="false"
      class="alert"
    />
    <el-form label-width="100px" @submit.prevent="saveChapter">
      <el-form-item label="名称"
        ><el-input v-model="form.name" maxlength="80"
      /></el-form-item>
      <el-form-item label="封面地址"
        ><el-input v-model="form.coverUrl" maxlength="500"
      /></el-form-item>
      <el-form-item label="推荐主题"
        ><el-input v-model="form.recommendedThemeId" maxlength="128"
      /></el-form-item>
    </el-form>
    <template #footer>
      <el-button @click="editorOpen = false">取消</el-button>
      <el-button type="primary" :loading="busy" @click="saveChapter"
        >保存草稿</el-button
      >
    </template>
  </el-dialog>

  <el-dialog
    v-model="mappingOpen"
    :title="`${selected?.name || ''} · 关卡顺序`"
    width="min(680px, 94vw)"
  >
    <el-alert
      v-if="message"
      :title="message"
      type="error"
      :closable="false"
      class="alert"
    />
    <p>当前只保存章节内的草稿顺序；正式经典序号待发布时确定。</p>
    <div v-if="selected?.status === 'draft'" class="add-row">
      <el-input
        v-model="levelSearch"
        placeholder="输入关卡 ID 搜索全部关卡"
        maxlength="64"
        clearable
        @keyup.enter="searchLevels"
      />
      <el-button @click="searchLevels">搜索</el-button>
    </div>
    <p v-if="selected?.status === 'draft' && levelTotal > 100">
      找到 {{ levelTotal }} 条，显示前 100 条；输入关卡 ID 可缩小范围。
    </p>
    <div v-if="selected?.status === 'draft'" class="add-row">
      <el-select
        v-model="addLevelId"
        placeholder="选择关卡"
        filterable
        style="width: 340px"
      >
        <el-option
          v-for="level in availableLevels.filter(
            (item) => !levelIds.includes(item.id),
          )"
          :key="level.id"
          :label="`${level.id} · ${level.size}×${level.size}`"
          :value="level.id"
        />
      </el-select>
      <el-button :disabled="!addLevelId" @click="addLevel">添加</el-button>
    </div>
    <div v-if="selected?.status === 'draft'" class="add-row">
      <el-select
        v-model="batchSize"
        style="width: 120px"
        aria-label="批量关卡规格"
      >
        <el-option
          v-for="size in [4, 5, 6, 7, 8, 9, 10]"
          :key="size"
          :label="`${size}×${size}`"
          :value="size"
        />
      </el-select>
      <el-input-number
        v-model="batchCount"
        :min="1"
        :max="100"
        aria-label="批量关卡数量"
      />
      <el-button :loading="busy" @click="appendBySize"
        >按规格加入草稿</el-button
      >
    </div>
    <p>
      批量加入只按规格选择未分配草稿；难度比例与发布质量需在正式发布前校验。
    </p>
    <el-table
      :data="levelIds.map((id, index) => ({ id, index }))"
      border
      empty-text="暂无关卡"
    >
      <el-table-column label="位置" width="80">
        <template #default="scope">{{ scope.row.index + 1 }}</template>
      </el-table-column>
      <el-table-column prop="id" label="关卡 ID" />
      <el-table-column
        v-if="selected?.status === 'draft'"
        label="调整"
        width="180"
      >
        <template #default="scope">
          <el-button
            link
            :disabled="scope.row.index === 0"
            @click="move(scope.row.index, -1)"
            >上移</el-button
          >
          <el-button
            link
            :disabled="scope.row.index === levelIds.length - 1"
            @click="move(scope.row.index, 1)"
            >下移</el-button
          >
          <el-button link @click="levelIds.splice(scope.row.index, 1)"
            >移除</el-button
          >
        </template>
      </el-table-column>
    </el-table>
    <el-button style="margin-top: 12px" @click="loadPreview"
      >查看发布预检</el-button
    >
    <el-alert
      v-if="preview"
      :title="`预检：${preview.count} 关，拟从经典第 ${preview.proposedStartSequence} 关开始；当前不可发布（难度尚未校准）`"
      type="warning"
      :closable="false"
      class="alert"
    />
    <p v-if="preview">
      阻塞项：{{
        preview.blockers.map((code) => blockerLabels[code] || code).join("、")
      }}
    </p>
    <template #footer>
      <el-button @click="mappingOpen = false">关闭</el-button>
      <el-button
        v-if="selected?.status === 'draft'"
        type="primary"
        :loading="busy"
        @click="saveMapping"
        >保存顺序</el-button
      >
    </template>
  </el-dialog>
</template>

<style scoped>
.heading {
  display: flex;
  justify-content: space-between;
  align-items: start;
  gap: 16px;
}
.heading h1 {
  margin-bottom: 4px;
}
.heading p {
  margin-top: 0;
  color: #68746b;
}
.alert {
  margin: 12px 0;
}
.add-row {
  display: flex;
  gap: 8px;
  margin-bottom: 12px;
}
</style>
