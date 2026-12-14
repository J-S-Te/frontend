import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import { formatUserError } from '../shared/utils/userError.js'
import { formatBusinessDateTime } from '../shared/utils/businessTime.js'
import { toCsvText } from '../platform/iam/utils/csvExport.js'

// 本文件锁定历史项目导入的批次管理、项目更正与错误 CSV 导出：
// 断言落在真实实现源码与脚本行为上，不复制页面业务逻辑。

const api = await readFile(new URL('./api/projectManagement.js', import.meta.url), 'utf8')
const view = await readFile(new URL('./views/ProjectManagementView.vue', import.meta.url), 'utf8')
const batchDialog = await readFile(new URL('./components/HistoricalImportBatchDialog.vue', import.meta.url), 'utf8')
const importDialog = await readFile(new URL('./components/HistoricalProjectImportDialog.vue', import.meta.url), 'utf8')

// 用途：剥离 SFC <script setup> 中的 import 语句，便于在 Node 中按依赖注入执行。
// 参数：source 为组件源码；返回值为可交给 new Function 的脚本体。
function setupScript(source) {
  return source.match(/<script setup>([\s\S]*?)<\/script>/)[1]
    .replace(/^\s*import[\s\S]*?from\s+['"][^'"]+['"]\s*$/gm, '')
}

// 用途：挂载批次对话框脚本，注入服务端读取与二次确认桩件。
// 参数：overrides 覆盖列表/详情/撤销/确认实现。
// 返回值：响应式状态、动作与事件记录。
function mountBatchDialog(overrides = {}) {
  const events = []
  const listCalls = []
  const state = new Function(
    'ref', 'onMounted', 'defineEmits', 'formatUserError', 'formatBusinessDateTime',
    'listHistoricalImportBatches', 'getHistoricalImportBatch', 'revertHistoricalImportBatch', 'window',
    `${setupScript(batchDialog)}
return { batches, loading, error, notice, expandedID, detail, detailLoading, detailError, revertingID,
  batchPage, batchPageSize, batchTotal, changeBatchPage,
  loadBatches, toggleDetail, revert, modeLabel, statusLabel, displayTime }`,
  )(
    (value) => ({ value }), () => {},
    () => (...args) => events.push(args),
    formatUserError, formatBusinessDateTime,
    overrides.listBatches || (async () => { listCalls.push(1); return { items: [], total: 0, page: 1, page_size: 20 } }),
    overrides.getBatch || (async () => ({ batch: {}, items: [] })),
    overrides.revertBatch || (async () => ({ batch_id: 'B1', reverted_projects: 1, reverted_items: 2 })),
    { confirm: overrides.confirm || (() => true) },
  )
  return { ...state, events, listCalls }
}

// 用途：挂载导入向导脚本，注入下载与预检依赖桩件，捕获 Blob 文本与下载链接。
// 参数：无。
// 返回值：响应式状态、动作与下载记录。
function mountImportDialog() {
  const events = []
  const blobs = []
  const links = []
  class BlobStub {
    constructor(parts, options) {
      this.text = parts.join('')
      this.type = options?.type
      blobs.push(this)
    }
  }
  const state = new Function(
    'computed', 'ref', 'defineEmits', 'formatUserError', 'toCsvText', 'importIdempotencyKey',
    'fetchHistoricalImportTemplate', 'importHistoricalProjects', 'previewHistoricalImport',
    'Blob', 'URL', 'document',
    `${setupScript(importDialog)}
return { preview, result, filter, visibleRows, canCommit, canDownloadPreviewErrors, canDownloadResultErrors,
  downloadPreviewErrors, downloadResultErrors, importMessage, error, busy }`,
  )(
    (read) => ({ get value() { return read() } }),
    (value) => ({ value }),
    () => (...args) => events.push(args),
    formatUserError, toCsvText, () => 'pm-import-historical-key',
    async () => ({}), async () => ({}), async () => ({}),
    BlobStub,
    { createObjectURL: () => `blob:test-${blobs.length}`, revokeObjectURL: () => {} },
    {
      body: { appendChild() {} },
      createElement: () => ({
        href: '', download: '',
        click() { links.push({ href: this.href, download: this.download }) },
        remove() {},
      }),
    },
  )
  return { ...state, events, blobs, links }
}

