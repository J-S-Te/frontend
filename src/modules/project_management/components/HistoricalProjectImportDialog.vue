<script setup>
import { computed, ref } from 'vue'
import { formatUserError } from '../../shared/utils/userError.js'
import { toCsvText } from '../../platform/iam/utils/csvExport.js'
import { importIdempotencyKey } from '@/modules/project_management/importIdempotency.js'
import {
  fetchHistoricalImportTemplate,
  importHistoricalProjects,
  previewHistoricalImport,
} from '@/modules/project_management/api/projectManagement'

const emit = defineEmits(['close', 'completed', 'busy'])
const projectsFile = ref(null)
const itemsFile = ref(null)
const preview = ref(null)
const result = ref(null)
const busy = ref(false)
const error = ref('')
const filter = ref('all')

// 用途：切换请求在途状态并把忙碌变化上报父页面，让 Esc 在提交/预检在途时不会卸载对话框。
// 参数：next 为新的忙碌状态。
// 返回值：无；状态未变化时不重复上报。
function setBusy(next) {
  if (busy.value === next) return
  busy.value = next
  emit('busy', next)
}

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
// 错误报告只导出服务端已返回的问题行与错误汇总，不补造原因。
const previewProblemRows = computed(() => (preview.value?.rows || []).filter((row) => row.status !== 'READY'))
const resultFailedRows = computed(() => (result.value?.rows || []).filter((row) => row.status === 'FAILED'))
const resultErrorMessages = computed(() => (Array.isArray(result.value?.errors) ? result.value.errors : []))
const canDownloadPreviewErrors = computed(() => previewProblemRows.value.length > 0)
const canDownloadResultErrors = computed(() => resultFailedRows.value.length > 0 || resultErrorMessages.value.length > 0)

// 用途：把 CSV 文本作为文件下载，单元格转义沿用平台统一实现并写入 BOM。
// 参数：filename 为下载文件名，headers 为表头，rows 为二维数据行。
// 返回值：无；生成失败时显示可读错误，不改变已确认的导入结果。
function downloadCSV(filename, headers, rows) {
  let url = ''
  try {
    const blob = new Blob([`\ufeff${toCsvText(headers, rows)}`], { type: 'text/csv;charset=utf-8' })
    url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    document.body.appendChild(link)
    link.click()
    link.remove()
  } catch (failure) {
    error.value = formatUserError(failure, { fallback: '错误报告生成失败，请稍后重试。' })
  } finally {
    if (url) URL.revokeObjectURL(url)
  }
}

// 用途：导出预检中所有非 READY 行，用户可据行号回到 CSV 修正。
// 参数：无。
// 返回值：无；没有问题时按钮禁用。
function downloadPreviewErrors() {
  if (!canDownloadPreviewErrors.value) return
  downloadCSV('历史项目导入-预检问题.csv',
    ['行号', '历史项目编号', '项目名称', '结论', '错误', '警告'],
    previewProblemRows.value.map((row) => [
      String(row.row_no ?? ''),
      row.source_id || '',
      row.name || '',
      row.status === 'INVALID' ? '不通过' : (row.status || '不通过'),
      (row.errors || []).map(importMessage).join('；'),
      (row.warnings || []).map(importMessage).join('；'),
    ]))
}

// 用途：导出导入结果中的顶层错误汇总与失败行。
// 参数：无。
// 返回值：无；没有失败内容时按钮禁用。
function downloadResultErrors() {
  if (!canDownloadResultErrors.value) return
  const rows = resultFailedRows.value.map((row) => [
    String(row.row_no ?? ''),
    '失败',
    row.message ? importMessage(row.message) : '',
  ])
  for (const message of resultErrorMessages.value) rows.push(['', '失败', importMessage(message)])
  downloadCSV('历史项目导入-结果.csv', ['行号', '结论', '说明'], rows)
}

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

// 用途：读取模板接口并按给定字段下载 CSV，空白模板与带示例数据的示例共用同一套下载流程。
// 参数：entries 为 [响应字段名, 下载文件名] 列表；fallback 为请求失败时的兜底提示；emptyMessage 为响应未返回任何内容时的提示。
// 返回值：无；在途期间保持 busy，结束后释放全部 ObjectURL。
async function downloadTemplateFiles(entries, fallback, emptyMessage) {
  if (busy.value) return
  setBusy(true)
  error.value = ''
  const urls = []
  try {
    const templates = await fetchHistoricalImportTemplate()
    let downloaded = false
    for (const [field, filename] of entries) {
      const content = templates?.[field]
      if (!content) continue
      downloaded = true
      const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }))
      urls.push(url)
      const link = document.createElement('a')
      link.href = url
      link.download = filename
      link.click()
      link.remove()
    }
    // 服务端未提供对应内容时不生成空文件，避免用户误以为拿到了可填写的模板或示例。
    if (!downloaded) error.value = emptyMessage
  } catch (failure) {
    error.value = formatUserError(failure, { fallback })
  } finally {
    for (const url of urls) URL.revokeObjectURL(url)
    setBusy(false)
  }
}

