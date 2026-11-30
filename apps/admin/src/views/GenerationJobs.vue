<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from "vue";
import { api } from "../api";

type Template = { id: string; name: string; version: number; status: string };
type Job = {
  id: string;
  templateId: string;
  templateVersion: number;
  config: { size: number; targetDifficulty: number };
  status: string;
  maxAttempts: number;
  attempted: number;
  accepted: number;
  rejectedMultiple: number;
  rejectedNoSolution: number;
  rejectedDuplicate: number;
  rejectedBudget: number;
  stopReason: string | null;
  failureReason: string | null;
  createdAt: number;
};
type Action = "pause" | "resume" | "cancel" | "retry";
const jobs = ref<Job[]>([]);
const templates = ref<Template[]>([]);
const total = ref(0);
const page = ref(1);
const templateId = ref("");
const maxAttempts = ref(100);
const loading = ref(false);
const busy = ref(false);
const error = ref("");
let refreshTimer: ReturnType<typeof setInterval> | undefined;

function errorMessage(cause: unknown) {
  const response = cause as { response?: { data?: { code?: string } } };
  return response.response?.data?.code === "INVALID_JOB_TRANSITION"
    ? "任务状态已变化，列表将刷新。"
    : "操作失败，请检查服务状态后重试。";
}

async function load(silent = false) {
  if (!silent) loading.value = true;
  try {
    const response = await api.get<{ items: Job[]; total: number }>(
      "/admin/generation-jobs",
      { params: { page: page.value, pageSize: 20 } },
    );
    jobs.value = response.data.items;
    total.value = response.data.total;
    error.value = "";
  } catch (cause) {
    error.value = errorMessage(cause);
  } finally {
    loading.value = false;
  }
}

async function loadTemplates() {
  try {
    const response = await api.get<{ items: Template[] }>(
      "/admin/level-templates",
      { params: { page: 1, pageSize: 100 } },
    );
    templates.value = response.data.items.filter(
      (item) => item.status !== "archived",
    );
  } catch (cause) {
    error.value = errorMessage(cause);
  }
}

async function createJob() {
  if (busy.value) return;
  if (!templateId.value) {
    error.value = "请先选择模板。";
    return;
  }
  busy.value = true;
  try {
    await api.post("/admin/generation-jobs", {
      templateId: templateId.value,
      maxAttempts: maxAttempts.value,
    });
    page.value = 1;
    await load();
  } catch (cause) {
    error.value = errorMessage(cause);
  } finally {
    busy.value = false;
  }
}

async function act(job: Job, action: Action) {
  if (busy.value) return;
  busy.value = true;
  try {
    await api.post(`/admin/generation-jobs/${job.id}/actions`, { action });
    await load();
  } catch (cause) {
    error.value = errorMessage(cause);
    await load(true);
  } finally {
    busy.value = false;
  }
}

const statusText: Record<string, string> = {
  queued: "排队中",
  running: "运行中",
  paused: "已暂停",
  cancelled: "已取消",
  completed: "已完成",
  failed: "失败",
};

watch(page, () => void load());
onMounted(() => {
  void load();
  void loadTemplates();
  refreshTimer = setInterval(() => {
    if (globalThis.document.visibilityState === "visible" && !busy.value)
      void load(true);
  }, 3000);
});
onUnmounted(() => {
  if (refreshTimer) clearInterval(refreshTimer);
});
</script>

<template>
  <div class="heading">
    <div>
      <h1>生成任务</h1>
      <p>
        当前只统计初步唯一解候选；正式难度尚未校准，候选不会进入可发布关卡库。
      </p>
    </div>
    <el-button @click="load()">刷新</el-button>
  </div>
  <el-alert
    v-if="error"
    :title="error"
    type="error"
    :closable="false"
    class="alert"
  />
  <el-form inline @submit.prevent="createJob">
    <el-form-item label="模板">
      <el-select
        v-model="templateId"
        placeholder="选择模板"
        style="width: 240px"
      >
        <el-option
          v-for="item in templates"
          :key="item.id"
          :label="`${item.name} · v${item.version}`"
          :value="item.id"
        />
      </el-select>
    </el-form-item>
    <el-form-item label="尝试次数">
      <el-input-number v-model="maxAttempts" :min="1" :max="100000" />
    </el-form-item>
    <el-form-item>
      <el-button type="primary" :loading="busy" @click="createJob"
        >创建任务</el-button
      >
    </el-form-item>
  </el-form>
  <el-table :data="jobs" border :empty-text="loading ? '加载中' : '暂无任务'">
    <el-table-column prop="id" label="任务 ID" min-width="210" />
    <el-table-column label="状态" width="90">
      <template #default="scope">{{
        statusText[scope.row.status] || scope.row.status
      }}</template>
    </el-table-column>
    <el-table-column label="模板版本" width="100">
      <template #default="scope">v{{ scope.row.templateVersion }}</template>
    </el-table-column>
    <el-table-column label="进度" min-width="130">
      <template #default="scope"
        >{{ scope.row.attempted }}/{{ scope.row.maxAttempts }}</template
      >
    </el-table-column>
    <el-table-column prop="accepted" label="初步候选" width="100" />
    <el-table-column label="拒绝分类" min-width="165">
      <template #default="scope">
        <span class="metric-row"
          >多解 {{ scope.row.rejectedMultiple }} · 无解
          {{ scope.row.rejectedNoSolution }}</span
        >
        <span class="metric-row"
          >重复 {{ scope.row.rejectedDuplicate }} · 预算
          {{ scope.row.rejectedBudget }}</span
        >
      </template>
    </el-table-column>
    <el-table-column label="原因" min-width="160">
      <template #default="scope">{{
        scope.row.failureReason || scope.row.stopReason || "—"
      }}</template>
    </el-table-column>
    <el-table-column label="操作" width="170">
      <template #default="scope">
        <el-button
          v-if="['queued', 'running'].includes(scope.row.status)"
          link
          :disabled="busy"
          @click="act(scope.row, 'pause')"
          >暂停</el-button
        >
        <el-button
          v-if="scope.row.status === 'paused'"
          link
          :disabled="busy"
          @click="act(scope.row, 'resume')"
          >恢复</el-button
        >
        <el-button
          v-if="['queued', 'running', 'paused'].includes(scope.row.status)"
          link
          :disabled="busy"
          @click="act(scope.row, 'cancel')"
          >取消</el-button
        >
        <el-button
          v-if="scope.row.status === 'failed'"
          link
          :disabled="busy"
          @click="act(scope.row, 'retry')"
          >重试</el-button
        >
      </template>
    </el-table-column>
  </el-table>
  <el-pagination
    v-model:current-page="page"
    :total="total"
    :page-size="20"
    layout="total, prev, pager, next"
    class="pagination"
  />
</template>

<style scoped>
.heading {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  align-items: start;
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
.pagination {
  margin-top: 16px;
}
.metric-row {
  display: block;
}
</style>