// 用途：从页面源码提取单个函数并在受控上下文中执行，避免整页 mounted 依赖。
// 参数：name 为函数名；context 为自由变量集合。
// 返回值：真实实现中的函数。
function extractViewFunction(name, context) {
  const start = view.search(new RegExp(`(?:async )?function ${name}\\(`))
  assert.ok(start >= 0, `missing ${name}`)
  const body = view.slice(start, view.indexOf('\n}', start) + 2)
  return vm.runInNewContext(`${body}\n({${name}})`, context)[name]
}

test('批次撤销与项目更正调用真实接口并编码路径参数', async () => {
  const revertBody = api.match(/export function revertHistoricalImportBatch\(batchID\) \{[\s\S]*?\n\}/)?.[0]
  assert.ok(revertBody, '缺少批次撤销 API')
  const calls = []
  const revert = new Function('request', `${revertBody.replace('export ', '')}; return revertHistoricalImportBatch`)(
    async (url, options) => { calls.push([url, options || {}]); return {} })
  await revert('B-1/2026 号')
  assert.equal(calls[0][0], '/history-import/batches/B-1%2F2026%20%E5%8F%B7/revert')
  assert.equal(calls[0][1].method, 'POST')
  assert.equal(calls[0][1].body, undefined)

  const reviseBody = api.match(/export function reviseHistoricalProject\(sourceID, payload\) \{[\s\S]*?\n\}/)?.[0]
  assert.ok(reviseBody, '缺少历史项目更正 API')
  const writes = []
  const revise = new Function('request', `${reviseBody.replace('export ', '')}; return reviseHistoricalProject`)(
    async (url, options) => { writes.push([url, options || {}]); return {} })
  const payload = { name: '项目甲', customer: '委托方', due: '2024-12-31', team: '一组', category: '等保测评', expected_version: 3 }
  await revise('H/1 号', payload)
  assert.equal(writes[0][0], '/history-import/projects/H%2F1%20%E5%8F%B7/revision')
  assert.equal(writes[0][1].method, 'POST')
  assert.equal(writes[0][1].body, JSON.stringify(payload))
  assert.deepEqual(JSON.parse(writes[0][1].body), payload)
})

test('批次对话框按摘要列展示并区分已导入与已撤销状态', () => {
  const state = mountBatchDialog()
  for (const column of ['批次号', '档位', '项目数', '服务项数', '状态', '创建时间', '操作']) {
    assert.match(batchDialog, new RegExp(`<th scope="col"[^>]*>${column}</th>`), `缺少列 ${column}`)
  }
  assert.match(batchDialog, /v-if="batch\.status === 'COMMITTED'"/)
  assert.match(batchDialog, /导入批次读取失败/)
  assert.match(batchDialog, /formatUserError/)
  // 详情项必须覆盖批次内项目映射的五个字段。
  for (const column of ['历史项目编号', '项目编号', '档位', '派生状态', '服务项数']) {
    assert.match(batchDialog, new RegExp(column))
  }
  assert.match(batchDialog, /item\.source_id/)
  assert.match(batchDialog, /item\.project_id/)
  assert.match(batchDialog, /item\.derived_status/)
  assert.match(batchDialog, /item\.item_count/)
  assert.equal(state.modeLabel('ARCHIVED'), '已完结')
  assert.equal(state.modeLabel('TAKEOVER'), '进行中')
  assert.equal(state.modeLabel('TERMINATED'), '已终止')
  assert.equal(state.modeLabel('DISPLAY_ONLY'), '仅展示')
  assert.equal(state.statusLabel('COMMITTED'), '已导入')
  assert.equal(state.statusLabel('REVERTED'), '已撤销')
  assert.equal(state.modeLabel(''), '—')
  assert.equal(state.displayTime('2026-12-14T08:00:00Z'), '2026-12-14 16:00')
})

