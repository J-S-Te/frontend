<script setup>
import { computed, ref } from 'vue'
import { formatUserError } from '../../shared/utils/userError.js'
import { importIdempotencyKey } from '@/modules/project_management/importIdempotency.js'
import {
  fetchHistoricalImportTemplate,
  importHistoricalProjects,
  previewHistoricalImport,
} from '@/modules/project_management/api/projectManagement'

const emit = defineEmits(['close', 'completed'])
const projectsFile = ref(null)
const itemsFile = ref(null)
const preview = ref(null)
const result = ref(null)
const busy = ref(false)
const error = ref('')
const filter = ref('all')

function importMessage(value) {
  return formatUserError(value, { fallback: '请核对该行内容；如无法确认，请联系管理员。' })
}

const visibleRows = computed(() => {
  const rows = preview.value?.rows || []
  if (filter.value === 'valid') return rows.filter((row) => row.status === 'READY')
  if (filter.value === 'invalid') return rows.filter((row) => row.status !== 'READY')
  return rows
})
const canCommit = computed(() => !!preview.value && preview.value.valid > 0 && preview.value.invalid === 0)
const totalItems = computed(() => (preview.value?.rows || []).reduce((sum, row) => sum + (row.item_count || 0), 0))

function reset() {
  projectsFile.value = null
  itemsFile.value = null
  preview.value = null
  result.value = null
  error.value = ''
  filter.value = 'all'
}

function pickProjects(event) {
  projectsFile.value = event.target.files?.[0] || null
  preview.value = null
  result.value = null
  error.value = ''
}

function pickItems(event) {
  itemsFile.value = event.target.files?.[0] || null
  preview.value = null
  result.value = null
  error.value = ''
}

function ensureFiles() {
  for (const [file, label] of [[projectsFile.value, 'projects.csv'], [itemsFile.value, 'service_items.csv']]) {
    if (!file) return `请选择 ${label}`
    if (!/\.csv$/i.test(file.name) || !file.size || file.size > 2 * 1024 * 1024) return `${label} 必须是不超过 2MB 的 CSV 文件`
  }
  return ''
}

function buildFormData() {
  const formData = new FormData()
  formData.append('projects', projectsFile.value)
  formData.append('service_items', itemsFile.value)
  return formData
}

// 两张文件合成一个文件身份，保证同一批文件失败重试复用同一个幂等键。
function compositeIdentity() {
  const projects = projectsFile.value
  const items = itemsFile.value
  return {
    name: `${projects?.name || ''}|${items?.name || ''}`,
    size: Number(projects?.size || 0) + Number(items?.size || 0),
    lastModified: Math.max(Number(projects?.lastModified || 0), Number(items?.lastModified || 0)),
  }
}

async function downloadTemplates() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  const urls = []
  try {
    const templates = await fetchHistoricalImportTemplate()
    for (const [content, filename] of [
      [templates?.projects_csv, '历史项目-项目.csv'],
      [templates?.service_items_csv, '历史项目-服务项.csv'],
    ]) {
      if (!content) continue
      const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }))
      urls.push(url)
      const link = document.createElement('a')
      link.href = url
      link.download = filename
      link.click()
      link.remove()
    }
  } catch (failure) {
    error.value = formatUserError(failure, { fallback: '模板下载失败，请重试。' })
  } finally {
    for (const url of urls) URL.revokeObjectURL(url)
    busy.value = false
  }
}

async function inspect() {
  if (busy.value) return
  const problem = ensureFiles()
  if (problem) {
    error.value = problem
    return
  }
  busy.value = true
  error.value = ''
  try {
    const value = await previewHistoricalImport(buildFormData())
    if (!Array.isArray(value?.rows)) throw new Error('预检响应异常，请重新上传。')
    preview.value = value
    filter.value = 'all'
  } catch (failure) {
    error.value = formatUserError(failure, { fallback: '预检失败，请核对文件后重试。' })
  } finally {
    busy.value = false
  }
}

