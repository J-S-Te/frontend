<script setup>
import { onMounted, ref } from 'vue'
import PaginationBar from '@/modules/shared/components/PaginationBar.vue'
import { formatUserError } from '../../shared/utils/userError.js'
import { formatBusinessDateTime } from '../../shared/utils/businessTime.js'
import {
  getHistoricalImportBatch,
  listHistoricalImportBatches,
  revertHistoricalImportBatch,
} from '@/modules/project_management/api/projectManagement'

const emit = defineEmits(['close', 'reverted', 'busy'])
const batches = ref([])
const batchPage = ref(1)
const batchPageSize = 20
const batchTotal = ref(0)
const loading = ref(false)
const error = ref('')
const notice = ref('')
const expandedID = ref('')
const detail = ref(null)
const detailLoading = ref(false)
const detailError = ref('')
const revertingID = ref('')

// 用途：设置正在撤销的批次并同步父页面的在途标记，使 Esc 在撤销请求期间不会卸载对话框。
// 参数：batchID 为正在撤销的批次号，空串表示撤销结束。
// 返回值：无；状态未变化时不重复上报。
function setReverting(batchID) {
  const next = batchID || ''
  if (revertingID.value === next) return
  revertingID.value = next
  emit('busy', Boolean(next))
}

// 档位与批次状态只做展示映射；未知值原样显示，避免把新状态误标成成功。
const modeLabels = Object.freeze({ ARCHIVED: '已完结', TAKEOVER: '进行中', TERMINATED: '已终止', DISPLAY_ONLY: '仅展示' })
const statusLabels = Object.freeze({ COMMITTED: '已导入', REVERTED: '已撤销' })

function modeLabel(value) {
  return modeLabels[value] || value || '—'
}

function statusLabel(value) {
  return statusLabels[value] || value || '—'
}

function displayTime(value) {
  return value ? formatBusinessDateTime(value) || '—' : '—'
}

// 用途：读取批次摘要列表（分页），失败保留可重试的可读原因。
// 参数：page 为要读取的页码，缺省为当前页。
// 返回值：异步完成；失败不清空已成功读取的批次；撤销后当前页空了会自动回退一页。
async function loadBatches(page = batchPage.value) {
  if (loading.value) return
  loading.value = true
  error.value = ''
  try {
    const value = await listHistoricalImportBatches({ page, pageSize: batchPageSize })
    if (!value || !Array.isArray(value.items)) throw new Error('批次列表响应异常，请刷新后重试。')
    batches.value = value.items
    batchTotal.value = Number(value.total) || 0
    batchPage.value = Number(value.page) || page
    if (!batches.value.length && batchPage.value > 1) {
      loading.value = false
      await loadBatches(batchPage.value - 1)
      return
    }
  } catch (failure) {
    error.value = formatUserError(failure, { fallback: '导入批次读取失败，请重试。' })
  } finally {
    loading.value = false
  }
}

// 用途：切换批次列表页码。
// 参数：next 为目标页码。
// 返回值：异步完成；加载中忽略重复翻页。
async function changeBatchPage(next) {
  if (loading.value || next === batchPage.value) return
  await loadBatches(next)
}

// 用途：展开或收起批次详情；展开时按批次号读取项目映射。
// 参数：batchID 为批次号。
// 返回值：异步完成；迟到的旧批次响应不会覆盖当前展开项。
async function toggleDetail(batchID) {
  if (!batchID || revertingID.value) return
  if (expandedID.value === batchID) {
    expandedID.value = ''
    detail.value = null
    detailError.value = ''
    return
  }
  expandedID.value = batchID
  detail.value = null
  detailError.value = ''
  detailLoading.value = true
  try {
    const value = await getHistoricalImportBatch(batchID)
    if (expandedID.value !== batchID) return
    detail.value = value && typeof value === 'object' ? value : null
  } catch (failure) {
    if (expandedID.value === batchID) {
      detailError.value = formatUserError(failure, { fallback: '批次详情读取失败，请重试。' })
    }
  } finally {
    if (expandedID.value === batchID) detailLoading.value = false
  }
}

// 用途：撤销批次前向用户二次确认，撤销会删除该批次导入的项目与服务项。
// 参数：batch 为当前批次摘要。
// 返回值：用户确认时返回 true；缺少确认能力时按拒绝处理。
function confirmRevert(batch) {
  if (typeof window === 'undefined' || typeof window.confirm !== 'function') return false
  const projects = Number(batch?.imported_projects ?? batch?.total_projects ?? 0)
  return window.confirm(`确认撤销批次 ${batch.id}？将删除该批次导入的 ${projects} 个历史项目及其服务项；项目已有后续业务记录时服务端会拒绝撤销。`)
}

// 用途：撤销已导入批次，成功后刷新列表并通知父页面刷新工作区。
// 参数：batch 为当前批次摘要。
// 返回值：异步完成；失败用可读原因提示，不隐藏批次状态。
async function revert(batch) {
  if (!batch?.id || revertingID.value) return
  if (!confirmRevert(batch)) return
  setReverting(batch.id)
  error.value = ''
  notice.value = ''
  try {
    const result = await revertHistoricalImportBatch(batch.id)
    notice.value = `批次 ${batch.id} 已撤销：项目 ${Number(result?.reverted_projects) || 0} 个、服务项 ${Number(result?.reverted_items) || 0} 条。`
    if (expandedID.value === batch.id) {
      expandedID.value = ''
      detail.value = null
      detailError.value = ''
    }
    emit('reverted', result)
    await loadBatches()
  } catch (failure) {
    error.value = formatUserError(failure, { fallback: '撤销导入批次失败，请刷新核对批次状态后重试。' })
  } finally {
    setReverting('')
  }
}

