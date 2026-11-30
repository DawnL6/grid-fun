<script setup lang="ts">
import { ref, watch, onMounted } from "vue";
import { api } from "../api";
const keyword = ref("");
const status = ref("");
const size = ref<number | undefined>();
const page = ref(1);
const loading = ref(false);
const error = ref("");
const total = ref(0);
type Level = { id: string; size: number; status: string; createdAt: number };
type Detail = Level & {
  locked: boolean;
  regions: number[][];
  starRules: Record<string, unknown>;
  ruleVersion: number;
};
type Preview = {
  solution: { row: number; column: number }[];
  difficulty: {
    solutionCount: number | null;
    exhaustive: boolean;
    deductions: unknown[];
    solvedBySingles: boolean;
    stalled: boolean;
    level: null;
  };
};
const items = ref<Level[]>([]);
const detail = ref<Detail | null>(null);
const detailOpen = ref(false);
const preview = ref<Preview | null>(null);
const previewLoading = ref(false);
const playMode = ref(false);
const playLoading = ref(false);
const trialPositions = ref<{ row: number; column: number }[]>([]);
const playResult = ref<{
  complete: boolean;
  placed: number;
  required: number;
  conflicts: { first: number; second: number; rules: string[] }[];
} | null>(null);
const createOpen = ref(false);
const saving = ref(false);
const formError = ref("");
const regionText = ref("");
const durationSeconds = ref(120);
const errorLimit = ref(2);
const transferOpen = ref(false);
const transferText = ref("");
const transferring = ref(false);
const transferMessage = ref("");
async function load() {
  loading.value = true;
  error.value = "";
  try {
    const response = await api.get<{ items: Level[]; total: number }>(
      "/admin/levels",
      {
        params: {
          keyword: keyword.value || undefined,
          status: status.value || undefined,
          size: size.value,
          page: page.value,
          pageSize: 20,
        },
      },
    );
    items.value = response.data.items;
    total.value = response.data.total;
  } catch {
    error.value = "关卡列表加载失败，请稍后重试。";
  } finally {
    loading.value = false;
  }
}
function search() {
  if (page.value === 1) void load();
  else page.value = 1;
}
watch(page, load);
onMounted(load);
async function showDetail(item: Level) {
  error.value = "";
  preview.value = null;
  playMode.value = false;
  trialPositions.value = [];
  playResult.value = null;
  try {
    detail.value = (await api.get<Detail>(`/admin/levels/${item.id}`)).data;
    detailOpen.value = true;
  } catch {
    error.value = "关卡详情加载失败。";
  }
}
async function showPreview() {
  if (!detail.value || previewLoading.value) return;
  previewLoading.value = true;
  try {
    preview.value = (
      await api.get<Preview>(`/admin/levels/${detail.value.id}/preview`)
    ).data;
  } catch {
    error.value = "答案预览加载失败。";
  } finally {
    previewLoading.value = false;
  }
}
function isAnswer(row: number, column: number) {
  return (
    !playMode.value &&
    preview.value?.solution.some(
      (position) => position.row === row && position.column === column,
    )
  );
}
function isTrial(row: number, column: number) {
  return trialPositions.value.some(
    (position) => position.row === row && position.column === column,
  );
}
function isConflict(row: number, column: number) {
  const index = trialPositions.value.findIndex(
    (position) => position.row === row && position.column === column,
  );
  return (
    index >= 0 &&
    !!playResult.value?.conflicts.some(
      (conflict) => conflict.first === index || conflict.second === index,
    )
  );
}
function toggleTrial(row: number, column: number) {
  if (!playMode.value) return;
  const index = trialPositions.value.findIndex(
    (position) => position.row === row && position.column === column,
  );
  if (index >= 0) trialPositions.value.splice(index, 1);
  else trialPositions.value.push({ row, column });
  playResult.value = null;
}
function startTrial() {
  playMode.value = true;
  preview.value = null;
  trialPositions.value = [];
  playResult.value = null;
}
async function checkTrial() {
  if (!detail.value || playLoading.value) return;
  playLoading.value = true;
  try {
    playResult.value = (
      await api.post<typeof playResult.value>(
        `/admin/levels/${detail.value.id}/play-check`,
        {
          positions: trialPositions.value,
        },
      )
    ).data;
  } catch {
    error.value = "试玩检查失败。";
  } finally {
    playLoading.value = false;
  }
}
function openCreate() {
  regionText.value = "";
  durationSeconds.value = 120;
  errorLimit.value = 2;
  formError.value = "";
  createOpen.value = true;
}
function parseRegions(): number[][] | null {
  try {
    const value: unknown = JSON.parse(regionText.value);
    if (!Array.isArray(value) || value.length < 4 || value.length > 10)
      return null;
    const n = value.length;
    if (
      !value.every(
        (row) =>
          Array.isArray(row) &&
          row.length === n &&
          row.every((cell) => Number.isInteger(cell) && cell >= 0 && cell < n),
      )
    )
      return null;
    return value as number[][];
  } catch {
    return null;
  }
}
async function createDraft() {
  if (saving.value) return;
  const regions = parseRegions();
  if (!regions) {
    formError.value =
      "区域矩阵须为 4–10 阶方形 JSON 数组，编号从 0 到尺寸减一。";
    return;
  }
  saving.value = true;
  formError.value = "";
  try {
    const response = await api.post<{ id: string }>("/admin/levels", {
      regions,
      starRules: {
        maxStars: 3,
        ruleVersion: 1,
        starRules: [
          { type: "completion", stars: 1 },
          {
            type: "duration",
            operator: "lte",
            value: durationSeconds.value,
            stars: 1,
          },
          {
            type: "errorCount",
            operator: "lte",
            value: errorLimit.value,
            stars: 1,
          },
        ],
      },
    });
    createOpen.value = false;
    page.value = 1;
    await load();
    await showDetail({ id: response.data.id } as Level);
  } catch (cause) {
    const failure = cause as {
      response?: { data?: { code?: string; message?: string } };
    };
    const code = failure.response?.data?.code;
    formError.value =
      code === "DUPLICATE_LEVEL"
        ? "已有等价关卡，不能重复创建。"
        : code === "NOT_UNIQUE"
          ? "该区域矩阵没有唯一解，请调整后重试。"
          : code === "VALIDATION_INCOMPLETE"
            ? "唯一解校验超时或超出预算，请调整矩阵后重试。"
            : code === "INVALID_LEVEL"
              ? "区域连通性或星级规则不合法。"
              : `创建失败：${failure.response?.data?.message || "请检查矩阵和规则"}`;
  } finally {
    saving.value = false;
  }
}
async function exportPage() {
  if (!items.value.length || transferring.value) return;
  transferring.value = true;
  error.value = "";
  try {
    const response = await api.post("/admin/levels/export", {
      ids: items.value.map((item) => item.id),
    });
    const blob = new globalThis.Blob([JSON.stringify(response.data, null, 2)], {
      type: "application/json",
    });
    const url = globalThis.URL.createObjectURL(blob);
    const link = globalThis.document.createElement("a");
    link.href = url;
    link.download = `gridfun-levels-page-${page.value}.json`;
    globalThis.document.body.appendChild(link);
    link.click();
    link.remove();
    globalThis.setTimeout(() => globalThis.URL.revokeObjectURL(url), 1000);
  } catch {
    error.value = "导出失败，请稍后重试。";
  } finally {
    transferring.value = false;
  }
}
async function importJson() {
  if (transferring.value) return;
  let document: unknown;
  try {
    document = JSON.parse(transferText.value);
  } catch {
    transferMessage.value = "JSON 格式不正确。";
    return;
  }
  transferring.value = true;
  transferMessage.value = "";
  try {
    const response = await api.post<{ created: { id: string }[] }>(
      "/admin/levels/import",
      document,
      { timeout: 35000 },
    );
    transferMessage.value = `已导入 ${response.data.created.length} 道草稿关卡。`;
    transferText.value = "";
    page.value = 1;
    await load();
  } catch (cause) {
    const failure = cause as { response?: { data?: { message?: string } } };
    transferMessage.value =
      failure.response?.data?.message || "导入失败，请检查内容。";
  } finally {
    transferring.value = false;
  }
}
</script>
<template>
  <div class="heading">
    <h1>关卡资源库</h1>
    <div class="heading-actions">
      <el-button :disabled="!items.length || transferring" @click="exportPage"
        >导出本页 JSON</el-button
      >
      <el-button @click="transferOpen = true">导入 JSON</el-button>
      <el-button type="primary" @click="openCreate">手动创建草稿</el-button>
    </div>
  </div>
  <el-form inline>
    <el-form-item label="关键词"
      ><el-input v-model="keyword" placeholder="关卡 ID 或名称"
    /></el-form-item>
    <el-form-item label="尺寸">
      <el-select
        v-model="size"
        placeholder="全部"
        clearable
        style="width: 110px"
      >
        <el-option
          v-for="n in 7"
          :key="n"
          :label="`${n + 3}×${n + 3}`"
          :value="n + 3"
        />
      </el-select>
    </el-form-item>
    <el-form-item label="状态"
      ><el-select
        v-model="status"
        placeholder="全部"
        clearable
        style="width: 120px"
        ><el-option label="草稿" value="draft" /><el-option
          label="已发布"
          value="published" /><el-option
          label="已下架"
          value="offline" /></el-select
    ></el-form-item>
    <el-form-item><el-button @click="search">搜索</el-button></el-form-item>
  </el-form>
  <el-alert
    v-if="error"
    :title="error"
    type="error"
    :closable="false"
    style="margin-bottom: 12px"
  />
  <el-table :data="items" border :empty-text="loading ? '加载中' : '暂无关卡'">
    <el-table-column prop="id" label="关卡 ID" /><el-table-column
      prop="size"
      label="尺寸"
    /><el-table-column prop="status" label="状态" />
    <el-table-column label="操作" width="90">
      <template #default="scope"
        ><el-button link @click="showDetail(scope.row)"
          >详情</el-button
        ></template
      >
    </el-table-column>
  </el-table>
  <el-pagination
    v-model:current-page="page"
    :total="total"
    :page-size="20"
    layout="total, prev, pager, next"
    style="margin-top: 16px"
  />
  <el-dialog v-model="detailOpen" title="关卡详情" width="min(680px, 94vw)">
    <template v-if="detail">
      <el-alert v-if="error" :title="error" type="error" :closable="false" />
      <p>
        ID：{{ detail.id }} · {{ detail.size }}×{{ detail.size }} ·
        {{ detail.status }}
      </p>
      <p>
        规则版本：{{ detail.ruleVersion }} ·
        {{ detail.locked ? "已锁定" : "未锁定" }}
      </p>
      <h3>区域分布</h3>
      <div
        class="region-grid"
        :style="{ gridTemplateColumns: `repeat(${detail.size}, 1fr)` }"
      >
        <template v-for="(row, r) in detail.regions" :key="r">
          <button
            v-for="(cell, c) in row"
            :key="`${r}-${c}`"
            type="button"
            class="region-cell"
            :class="{
              answer: isAnswer(r, c),
              trial: isTrial(r, c) && playMode,
              conflict: isConflict(r, c),
              interactive: playMode,
            }"
            :style="{ background: `hsl(${(cell * 47) % 360} 40% 83%)` }"
            :aria-label="`第${r + 1}行第${c + 1}列${isTrial(r, c) ? '已放星' : ''}`"
            @click="toggleTrial(r, c)"
          >
            {{ (isTrial(r, c) && playMode) || isAnswer(r, c) ? "★" : cell }}
          </button>
        </template>
      </div>
      <div class="preview-actions">
        <el-button v-if="!playMode" @click="startTrial">开始试玩</el-button>
        <el-button v-if="playMode" :loading="playLoading" @click="checkTrial"
          >检查当前棋盘</el-button
        >
        <el-button v-if="playMode" @click="playMode = false"
          >结束试玩</el-button
        >
        <el-button
          v-if="!preview && !playMode"
          :loading="previewLoading"
          @click="showPreview"
          >显示答案与推理报告</el-button
        >
      </div>
      <p v-if="playMode" class="hint">
        点击格子放置或移除星位。试玩不会保存成绩。
      </p>
      <p v-if="playMode && playResult" class="hint">
        已放 {{ playResult.placed }}/{{ playResult.required }} 颗；
        {{
          playResult.complete
            ? "符合全部规则，通关"
            : playResult.conflicts.length
              ? `发现 ${playResult.conflicts.length} 处冲突`
              : "尚未完成"
        }}。
      </p>
      <p v-if="preview" class="hint">
        唯一解：{{ preview.difficulty.solutionCount === 1 ? "是" : "待核对" }}；
        基础推理步骤：{{ preview.difficulty.deductions.length }}；
        {{
          preview.difficulty.solvedBySingles
            ? "单候选推理可解"
            : "单候选推理未解出"
        }}。 正式五级难度尚未评级。
      </p>
      <h3>星级规则</h3>
      <pre>{{ JSON.stringify(detail.starRules, null, 2) }}</pre>
      <p class="hint">
        答案仅在管理员主动请求预览时加载；试玩与发布校验尚未实现。
      </p>
    </template>
  </el-dialog>
  <el-dialog
    v-model="transferOpen"
    title="导入关卡 JSON"
    width="min(720px, 94vw)"
  >
    <p>
      粘贴格有趣导出文件的内容。全部关卡会重新校验；任一题失败则整批不写入。
    </p>
    <el-alert
      v-if="transferMessage"
      :title="transferMessage"
      type="info"
      :closable="false"
    />
    <el-input
      v-model="transferText"
      type="textarea"
      :rows="14"
      placeholder="粘贴导出的 JSON 内容"
    />
    <template #footer>
      <el-button @click="transferOpen = false">关闭</el-button>
      <el-button type="primary" :loading="transferring" @click="importJson"
        >验证并导入草稿</el-button
      >
    </template>
  </el-dialog>
  <el-dialog
    v-model="createOpen"
    title="手动创建关卡草稿"
    width="min(680px, 94vw)"
  >
    <p>粘贴区域编号矩阵。服务端会验证区域连通、唯一解、规则和重复关卡。</p>
    <el-alert
      v-if="formError"
      :title="formError"
      type="error"
      :closable="false"
    />
    <el-form label-width="130px" @submit.prevent="createDraft">
      <el-form-item label="区域矩阵 JSON">
        <el-input
          v-model="regionText"
          type="textarea"
          :rows="9"
          placeholder="[[0,1,1,3],[0,1,3,3],[1,1,1,3],[2,2,3,3]]"
        />
      </el-form-item>
      <el-form-item label="两星用时（秒）"
        ><el-input-number v-model="durationSeconds" :min="1" :max="86400"
      /></el-form-item>
      <el-form-item label="三星错误上限"
        ><el-input-number v-model="errorLimit" :min="0" :max="1000"
      /></el-form-item>
    </el-form>
    <template #footer>
      <el-button @click="createOpen = false">取消</el-button>
      <el-button type="primary" :loading="saving" @click="createDraft"
        >验证并保存草稿</el-button
      >
    </template>
  </el-dialog>
</template>
<style scoped>
.heading {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
}
.heading-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.region-grid {
  display: grid;
  gap: 3px;
  width: min(100%, 420px);
}
.region-cell {
  display: grid;
  place-items: center;
  aspect-ratio: 1;
  border: 1px solid #a2aca2;
  cursor: default;
}
.region-cell.interactive {
  cursor: pointer;
}
.region-cell.answer {
  font-weight: 700;
  color: #243b2a;
}
.region-cell.trial {
  font-weight: 700;
  color: #1d3925;
  outline: 2px solid #1d3925;
}
.region-cell.conflict {
  outline: 3px solid #cf3535;
}
.preview-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 16px;
}
pre {
  overflow: auto;
  padding: 12px;
  background: #f4f6f4;
}
.hint {
  color: #68746b;
}
</style>