test('批次列表读取失败保留可读原因，查看详情按批次号读取且丢弃过期响应', async () => {
  const failed = mountBatchDialog({ listBatches: async () => { throw new Error('<html>gateway</html>') } })
  await failed.loadBatches()
  assert.equal(failed.loading.value, false)
  assert.match(failed.error.value, /导入批次读取失败/)
  assert.doesNotMatch(failed.error.value, /<html>/)

  let resolveFirst
  const state = mountBatchDialog({
    getBatch: (batchID) => batchID === 'B1'
      ? new Promise((resolve) => { resolveFirst = resolve })
      : Promise.resolve({ batch: { id: 'B2' }, items: [] }),
  })
  const first = state.toggleDetail('B1')
  const second = state.toggleDetail('B2')
  await second
  resolveFirst({ batch: { id: 'B1' }, items: [{ source_id: 'HIST-1' }] })
  await first
  assert.equal(state.expandedID.value, 'B2')
  assert.equal(state.detail.value.batch.id, 'B2')
  assert.equal(state.detailLoading.value, false)
  // 再次点击同一批次收起详情，不重复读取。
  await state.toggleDetail('B2')
  assert.equal(state.expandedID.value, '')
  assert.equal(state.detail.value, null)
})

test('撤销已导入批次需二次确认，成功后刷新列表并通知父页面，失败不乐观更新', async () => {
  let listCalls = 0
  const state = mountBatchDialog({
    listBatches: async () => {
      listCalls += 1
      return { items: [{ id: 'B1', status: 'COMMITTED', total_projects: 2, total_items: 5, created_at: '2026-12-14T08:00:00Z' }], total: 1, page: 1, page_size: 20 }
    },
    revertBatch: async (batchID) => {
      assert.equal(batchID, 'B1')
      return { batch_id: 'B1', reverted_projects: 2, reverted_items: 5 }
    },
  })
  await state.loadBatches()
  assert.equal(state.batches.value.length, 1)
  await state.revert(state.batches.value[0])
  assert.equal(state.events.length, 1)
  assert.equal(state.events[0][0], 'reverted')
  assert.match(state.notice.value, /批次 B1 已撤销/)
  assert.match(state.notice.value, /项目 2 个/)
  assert.equal(listCalls, 2)
  assert.equal(state.revertingID.value, '')

  const cancelled = mountBatchDialog({ confirm: () => false, revertBatch: async () => assert.fail('取消后不得撤销') })
  cancelled.batches.value = [{ id: 'B1', status: 'COMMITTED' }]
  await cancelled.revert(cancelled.batches.value[0])
  assert.equal(cancelled.notice.value, '')
  assert.equal(cancelled.events.length, 0)

  const refused = mountBatchDialog({ revertBatch: async () => { throw new Error('项目已有后续业务记录，不能撤销') } })
  refused.batches.value = [{ id: 'B1', status: 'COMMITTED' }]
  await refused.revert(refused.batches.value[0])
  assert.equal(refused.error.value, '项目已有后续业务记录，不能撤销')
  assert.equal(refused.events.length, 0)
  assert.equal(refused.revertingID.value, '')
})