// 用途：下载只含表头的空白模板。
// 参数：无。
// 返回值：无；文件下载或错误提示由 downloadTemplateFiles 完成。
async function downloadTemplates() {
  await downloadTemplateFiles([
    ['projects_csv', '历史项目-项目.csv'],
    ['service_items_csv', '历史项目-服务项.csv'],
  ], '模板下载失败，请重试。', '模板内容暂不可用，请稍后重试。')
}

// 用途：下载带一行示例数据的模板，供业务人员对照填写姓名、组织名称与中文导入方式。
// 参数：无。
// 返回值：无；文件下载或错误提示由 downloadTemplateFiles 完成。
async function downloadExamples() {
  await downloadTemplateFiles([
    ['projects_example_csv', '历史项目-项目-示例.csv'],
    ['service_items_example_csv', '历史项目-服务项-示例.csv'],
  ], '示例下载失败，请重试。', '示例内容暂不可用，请稍后重试。')
}

async function inspect() {
  if (busy.value) return
  const problem = ensureFiles()
  if (problem) {
    error.value = problem
    return
  }
  setBusy(true)
  error.value = ''
  try {
    const value = await previewHistoricalImport(buildFormData())
    if (!Array.isArray(value?.rows)) throw new Error('预检响应异常，请重新上传。')
    preview.value = value
    filter.value = 'all'
  } catch (failure) {
    error.value = formatUserError(failure, { fallback: '预检失败，请核对文件后重试。' })
  } finally {
    setBusy(false)
  }
}

async function commit() {
  if (busy.value || !canCommit.value) return
  setBusy(true)
  error.value = ''
  try {
    const key = importIdempotencyKey({ scope: 'historical-project', file: compositeIdentity() })
    const value = await importHistoricalProjects(buildFormData(), key)
    result.value = value
    emit('completed', value)
  } catch (failure) {
    error.value = formatUserError(failure, { fallback: '导入失败，请核对预检结果后重试。' })
  } finally {
    setBusy(false)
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
              下载两张模板后分别填写：<b>项目</b>表每行一个历史项目，<b>服务项</b>表用「<b>历史项目编号</b>」关联项目；模板使用下面的新版中文列名，旧表头仍可用。
              项目状态不接受直接写入，系统会按服务项<b>派生</b>并在预检中显示结果；未知状态会被拒绝，不会静默降级。
            </p>
            <ul class="pm-form-hint">
              <li><b>项目表</b>：历史项目编号、项目名称、委托单位、项目经理、负责组织、项目期限、团队、检测类别、原合同编号、导入方式、声明状态。（<b>客户名称填「委托单位」</b>，无需填写客户编号）</li>
              <li><b>服务项表</b>：历史项目编号、序号、检测类别、实施场所、场所编码、批次、要求、系统、系统等级、体系标准、检测方法、服务项状态、报告阶段、计划开始、计划结束、团队负责人、项目经理、工程师、必检能力码。</li>
              <li><b>人员</b>：项目经理、团队负责人、工程师可直接填姓名，也可填用户编号。</li>
              <li><b>组织</b>：负责组织可填组织名称，也可填组织编号。</li>
              <li><b>导入方式</b>：填 已完结 / 进行中 / 已终止 / 仅展示（英文代码 ARCHIVED / TAKEOVER / TERMINATED / DISPLAY_ONLY 也接受；已完结要求全部现场完成且报告归档，仅展示不进统计）。</li>
              <li><b>可留空项</b>：声明状态、团队可以留空；声明状态仅在导入方式为「仅展示」且没有服务项时必填。</li>
              <li><b>客户</b>：用「委托单位」填客户名称即可，不再需要客户编号；旧模板里的客户编号仍兼容。</li>
              <li>多值字段（工程师、必检能力码）用英文分号分隔。</li>
            </ul>
            <div class="pm-actions">
              <button class="pm-button" :disabled="busy" @click="downloadTemplates">下载 CSV 模板</button>
              <button class="pm-button" :disabled="busy" aria-label="下载历史项目示例 CSV" @click="downloadExamples">下载示例 CSV</button>
            </div>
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
            <button class="pm-button" :disabled="busy || !canDownloadPreviewErrors" aria-label="下载历史项目预检问题错误报告 CSV" @click="downloadPreviewErrors">下载错误报告 CSV</button>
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
          <div class="pm-actions">
            <button class="pm-button" :disabled="busy || !canDownloadResultErrors" aria-label="下载历史项目导入结果错误报告 CSV" @click="downloadResultErrors">下载错误报告 CSV</button>
          </div>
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