onMounted(loadBatches)
</script>

<template>
  <div class="pm-overlay" @click.self="!revertingID && emit('close')">
    <section class="pm-dialog pm-dialog-wide" role="dialog" aria-modal="true" aria-label="历史导入批次管理">
      <header>
        <div>
          <span>历史项目</span>
          <h2>导入批次</h2>
          <small class="pm-dialog-sub">查看历史导入批次与项目映射；撤销会删除该批次导入的项目与服务项，已有后续业务记录的批次不允许撤销。</small>
        </div>
        <button type="button" class="pm-button" :disabled="Boolean(revertingID)" @click="emit('close')">关闭</button>
      </header>
      <div class="pm-dialog-body">
        <p v-if="notice" role="status" class="pm-batch-notice">{{ notice }}</p>
        <p v-if="error" role="alert" class="pm-inline-alert danger">{{ error }}</p>
        <p v-if="loading && !batches.length" role="status">正在读取导入批次…</p>
        <p v-else-if="!batches.length" class="pm-empty-mini">暂无历史导入批次。</p>
        <div v-else class="pm-table-scroll">
          <table class="pm-table">
            <thead>
              <tr>
                <th scope="col">批次号</th>
                <th scope="col">档位</th>
                <th scope="col" class="num">项目数</th>
                <th scope="col" class="num">服务项数</th>
                <th scope="col">状态</th>
                <th scope="col">创建时间</th>
                <th scope="col">操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="batch in batches" :key="batch.id">
                <td class="mono"><b>{{ batch.id }}</b><small v-if="batch.source_name" class="pm-cell-sub">{{ batch.source_name }}</small></td>
                <td>{{ modeLabel(batch.mode) }}</td>
                <td class="num">{{ batch.total_projects ?? 0 }}</td>
                <td class="num">{{ batch.total_items ?? 0 }}</td>
                <td><span class="pm-badge" :class="batch.status === 'COMMITTED' ? 'green' : 'neutral'">{{ statusLabel(batch.status) }}</span></td>
                <td>{{ displayTime(batch.created_at) }}</td>
                <td class="pm-col-actions">
                  <button type="button" class="pm-link" :disabled="Boolean(revertingID)" @click="toggleDetail(batch.id)">{{ expandedID === batch.id ? '收起' : '查看' }}</button>
                  <button v-if="batch.status === 'COMMITTED'" type="button" class="pm-link danger" :disabled="Boolean(revertingID)" @click="revert(batch)">{{ revertingID === batch.id ? '撤销中…' : '撤销' }}</button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <footer v-if="batchTotal > batchPageSize" class="pm-table-footer">
          <PaginationBar label="历史导入批次分页" :page="batchPage" :total="batchTotal" :page-size="batchPageSize" :loading="loading" @change="changeBatchPage" />
        </footer>
        <section v-if="expandedID" class="pm-panel pm-batch-detail" aria-live="polite">
          <header>
            <div>
              <p class="pm-panel-kicker">批次详情</p>
              <h2>批次 {{ expandedID }} · 项目映射</h2>
              <small v-if="detail?.batch" class="pm-cell-sub">已导入 {{ detail.batch.imported_projects ?? 0 }} / {{ detail.batch.total_projects ?? 0 }} 个项目 · 共 {{ detail.batch.total_items ?? 0 }} 条服务项</small>
            </div>
            <button type="button" class="pm-button" :disabled="Boolean(revertingID)" @click="toggleDetail(expandedID)">收起详情</button>
          </header>
          <p v-if="detailLoading" role="status" class="pm-batch-detail-state">正在读取批次详情…</p>
          <p v-else-if="detailError" role="alert" class="pm-batch-detail-state pm-text-danger">{{ detailError }}</p>
          <div v-else-if="detail?.items?.length" class="pm-table-scroll">
            <table class="pm-table">
              <thead>
                <tr>
                  <th scope="col">历史项目编号</th>
                  <th scope="col">项目编号</th>
                  <th scope="col">档位</th>
                  <th scope="col">派生状态</th>
                  <th scope="col" class="num">服务项数</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="item in detail.items" :key="item.source_id || item.project_id">
                  <td class="mono">{{ item.source_id || '—' }}</td>
                  <td>{{ item.project_id || '—' }}</td>
                  <td>{{ modeLabel(item.mode) }}</td>
                  <td>{{ item.derived_status || item.declared_status || '—' }}</td>
                  <td class="num">{{ item.item_count ?? 0 }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-else class="pm-empty-mini">该批次没有可展示的项目映射。</p>
        </section>
      </div>
      <footer>
        <span class="pm-dialog-footnote">共 {{ batches.length }} 个批次</span>
        <button type="button" class="pm-button" :disabled="loading || Boolean(revertingID)" @click="loadBatches">{{ loading ? '刷新中…' : '刷新列表' }}</button>
        <button type="button" class="pm-button" :disabled="Boolean(revertingID)" @click="emit('close')">关闭</button>
      </footer>
    </section>
  </div>
</template>

<style scoped>
/* 批次详情复用面板容器，这里只补与上方批次表之间的间距和状态文案留白。 */
.pm-batch-detail { border: 1px solid var(--pm-line); border-radius: var(--pm-r-md); background: var(--pm-card); }
.pm-batch-detail-state { margin: 0; padding: 16px 20px; color: var(--pm-muted); font-size: var(--pm-fs-sm); }
.pm-batch-notice { margin: 0; padding: 10px 12px; border: 1px solid var(--pm-green-border, var(--pm-line)); border-radius: var(--pm-r-sm); background: var(--pm-green-soft, transparent); color: var(--pm-green-text, var(--pm-body)); font-size: var(--pm-fs-hint); line-height: 1.6; }
</style>