test('项目页接入批次入口、来源筛选与历史项目更正，并参与统一 Esc 关闭链路', () => {
  assert.match(view, /import HistoricalImportBatchDialog from '@\/modules\/project_management\/components\/HistoricalImportBatchDialog\.vue'/)
  assert.match(view, /<HistoricalImportBatchDialog v-if="historicalBatchOpen && historicalProjectImportEnabled" @close="historicalBatchOpen = false" @reverted="onHistoricalImportReverted" \/>/)
  assert.match(view, /historicalBatchOpen = true">导入批次</)
  assert.match(view, /function onHistoricalImportReverted\(\) \{\n  void loadWorkspace\(\{ reportError: false \}\)\n\}/)
  assert.match(view, /if \(historicalBatchOpen\.value\) \{ historicalBatchOpen\.value = false; return true \}/)
  assert.match(view, /if \(historicalReviseOpen\.value\) \{ historicalReviseOpen\.value = false; return true \}/)

  // 来源筛选：合同 / 原生 / 历史导入，纯前端过滤 source_kind，默认全部。
  assert.match(view, /aria-label="按项目来源筛选"/)
  assert.match(view, /<option value="">来源：全部<\/option>/)
  assert.match(view, /\{ value: 'CONTRACT', label: '合同' \}/)
  assert.match(view, /\{ value: 'NATIVE', label: '原生' \}/)
  assert.match(view, /\{ value: 'HISTORICAL', label: '历史导入' \}/)
  assert.match(view, /\(project\.source_kind \|\| 'CONTRACT'\) === activeSourceKindFilter\.value/)
  assert.match(view, /source: sourceKindFilter/)
  assert.match(view, /v-if="sourceKindFilterLabel" class="pm-filter-tag"/)

  // 详情概览只在历史来源出现「更正信息」，表单提交带期望版本。
  assert.match(view, /<button v-if="detailProject\.source_kind === 'HISTORICAL'" type="button" class="pm-button" :disabled="saving" @click="openHistoricalRevision">更正信息<\/button>/)
  for (const label of ['项目名称', '委托单位', '项目期限', '团队', '检测类别']) {
    assert.match(view, new RegExp(`<span>${label}`), `缺少更正字段 ${label}`)
  }
  assert.match(view, /@submit\.prevent="submitHistoricalRevision"/)
  assert.match(view, /await reviseHistoricalProject\(project\.source_id, \{/)
  assert.match(view, /expected_version: Number\(project\.version\) \|\| 0/)
})

test('更正表单带入当前字段，提交成功后关闭并刷新，版本冲突按可读原因提示', async () => {
  const form = { name: '', customer: '', due: '', team: '', category: '' }
  const openContext = {
    ref: (value) => ({ value }),
    detailProject: { value: { source_kind: 'HISTORICAL', source_id: 'HIST-1', name: '历史项目', customer: '委托方', due: '2024-12-31', team: '一组', category: '等保测评' } },
    historicalReviseForm: { value: form },
    historicalReviseError: { value: '旧错误' },
    historicalReviseOpen: { value: false },
  }
  extractViewFunction('openHistoricalRevision', openContext)()
  assert.equal(openContext.historicalReviseOpen.value, true)
  assert.equal(openContext.historicalReviseError.value, '')
  // 跨 vm 上下文的对象原型不同，比较前按 JSON 归一化。
  assert.deepEqual(JSON.parse(JSON.stringify(openContext.historicalReviseForm.value)), {
    name: '历史项目', customer: '委托方', due: '2024-12-31', team: '一组', category: '等保测评',
  })

  const writes = []
  const context = {
    ref: (value) => ({ value }),
    detailProject: { value: { source_kind: 'HISTORICAL', source_id: 'HIST-1', version: 7 } },
    saving: { value: false },
    historicalReviseOpen: { value: true },
    historicalReviseForm: { value: { name: ' 新名称 ', customer: '新单位', due: ' 2025-01-31 ', team: '', category: '等保测评' } },
    historicalReviseError: { value: '' },
    formatUserError,
    reviseHistoricalProject: async (sourceID, payload) => { writes.push([sourceID, payload]); return {} },
    showToast: () => {},
    loadWorkspace: async (options) => { writes.push(['loadWorkspace', options]) },
  }
  const submit = extractViewFunction('submitHistoricalRevision', context)
  await submit()
  assert.equal(context.historicalReviseOpen.value, false)
  assert.equal(context.saving.value, false)
  assert.deepEqual(JSON.parse(JSON.stringify(writes[0])), ['HIST-1', {
    name: '新名称', customer: '新单位', due: '2025-01-31', team: '', category: '等保测评', expected_version: 7,
  }])
  assert.deepEqual(JSON.parse(JSON.stringify(writes[1])), ['loadWorkspace', { reportError: false }])

  const conflictWrites = []
  const conflict = {
    ...context,
    historicalReviseOpen: { value: true },
    historicalReviseForm: { value: { name: '新名称', customer: '新单位', due: '', team: '', category: '' } },
    historicalReviseError: { value: '' },
    reviseHistoricalProject: async () => { throw new Error('数据已被其他操作更新') },
    loadWorkspace: async () => { conflictWrites.push('load') },
  }
  await extractViewFunction('submitHistoricalRevision', conflict)()
  assert.equal(conflict.historicalReviseOpen.value, true)
  assert.equal(conflict.historicalReviseError.value, '数据已被其他操作更新')
  assert.equal(conflictWrites.length, 0)
  assert.equal(conflict.saving.value, false)
})

test('预检错误报告只导出非 READY 行，列与文件名符合约定', () => {
  const state = mountImportDialog()
  assert.match(importDialog, /下载错误报告 CSV/)
  assert.equal(state.canDownloadPreviewErrors.value, false)
  state.preview.value = {
    total: 3,
    valid: 1,
    invalid: 2,
    rows: [
      { row_no: 2, source_id: 'HIST-1', name: '项目一', status: 'READY', item_count: 1 },
      { row_no: 3, source_id: 'HIST-2', name: '项目二', status: 'INVALID', errors: ['项目名称不能为空'], warnings: [] },
      { row_no: 4, source_id: 'HIST-3', name: '项目三', status: 'INVALID', errors: [], warnings: ['派生状态与声明不一致'] },
    ],
  }
  assert.equal(state.canDownloadPreviewErrors.value, true)
  state.downloadPreviewErrors()
  assert.equal(state.blobs.length, 1)
  assert.equal(state.links.length, 1)
  assert.equal(state.links[0].download, '历史项目导入-预检问题.csv')
  assert.match(state.blobs[0].text, /^\ufeff行号,历史项目编号,项目名称,结论,错误,警告\r\n/)
  const lines = state.blobs[0].text.split('\r\n')
  assert.equal(lines.length, 3)
  assert.match(lines[1], /^3,HIST-2,项目二,不通过,项目名称不能为空,$/)
  assert.match(lines[2], /^4,HIST-3,项目三,不通过,,派生状态与声明不一致$/)
  assert.equal(state.canDownloadResultErrors.value, false)
})

test('导入结果错误报告导出顶层错误与失败行，成功行与跳过行不重复导出', () => {
  const state = mountImportDialog()
  state.result.value = {
    imported: 1,
    skipped: 2,
    errors: ['第 6 行：项目编号重复'],
    rows: [
      { row_no: 2, status: 'IMPORTED' },
      { row_no: 3, status: 'FAILED', message: '项目名称不能为空' },
      { row_no: 4, status: 'SKIPPED' },
    ],
  }
  assert.equal(state.canDownloadResultErrors.value, true)
  state.downloadResultErrors()
  assert.equal(state.links.length, 1)
  assert.equal(state.links[0].download, '历史项目导入-结果.csv')
  assert.match(state.blobs[0].text, /^\ufeff行号,结论,说明\r\n/)
  const lines = state.blobs[0].text.split('\r\n')
  assert.equal(lines.length, 3)
  assert.equal(lines[1], '3,失败,项目名称不能为空')
  assert.equal(lines[2], ',失败,第 6 行：项目编号重复')
  // 没有失败内容时不生成空文件。
  state.result.value = { imported: 2, skipped: 0, errors: [], rows: [{ row_no: 2, status: 'IMPORTED' }] }
  assert.equal(state.canDownloadResultErrors.value, false)
  state.downloadResultErrors()
  assert.equal(state.links.length, 1)
})

test('批次列表按页读取，翻页带 page/page_size 且总数来自服务端', async () => {
  const calls = []
  const state = mountBatchDialog({
    listBatches: async ({ page, pageSize }) => {
      calls.push([page, pageSize])
      return {
        items: page === 2 ? [{ id: 'B2', status: 'COMMITTED' }] : [{ id: 'B1', status: 'COMMITTED' }],
        total: 45, page, page_size: pageSize,
      }
    },
  })
  await state.loadBatches()
  assert.deepEqual(calls[0], [1, 20])
  assert.equal(state.batchTotal.value, 45)
  assert.equal(state.batchPage.value, 1)
  await state.changeBatchPage(2)
  assert.deepEqual(calls[1], [2, 20])
  assert.equal(state.batches.value[0].id, 'B2')
  assert.equal(state.batchPage.value, 2)
  assert.match(batchDialog, /PaginationBar/)
  assert.match(batchDialog, /:total="batchTotal"/)
  assert.match(api, /URLSearchParams\(\{ page: String\(page\), page_size: String\(pageSize\) \}\)/)
})

test('撤销后当前页为空时回退一页，避免停在空页', async () => {
  const calls = []
  const state = mountBatchDialog({
    listBatches: async ({ page }) => {
      calls.push(page)
      return page === 1
        ? { items: [{ id: 'B1', status: 'COMMITTED' }], total: 21, page: 1, page_size: 20 }
        : { items: [], total: 20, page: 2, page_size: 20 }
    },
  })
  await state.loadBatches(2)
  assert.equal(state.batchPage.value, 1)
  assert.equal(state.batches.value[0].id, 'B1')
  assert.deepEqual(calls, [2, 1])
})
