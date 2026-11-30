<script setup lang="ts">
import { onMounted, ref, watch } from "vue";
import { api } from "../api";

type User = {
  id: string;
  playerCode: string;
  status: "active" | "disabled";
  createdAt: number;
  hasWechat: boolean;
  completedLevels: number;
  recordCount: number;
};
type RecordItem = {
  id: string;
  mode: string;
  levelId: string;
  stars: number;
  durationSeconds: number;
  errorCount: number;
  completedAt: number;
};
type Detail = User & {
  assets: { coins: number; energy: number; hints: number } | null;
  activeSaves: number;
  records: {
    items: RecordItem[];
    total: number;
    page: number;
    pageSize: number;
  };
};

const keyword = ref("");
const status = ref("");
const page = ref(1);
const total = ref(0);
const loading = ref(false);
const error = ref("");
const users = ref<User[]>([]);
const detail = ref<Detail | null>(null);
const detailOpen = ref(false);
const recordPage = ref(1);

async function load() {
  loading.value = true;
  try {
    const response = await api.get<{ items: User[]; total: number }>(
      "/admin/users",
      {
        params: {
          keyword: keyword.value.trim() || undefined,
          status: status.value || undefined,
          page: page.value,
          pageSize: 20,
        },
      },
    );
    users.value = response.data.items;
    total.value = response.data.total;
    error.value = "";
  } catch {
    error.value = "用户列表加载失败，请检查服务状态。";
  } finally {
    loading.value = false;
  }
}

function search() {
  if (page.value === 1) void load();
  else page.value = 1;
}

async function loadDetail(user: User) {
  try {
    detail.value = (
      await api.get<Detail>(`/admin/users/${user.id}`, {
        params: { page: recordPage.value, pageSize: 20 },
      })
    ).data;
    detailOpen.value = true;
    error.value = "";
  } catch {
    error.value = "用户详情加载失败。";
  }
}

watch(page, load);
watch(recordPage, () => {
  if (detail.value) void loadDetail(detail.value);
});
onMounted(load);
</script>

<template>
  <div class="heading">
    <div>
      <h1>用户查询</h1>
      <p>查看身份、成绩、存档和资产摘要。微信登录与用户管理操作尚未接入。</p>
    </div>
  </div>
  <el-alert
    v-if="error"
    :title="error"
    type="error"
    :closable="false"
    class="alert"
  />
  <div class="filters">
    <el-input
      v-model="keyword"
      placeholder="玩家编号或用户 ID"
      clearable
      maxlength="64"
      @keyup.enter="search"
    />
    <el-select
      v-model="status"
      placeholder="全部状态"
      style="width: 150px"
      @change="search"
    >
      <el-option label="全部状态" value="" /><el-option
        label="正常"
        value="active"
      /><el-option label="已禁用" value="disabled" />
    </el-select>
    <el-button type="primary" @click="search">查询</el-button>
  </div>
  <el-table :data="users" :loading="loading" border empty-text="暂无用户">
    <el-table-column prop="playerCode" label="玩家编号" min-width="150" />
    <el-table-column prop="status" label="状态" width="100" />
    <el-table-column label="微信身份" width="110"
      ><template #default="scope">{{
        scope.row.hasWechat ? "已绑定" : "未绑定"
      }}</template></el-table-column
    >
    <el-table-column prop="completedLevels" label="完成谜题" width="110" />
    <el-table-column prop="recordCount" label="通关记录" width="110" />
    <el-table-column label="创建时间" width="190"
      ><template #default="scope">{{
        new Date(scope.row.createdAt).toLocaleString()
      }}</template></el-table-column
    >
    <el-table-column label="操作" width="100"
      ><template #default="scope"
        ><el-button
          link
          @click="
            recordPage = 1;
            loadDetail(scope.row);
          "
          >详情</el-button
        ></template
      ></el-table-column
    >
  </el-table>
  <el-pagination
    v-model:current-page="page"
    :total="total"
    :page-size="20"
    layout="prev, pager, next, total"
    class="pagination"
  />

  <el-dialog
    v-model="detailOpen"
    :title="`玩家 ${detail?.playerCode || ''}`"
    width="min(800px, 94vw)"
  >
    <template v-if="detail">
      <p>
        状态：{{ detail.status }} · 微信：{{
          detail.hasWechat ? "已绑定" : "未绑定"
        }}
        · 已完成谜题：{{ detail.completedLevels }} · 活跃存档：{{
          detail.activeSaves
        }}
      </p>
      <p>
        资产：{{
          detail.assets
            ? `金币 ${detail.assets.coins} / 体力 ${detail.assets.energy} / 提示 ${detail.assets.hints}`
            : "暂无资产记录"
        }}
      </p>
      <h3>通关记录</h3>
      <el-table :data="detail.records.items" border empty-text="暂无通关记录">
        <el-table-column prop="mode" label="模式" width="90" /><el-table-column
          prop="levelId"
          label="关卡 ID"
          min-width="180"
        />
        <el-table-column prop="stars" label="星级" width="75" /><el-table-column
          prop="durationSeconds"
          label="秒数"
          width="85"
        /><el-table-column prop="errorCount" label="错误" width="75" />
        <el-table-column label="完成时间" width="185"
          ><template #default="scope">{{
            new Date(scope.row.completedAt).toLocaleString()
          }}</template></el-table-column
        >
      </el-table>
      <el-pagination
        v-model:current-page="recordPage"
        :total="detail.records.total"
        :page-size="20"
        layout="prev, pager, next, total"
        class="pagination"
      />
    </template>
  </el-dialog>
</template>

<style scoped>
.heading {
  display: flex;
  justify-content: space-between;
  align-items: start;
}
.heading h1 {
  margin-bottom: 4px;
}
.heading p {
  margin-top: 0;
  color: #68746b;
}
.filters {
  display: flex;
  gap: 8px;
  margin: 16px 0;
  max-width: 600px;
}
.alert {
  margin: 12px 0;
}
.pagination {
  margin-top: 16px;
  justify-content: flex-end;
}
</style>