async function commit() {
  if (busy.value || !canCommit.value) return
  busy.value = true
  error.value = ''
  try {
    const key = importIdempotencyKey({ scope: 'historical-project', file: compositeIdentity() })
    const value = await importHistoricalProjects(buildFormData(), key)
    result.value = value
    emit('completed', value)
  } catch (failure) {
    error.value = formatUserError(failure, { fallback: '导入失败，请核对预检结果后重试。' })
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="pm-overlay" @click.self="!busy && emit('close')">
    <section class="pm-dialog pm-dialog-wide" role="dialog" aria-modal="true" aria-label="历史项目导入">
      <header>
        <div>
          <span>历史项目</span>
          <h2>导入历史项目</h2>
          <small class="pm-dialog-sub">准备两张 CSV → 预检派生状态 → 确认导入（整批原子，失败不落库）</small>
        </div>
        <button class="pm-button" :disabled="busy" @click="emit('close')">关闭</button>
      </header>
      <div class="pm-dialog-body">
        <p v-if="error" role="alert" class="pm-form-hint pm-text-danger">{{ error }}</p>

        <template v-if="!preview && !result">
          <section>
            <h3>第一步：准备文件</h3>
            <p>
              下载两张模板后分别填写：<b>项目</b>表每行一个历史项目，<b>服务项</b>表用 <code>source_id</code> 关联项目。
              项目状态不接受直接写入，系统会按服务项<b>派生</b>并在预检中显示结果；未知状态会被拒绝，不会静默降级。
            </p>
            <div class="pm-actions">
              <button class="pm-button" :disabled="busy" @click="downloadTemplates">下载 CSV 模板</button>
            </div>
            <p class="pm-form-hint">
              档位：<b>ARCHIVED</b> 已完结（全部现场完成且报告归档）、<b>TAKEOVER</b> 进行中可继续推进、
              <b>TERMINATED</b> 已终止、<b>DISPLAY_ONLY</b> 仅展示（不进统计）。
              多值字段（工程师、资质码）用英文分号分隔。
            </p>
          </section>
          <label class="pm-field">
            <span>项目表 projects.csv（UTF-8，最大 2MB）</span>
            <input type="file" accept=".csv,text/csv" :disabled="busy" @change="pickProjects">
          </label>
          <p v-if="projectsFile">已选择：{{ projectsFile.name }}</p>
          <label class="pm-field">
            <span>服务项表 service_items.csv（UTF-8，最大 2MB）</span>
            <input type="file" accept=".csv,text/csv" :disabled="busy" @change="pickItems">
          </label>
          <p v-if="itemsFile">已选择：{{ itemsFile.name }}</p>
        </template>

        <template v-else-if="!result">
          <h3>第二步：预检结果</h3>
          <p>
            共 {{ preview.total }} 个项目 · 可导入 {{ preview.valid }} 个 · 问题 {{ preview.invalid }} 个 · 服务项 {{ totalItems }} 条
          </p>
          <p class="pm-form-hint">
            预检只读、不落库。任一项目有问题时整批不可提交；请修正文件后重新预检。
            派生状态与文件声明不一致、服务项状态不在允许集合内都会被拒绝。
          </p>
          <div class="pm-actions">
            <select v-model="filter" aria-label="筛选预检结果">
              <option value="all">全部</option>
              <option value="valid">可导入</option>
              <option value="invalid">问题行</option>
            </select>
          </div>
          <div class="pm-table-scroll">
            <table class="pm-table">
              <thead>
                <tr>
                  <th scope="col">行号</th>
                  <th scope="col">历史项目编号</th>
                  <th scope="col">名称</th>
                  <th scope="col">档位</th>
                  <th scope="col">服务项</th>
                  <th scope="col">派生状态</th>
                  <th scope="col">结论</th>
                  <th scope="col">说明</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in visibleRows" :key="row.row_no">
                  <td>{{ row.row_no }}</td>
                  <td class="mono">{{ row.source_id || '—' }}</td>
                  <td>{{ row.name || '—' }}</td>
                  <td>{{ row.mode || '—' }}</td>
                  <td>{{ row.item_count }}</td>
                  <td>{{ row.derived_status || '—' }}</td>
                  <td>
                    <span class="pm-badge" :class="row.status === 'READY' ? 'normal' : '风险'">
                      {{ row.status === 'READY' ? '可导入' : '不通过' }}
                    </span>
                  </td>
                  <td>
                    {{ [...(row.errors || []), ...(row.warnings || [])].map(importMessage).join('；') || '校验通过' }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </template>

        <template v-else>
          <h3>第三步：导入结果</h3>
          <p role="status">已导入 {{ result.imported }} 个项目 · 跳过 {{ result.skipped }} 个</p>
          <ul v-if="result.errors?.length">
            <li v-for="(message, index) in result.errors" :key="index">{{ importMessage(message) }}</li>
          </ul>
          <div class="pm-table-scroll">
            <table class="pm-table">
              <thead><tr><th scope="col">行号</th><th scope="col">结果</th><th scope="col">说明</th></tr></thead>
              <tbody>
                <tr v-for="row in result.rows" :key="row.row_no">
                  <td>{{ row.row_no }}</td>
                  <td>{{ row.status === 'IMPORTED' ? '成功' : row.status === 'FAILED' ? '失败' : '跳过' }}</td>
                  <td>{{ row.message ? importMessage(row.message) : '—' }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </template>
      </div>
      <footer>
        <button class="pm-button" :disabled="busy" @click="emit('close')">{{ result ? '关闭' : '取消' }}</button>
        <button v-if="preview && !result" class="pm-button" :disabled="busy" @click="reset">返回重新上传</button>
        <button v-if="!preview && !result" class="pm-button primary" :disabled="busy || !projectsFile || !itemsFile" @click="inspect">
          {{ busy ? '预检中…' : '上传并预检' }}
        </button>
        <button v-else-if="!result" class="pm-button primary" :disabled="busy || !canCommit" @click="commit">
          {{ busy ? '导入中…' : `确认导入 ${preview.valid} 个项目` }}
        </button>
      </footer>
    </section>
  </div>
</template>
