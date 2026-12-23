<template>
  <div class="sms-log-page">
    <div class="sms-log-header">
      <h5>{{ helper.t('SMS Logs') }}</h5>
      <button class="btn btn-sm btn-outline-secondary" @click="fetchLogs()">
        <i class='bx bx-refresh' :class="{ 'bx-spin': loading }"></i> {{ helper.t('Refresh') }}
      </button>
    </div>

    <div class="table-container">
      <table class="table sms-log-table">
        <thead>
          <tr>
            <th>#</th>
            <th>{{ helper.t('Numbers') }}</th>
            <th>{{ helper.t('Message') }}</th>
            <th>{{ helper.t('Status') }}</th>
            <th>{{ helper.t('Response') }}</th>
            <th>{{ helper.t('Date') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="loading">
            <td colspan="6" class="text-center">{{ helper.t('Loading...') }}</td>
          </tr>
          <tr v-else-if="!rows.length">
            <td colspan="6" class="text-center">{{ helper.t('No SMS logs found') }}</td>
          </tr>
          <template v-for="(row, index) in rows" :key="row.id">
            <tr class="sms-log-row" @click="toggleExpand(row.id)">
              <td>{{ (page - 1) * limit + index + 1 }}</td>
              <td class="sms-log-numbers">{{ row.numbers }}</td>
              <td class="sms-log-message">{{ row.message }}</td>
              <td>
                <span class="sms-log-status" :class="row.status === 'success' ? 'sms-log-status--success' : 'sms-log-status--failed'">
                  {{ row.status }}
                </span>
              </td>
              <td class="sms-log-response">{{ row.response }}</td>
              <td class="sms-log-date">{{ row.created }}</td>
            </tr>
            <tr v-if="expandedId === row.id" class="sms-log-row-details">
              <td colspan="6">
                <div class="sms-log-detail-block">
                  <strong>{{ helper.t('Request') }}</strong>
                  <pre>{{ formatJson(row.request) }}</pre>
                </div>
                <div class="sms-log-detail-block">
                  <strong>{{ helper.t('Response') }}</strong>
                  <pre>{{ formatJson(row.response) }}</pre>
                </div>
              </td>
            </tr>
          </template>
        </tbody>
      </table>
    </div>

    <div class="sms-log-pagination" v-if="totalPages > 1">
      <button class="btn btn-sm btn-outline-secondary" :disabled="page <= 1" @click="page--">{{ helper.t('Prev') }}</button>
      <span>{{ page }} / {{ totalPages }}</span>
      <button class="btn btn-sm btn-outline-secondary" :disabled="page >= totalPages" @click="page++">{{ helper.t('Next') }}</button>
    </div>
  </div>
</template>

<script setup>
import { ref, inject, onMounted, watch } from 'vue';

const helper = inject('helper');
const http = inject('http');

const rows = ref([]);
const loading = ref(false);
const page = ref(1);
const limit = ref(100);
const total = ref(0);
const totalPages = ref(1);
const expandedId = ref(null);

function toggleExpand(id) {
  expandedId.value = expandedId.value === id ? null : id;
}

function formatJson(value) {
  if (!value) return '';
  try {
    return JSON.stringify(JSON.parse(value), null, 2);
  } catch (e) {
    return value;
  }
}

function fetchLogs() {
  loading.value = true;
  http.get('/sms/logs', { params: { page: page.value, limit: limit.value } })
    .then((res) => {
      rows.value = res.data?.rows || [];
      total.value = res.data?.total || 0;
      totalPages.value = Math.max(1, Math.ceil(total.value / limit.value));
    })
    .catch(() => {
      rows.value = [];
    })
    .finally(() => {
      loading.value = false;
    });
}

watch(page, () => fetchLogs());

onMounted(() => {
  fetchLogs();
});
</script>

<style scoped>
.sms-log-page {
  padding: 20px;
  max-width: 1200px;
  margin: 0 auto;
}

.sms-log-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 14px;
}

.sms-log-table th,
.sms-log-table td {
  vertical-align: top;
  font-size: 13px;
}

.sms-log-numbers {
  max-width: 160px;
  word-break: break-word;
}

.sms-log-message,
.sms-log-response {
  max-width: 320px;
  white-space: normal;
  word-break: break-word;
}

.sms-log-date {
  white-space: nowrap;
}

.sms-log-status {
  display: inline-block;
  padding: 2px 10px;
  border-radius: 20px;
  font-size: 11px;
  font-weight: 600;
  text-transform: capitalize;
}

.sms-log-status--success {
  background: #dcfce7;
  color: #15803d;
}

.sms-log-status--failed {
  background: #fee2e2;
  color: #b91c1c;
}

.sms-log-row {
  cursor: pointer;
}

.sms-log-row:hover {
  background: #f8f9fa;
}

.sms-log-row-details td {
  background: #f8f9fa;
  padding: 10px 16px;
}

.sms-log-detail-block {
  margin-bottom: 10px;
}

.sms-log-detail-block:last-child {
  margin-bottom: 0;
}

.sms-log-detail-block strong {
  display: block;
  font-size: 11px;
  text-transform: uppercase;
  color: #6c757d;
  margin-bottom: 4px;
}

.sms-log-detail-block pre {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 12px;
  background: #fff;
  border: 1px solid #e2e5e9;
  border-radius: 4px;
  padding: 8px 10px;
}

.sms-log-pagination {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  margin: 24px 0;
}
</style>
