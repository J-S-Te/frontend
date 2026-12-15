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
// 参数：overrides 覆盖列表/详情/撤销/确认实现与事件监听。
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
    () => (...args) => { events.push(args); overrides.onEmit?.(args) },
    formatUserError, formatBusinessDateTime,
    overrides.listBatches || (async () => { listCalls.push(1); return { items: [], total: 0, page: 1, page_size: 20 } }),
    overrides.getBatch || (async () => ({ batch: {}, items: [] })),
    overrides.revertBatch || (async () => ({ batch_id: 'B1', reverted_projects: 1, reverted_items: 2 })),
    { confirm: overrides.confirm || (() => true) },
  )
  return { ...state, events, listCalls }
}

// 用途：挂载导入向导脚本，注入下载、预检与导入依赖桩件，捕获 Blob 文本与下载链接。
// 参数：overrides 覆盖模板/预检/导入实现与事件监听。
// 返回值：响应式状态、动作与下载记录。
function mountImportDialog(overrides = {}) {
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
  downloadPreviewErrors, downloadResultErrors, importMessage, error, busy, setBusy,
  projectsFile, itemsFile, inspect, commit }`,
  )(
    (read) => ({ get value() { return read() } }),
    (value) => ({ value }),
    () => (...args) => { events.push(args); overrides.onEmit?.(args) },
    formatUserError, toCsvText, () => 'pm-import-historical-key',
    overrides.fetchTemplate || (async () => ({})),
    overrides.importProjects || (async () => ({})),
    overrides.previewImport || (async () => ({})),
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
  assert.deepEqual(state.events.map((event) => event[0]), ['busy', 'reverted', 'busy'])
  assert.equal(state.events[0][1], true)
  assert.equal(state.events[1][1].reverted_projects, 2)
  assert.equal(state.events[2][1], false)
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
  assert.deepEqual(refused.events.map((event) => event[0]), ['busy', 'busy'])
  assert.equal(refused.events[0][1], true)
  assert.equal(refused.events[1][1], false)
  assert.ok(!refused.events.some((event) => event[0] === 'reverted'))
  assert.equal(refused.revertingID.value, '')
})

test('项目页接入批次入口、来源筛选与历史项目更正，并参与统一 Esc 关闭链路', () => {
  assert.match(view, /import HistoricalImportBatchDialog from '@\/modules\/project_management\/components\/HistoricalImportBatchDialog\.vue'/)
  assert.match(view, /<HistoricalProjectImportDialog v-if="historicalImportOpen" @close="onHistoricalImportClosed" @completed="onHistoricalImportCompleted" @busy="historicalImportBusy = \$event" \/>/)
  assert.match(view, /<HistoricalImportBatchDialog v-if="historicalBatchOpen && historicalProjectImportEnabled" @close="onHistoricalImportBatchClosed" @reverted="onHistoricalImportReverted" @busy="historicalBatchBusy = \$event" \/>/)
  assert.match(view, /historicalBatchOpen = true">导入批次</)
  assert.match(view, /function onHistoricalImportReverted\(\) \{\n  void loadWorkspace\(\{ reportError: false \}\)\n\}/)
  assert.match(view, /if \(historicalBatchOpen\.value\) \{ historicalBatchOpen\.value = false; return true \}/)
  assert.match(view, /if \(historicalReviseOpen\.value\) \{ historicalReviseOpen\.value = false; return true \}/)
  // 子对话框上报的 busy 必须在 Esc 守卫里，写请求在途时不能卸载对话框。
  assert.match(view, /const historicalImportBusy = ref\(false\)/)
  assert.match(view, /const historicalBatchBusy = ref\(false\)/)
  assert.match(view, /if \(saving\.value \|\| closureSaving\.value \|\| historicalImportBusy\.value \|\| historicalBatchBusy\.value\) return false/)
  assert.match(importDialog, /defineEmits\(\['close', 'completed', 'busy'\]\)/)
  assert.match(batchDialog, /defineEmits\(\['close', 'reverted', 'busy'\]\)/)
  assert.match(importDialog, /emit\('busy', next\)/)
  assert.match(batchDialog, /emit\('busy', Boolean\(next\)\)/)

  // 来源筛选：合同 / 原生 / 历史导入，纯前端过滤 source_kind，默认全部。
  assert.match(view, /aria-label="按项目来源筛选"/)
  assert.match(view, /<option value="">来源：全部<\/option>/)
  assert.match(view, /\{ value: 'CONTRACT', label: '合同' \}/)
  assert.match(view, /\{ value: 'NATIVE', label: '原生' \}/)
  assert.match(view, /\{ value: 'HISTORICAL', label: '历史导入' \}/)
  assert.match(view, /\(project\.source_kind \|\| 'CONTRACT'\) === activeSourceKindFilter\.value/)
  assert.match(view, /source: sourceKindFilter/)
  assert.match(view, /v-if="sourceKindFilterLabel" class="pm-filter-tag"/)

  // 「更正信息」仍只对历史来源出现，并与导入入口同权：按创建能力 + 历史导入能力门控，弹窗同步门控。
  assert.match(view, /const canReviseHistorical = computed\(\(\) => canCreateProject\.value && historicalProjectImportEnabled\.value\)/)
  assert.match(view, /<button v-if="detailProject\.source_kind === 'HISTORICAL' && canReviseHistorical" type="button" class="pm-button" :disabled="saving" @click="openHistoricalRevision">更正信息<\/button>/)
  assert.match(view, /<div v-if="historicalReviseOpen && canReviseHistorical" class="pm-overlay"/)
  for (const label of ['项目名称', '委托单位', '项目期限', '团队', '检测类别']) {
    assert.match(view, new RegExp(`<span>${label}`), `缺少更正字段 ${label}`)
  }
  assert.match(view, /@submit\.prevent="submitHistoricalRevision"/)
  // 打开时冻结身份/编号/版本，提交只读冻结快照，不再读 detailProject 的实时 version/source_id。
  assert.match(view, /projectId: project\.id,\n    sourceId: project\.source_id,\n    version: Number\(project\.version\) \|\| 0,/)
  assert.match(view, /await reviseHistoricalProject\(snapshot\.sourceId, \{/)
  assert.match(view, /expected_version: snapshot\.version,/)
  assert.doesNotMatch(view, /await reviseHistoricalProject\(project\.source_id, \{/)
  // 能力变化时同时关闭更正表单并清理冻结快照。
  const capabilityWatch = view.slice(
    view.indexOf('watch([canCreateProject, nativeProjectEnabled, historicalProjectImportEnabled]'),
    view.indexOf('// 用途：关闭历史导入向导并复位在途标记'),
  )
  for (const statement of [
    'historicalImportOpen.value = false',
    'historicalBatchOpen.value = false',
    'historicalImportBusy.value = false',
    'historicalBatchBusy.value = false',
    'historicalReviseOpen.value = false',
  ]) {
    assert.ok(capabilityWatch.includes(statement), `能力变化时缺少 ${statement}`)
  }
})

// 用途：构造历史项目更正表单的受控上下文，供打开/提交函数共享同一组 ref。
// 参数：projectOverrides 覆盖详情项目字段。
// 返回值：上下文、写入记录与提示记录。
function mountRevision(projectOverrides = {}) {
  const writes = []
  const toasts = []
  const context = {
    canReviseHistorical: { value: true },
    detailProject: { value: {
      id: 'P-1', source_kind: 'HISTORICAL', source_id: 'HIST-1', version: 7,
      name: '历史项目', customer: '委托方', due: '2024-12-31', team: '一组', category: '等保测评',
      ...projectOverrides,
    } },
    historicalReviseForm: { value: { name: '', customer: '', due: '', team: '', category: '' } },
    historicalReviseSnapshot: { value: null },
    historicalReviseError: { value: '' },
    historicalReviseOpen: { value: false },
    saving: { value: false },
    formatUserError,
    reviseHistoricalProject: async (sourceID, payload) => { writes.push([sourceID, payload]); return {} },
    showToast: (message, tone) => { toasts.push([message, tone]) },
    loadWorkspace: async (options) => { writes.push(['loadWorkspace', options]) },
  }
  return { context, writes, toasts }
}

test('更正表单打开时冻结项目身份/编号/版本，SSE 刷新后仍按打开时版本提交', async () => {
  const { context, writes, toasts } = mountRevision()
  extractViewFunction('openHistoricalRevision', context)()
  assert.equal(context.historicalReviseOpen.value, true)
  assert.equal(context.historicalReviseError.value, '')
  // 跨 vm 上下文的对象原型不同，比较前按 JSON 归一化。
  assert.deepEqual(JSON.parse(JSON.stringify(context.historicalReviseForm.value)), {
    name: '历史项目', customer: '委托方', due: '2024-12-31', team: '一组', category: '等保测评',
  })
  assert.deepEqual(JSON.parse(JSON.stringify(context.historicalReviseSnapshot.value)), {
    projectId: 'P-1', sourceId: 'HIST-1', version: 7,
  })

  // 打开后并发刷新：detailProject 版本变大、历史编号变化，提交仍只能用打开时冻结的值。
  context.detailProject.value = { ...context.detailProject.value, version: 9, source_id: 'HIST-2' }
  context.historicalReviseForm.value = { name: ' 新名称 ', customer: '新单位', due: ' 2025-01-31 ', team: '', category: '等保测评' }
  await extractViewFunction('submitHistoricalRevision', context)()
  assert.equal(context.historicalReviseOpen.value, false)
  assert.equal(context.saving.value, false)
  assert.equal(context.historicalReviseSnapshot.value, null)
  assert.equal(writes.length, 2)
  assert.equal(writes[0][0], 'HIST-1')
  assert.deepEqual(JSON.parse(JSON.stringify(writes[0][1])), {
    name: '新名称', customer: '新单位', due: '2025-01-31', team: '', category: '等保测评', expected_version: 7,
  })
  assert.deepEqual(JSON.parse(JSON.stringify(writes[1])), ['loadWorkspace', { reportError: false }])
  assert.equal(toasts[0][0], '历史项目信息已更正')
})

test('更正表单打开后项目 ID 切换时阻止提交，版本冲突与能力门控行为保持可读', async () => {
  // 项目 ID 变了：不落库，给出可读错误并关闭表单要求重新打开。
  const switched = mountRevision()
  extractViewFunction('openHistoricalRevision', switched.context)()
  switched.context.detailProject.value = {
    ...switched.context.detailProject.value, id: 'P-2', source_id: 'HIST-2', version: 5,
  }
  switched.context.historicalReviseForm.value = { name: '新名称', customer: '新单位', due: '', team: '', category: '' }
  await extractViewFunction('submitHistoricalRevision', switched.context)()
  assert.equal(switched.writes.length, 0, '项目切换后不得发送更正请求')
  assert.equal(switched.context.historicalReviseOpen.value, false)
  assert.equal(switched.context.saving.value, false)
  assert.match(switched.context.historicalReviseError.value, /当前项目已切换/)
  assert.equal(switched.context.historicalReviseSnapshot.value, null)
  assert.equal(switched.toasts.length, 1)
  assert.equal(switched.toasts[0][1], 'error')

  // 版本冲突：保留已填内容与可读错误，不刷新工作区、不丢弃冻结快照。
  const conflict = mountRevision()
  extractViewFunction('openHistoricalRevision', conflict.context)()
  conflict.context.historicalReviseForm.value = { name: '新名称', customer: '新单位', due: '', team: '', category: '' }
  conflict.context.reviseHistoricalProject = async () => { throw new Error('数据已被其他操作更新') }
  await extractViewFunction('submitHistoricalRevision', conflict.context)()
  assert.equal(conflict.context.historicalReviseOpen.value, true)
  assert.equal(conflict.context.historicalReviseError.value, '数据已被其他操作更新')
  assert.equal(conflict.writes.length, 0)
  assert.equal(conflict.context.saving.value, false)
  assert.deepEqual(JSON.parse(JSON.stringify(conflict.context.historicalReviseSnapshot.value)), {
    projectId: 'P-1', sourceId: 'HIST-1', version: 7,
  })

  // 没有更正能力时直接拒绝打开，不产生快照。
  const denied = mountRevision()
  denied.context.canReviseHistorical.value = false
  extractViewFunction('openHistoricalRevision', denied.context)()
  assert.equal(denied.context.historicalReviseOpen.value, false)
  assert.equal(denied.context.historicalReviseSnapshot.value, null)
})

// 用途：构造 closeActiveOverlay 所需页面 ref 集合，供 Esc 在途守卫测试注入子组件上报的 busy。
// 参数：overrides 覆盖需要打开或置忙的弹层状态。
// 返回值：可交给 extractViewFunction 的上下文对象。
function overlayContext(overrides = {}) {
  return {
    saving: { value: false },
    closureSaving: { value: false },
    historicalImportBusy: { value: false },
    historicalBatchBusy: { value: false },
    openMulti: { value: '' },
    resourceUsageDialog: { value: null },
    planEquipmentPickerOpen: { value: false },
    operationDetail: { value: null },
    configEditorOpen: { value: false },
    overrideDialog: { value: null },
    categoryDialog: { value: null },
    capabilityDialog: { value: null },
    adjustOpen: { value: false },
    closureOpen: { value: false },
    historicalReviseOpen: { value: false },
    historicalBatchOpen: { value: false },
    historicalImportOpen: { value: false },
    nativeCreateOpen: { value: false },
    qualificationImportOpen: { value: false },
    equipmentImportOpen: { value: false },
    detectionCategoryImportOpen: { value: false },
    createOpen: { value: false },
    notificationOpen: { value: false },
    kpiSettingsOpen: { value: false },
    closeResourceUsage: () => {},
    closeSupplementClosure: () => {},
    closeNotifications: () => {},
    dismissKpiSettings: () => {},
    ...overrides,
  }
}

test('历史导入提交在途时 Esc 不关闭向导，提交结束释放 busy 后恢复可关闭', async () => {
  let resolveImport
  const context = overlayContext({ historicalImportOpen: { value: true } })
  const closeActiveOverlay = extractViewFunction('closeActiveOverlay', context)
  const dialog = mountImportDialog({
    onEmit: ([name, payload]) => { if (name === 'busy') context.historicalImportBusy.value = payload },
    importProjects: () => new Promise((resolve) => { resolveImport = resolve }),
  })
  dialog.projectsFile.value = { name: 'projects.csv', size: 16, lastModified: 1 }
  dialog.itemsFile.value = { name: 'service_items.csv', size: 16, lastModified: 1 }
  dialog.preview.value = { valid: 1, invalid: 0, rows: [{ row_no: 2, source_id: 'HIST-1', name: '项目', status: 'READY', item_count: 1 }] }

  const pending = dialog.commit()
  assert.equal(dialog.busy.value, true)
  assert.equal(context.historicalImportBusy.value, true)
  assert.equal(closeActiveOverlay(), false, '导入提交在途时 Esc 不得关闭')
  assert.equal(context.historicalImportOpen.value, true, '导入对话框不得被卸载')

  resolveImport({ imported: 1, skipped: 0, rows: [{ row_no: 2, status: 'IMPORTED' }] })
  await pending
  assert.equal(dialog.busy.value, false)
  assert.equal(context.historicalImportBusy.value, false)
  assert.ok(dialog.events.some(([name]) => name === 'completed'))
  assert.equal(closeActiveOverlay(), true, '提交完成、busy 释放后 Esc 恢复关闭')
  assert.equal(context.historicalImportOpen.value, false)
})

test('批次撤销在途时 Esc 不关闭批次对话框，撤销结束释放 busy 后恢复可关闭', async () => {
  let resolveRevert
  const context = overlayContext({ historicalBatchOpen: { value: true } })
  const closeActiveOverlay = extractViewFunction('closeActiveOverlay', context)
  const dialog = mountBatchDialog({
    onEmit: ([name, payload]) => { if (name === 'busy') context.historicalBatchBusy.value = payload },
    listBatches: async () => ({ items: [{ id: 'B1', status: 'COMMITTED', total_projects: 1, total_items: 2 }], total: 1, page: 1, page_size: 20 }),
    revertBatch: () => new Promise((resolve) => { resolveRevert = resolve }),
  })
  dialog.batches.value = [{ id: 'B1', status: 'COMMITTED', total_projects: 1, total_items: 2 }]

  const pending = dialog.revert(dialog.batches.value[0])
  assert.equal(dialog.revertingID.value, 'B1')
  assert.equal(context.historicalBatchBusy.value, true)
  assert.equal(closeActiveOverlay(), false, '批次撤销在途时 Esc 不得关闭')
  assert.equal(context.historicalBatchOpen.value, true, '批次对话框不得被卸载')

  resolveRevert({ batch_id: 'B1', reverted_projects: 1, reverted_items: 2 })
  await pending
  assert.equal(dialog.revertingID.value, '')
  assert.equal(context.historicalBatchBusy.value, false)
  assert.ok(dialog.events.some(([name]) => name === 'reverted'))
  assert.equal(closeActiveOverlay(), true, '撤销完成、busy 释放后 Esc 恢复关闭')
  assert.equal(context.historicalBatchOpen.value, false)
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

test('历史导入开关 API：读取走 GET，切换走 PUT 并原样序列化版本载荷', async () => {
  const getBody = api.match(/export function getHistoricalImportSetting\(\) \{[\s\S]*?\n\}/)?.[0]
  assert.ok(getBody, '缺少历史导入开关读取 API')
  const reads = []
  const get = new Function('request', `${getBody.replace('export ', '')}; return getHistoricalImportSetting`)(
    async (url, options) => { reads.push([url, options]); return { enabled: true, version: 2 } })
  const readResult = await get()
  assert.equal(reads[0][0], '/history-import/setting')
  assert.equal(reads[0][1], undefined)
  assert.deepEqual(readResult, { enabled: true, version: 2 })

  const setBody = api.match(/export function setHistoricalImportSetting\(payload\) \{[\s\S]*?\n\}/)?.[0]
  assert.ok(setBody, '缺少历史导入开关写入 API')
  const writes = []
  const set = new Function('request', `${setBody.replace('export ', '')}; return setHistoricalImportSetting`)(
    async (url, options) => { writes.push([url, options]); return {} })
  const payload = { enabled: true, expected_version: 2 }
  await set(payload)
  assert.equal(writes[0][0], '/history-import/setting')
  assert.equal(writes[0][1].method, 'PUT')
  assert.equal(writes[0][1].body, JSON.stringify(payload))
  assert.deepEqual(JSON.parse(writes[0][1].body), payload)
})

// 用途：构造历史项目导入运行开关读取/切换的受控上下文，注入接口、确认与刷新桩件。
// 参数：overrides 覆盖能力位、初始设置、读写实现、确认结果与能力刷新行为。
// 返回值：可交给 extractViewFunction 的上下文、真实实现函数与调用记录。
function mountHistoricalImportSetting(overrides = {}) {
  const calls = { get: 0, set: [], refresh: 0, confirm: 0, toasts: [] }
  const scopeState = { seq: 0 }
  const context = {
    historicalImportCapability: { value: overrides.capability ?? true },
    historicalImportSetting: { value: overrides.setting ?? null },
    historicalImportSettingBusy: { value: false },
    historicalImportSettingError: { value: '' },
    historicalImportSettingScope: {
      begin(key) { scopeState.seq += 1; return { scope: 1, key, seq: scopeState.seq } },
      isCurrent(ticket) { return ticket.scope === 1 && ticket.seq === scopeState.seq },
      invalidate() { scopeState.seq += 1 },
    },
    getHistoricalImportSetting: async () => {
      calls.get += 1
      if (overrides.getSetting) return overrides.getSetting(calls.get)
      return overrides.readSetting ?? {
        enabled: true, version: 3, updated_by: 'admin', updated_at: '2026-12-15T03:00:00Z', capability_enabled: true,
      }
    },
    setHistoricalImportSetting: async (payload) => {
      calls.set.push(payload)
      if (overrides.setSetting) return overrides.setSetting(payload)
      return {
        enabled: payload.enabled, version: payload.expected_version + 1,
        updated_by: 'admin', updated_at: '2026-12-15T03:10:00Z', capability_enabled: true,
      }
    },
    refreshProjectCreationCapabilities: async () => { calls.refresh += 1; await overrides.refresh?.() },
    askConfirm: async () => { calls.confirm += 1; return overrides.confirm ? overrides.confirm() : true },
    showToast: (message, tone) => { calls.toasts.push([message, tone]) },
    formatUserError,
  }
  const load = extractViewFunction('loadHistoricalImportSetting', context)
  context.loadHistoricalImportSetting = load
  const toggle = extractViewFunction('toggleHistoricalImportSetting', context)
  return { context, load, toggle, calls }
}

test('超级管理员读取运行开关成功后可显示开关，导入入口仍按生效值门控', async () => {
  const { context, load, calls } = mountHistoricalImportSetting()
  await load()
  assert.equal(calls.get, 1)
  assert.equal(context.historicalImportSettingError.value, '')
  assert.deepEqual(JSON.parse(JSON.stringify(context.historicalImportSetting.value)), {
    enabled: true, version: 3, updated_by: 'admin', updated_at: '2026-12-15T03:00:00Z', capability_enabled: true,
  })

  // 开关在 PageHead 操作区、紧邻「导入历史项目」，按能力位 + 已读取设置同时门控。
  const actionsStart = view.indexOf('<template #actions>')
  const actionsEnd = view.indexOf('</PageHead>', actionsStart)
  const actions = view.slice(actionsStart, actionsEnd)
  assert.match(actions, /v-if="activeSection === 'projects' && historicalImportCapability && historicalImportSetting"/)
  assert.match(actions, /role="switch"/)
  assert.match(actions, /:aria-checked="historicalImportSetting\.enabled === true"/)
  assert.match(actions, /:disabled="historicalImportSettingBusy"/)
  assert.match(actions, /@click="toggleHistoricalImportSetting"/)
  assert.match(actions, /历史项目导入：\{\{ historicalImportSetting\.enabled \? '已开启' : '已关闭' \}\}/)
  const toggleAt = actions.indexOf('@click="toggleHistoricalImportSetting"')
  const importAt = actions.indexOf('@click="historicalImportOpen = true"')
  assert.ok(toggleAt >= 0 && importAt > toggleAt, '运行开关应位于工具栏且紧邻导入历史项目按钮')
  // 授权复核会重跑能力读取：按授权范围键去重，避免 403 触发授权复核后反复读取设置。
  assert.match(view, /watch\(\[historicalImportCapability, \(\) => authorizationScopeKey\(session\.value\)\]/)
  // 导入/批次入口继续按 historicalImportEnabled 生效值门控，不改用能力位或设置对象。
  assert.match(actions, /<button v-if="activeSection === 'projects' && canCreateProject && historicalProjectImportEnabled" class="pm-button" @click="historicalImportOpen = true">＋ 导入历史项目<\/button>/)
  assert.match(actions, /<button v-if="activeSection === 'projects' && canCreateProject && historicalProjectImportEnabled" class="pm-button" @click="historicalBatchOpen = true">导入批次<\/button>/)
})

test('读取开关 403 视为非超级管理员：静默隐藏开关且不显示错误', async () => {
  const { context, load, calls } = mountHistoricalImportSetting({
    getSetting: async () => { throw Object.assign(new Error('资源不在当前授权数据范围内'), { status: 403, code: 'PM_SCOPE_FORBIDDEN' }) },
  })
  await load()
  assert.equal(calls.get, 1)
  assert.equal(context.historicalImportSetting.value, null)
  assert.equal(context.historicalImportSettingError.value, '')
  // 模板只在已读到设置时渲染开关：setting 为 null 即隐藏，且没有 403 报错文案。
  assert.match(view, /v-if="activeSection === 'projects' && historicalImportCapability && historicalImportSetting"/)
})

test('读取开关的非 403 失败以可读原因展示，不泄露原始错误', async () => {
  const { context, load } = mountHistoricalImportSetting({
    getSetting: async () => { throw new Error('<html>gateway</html>') },
  })
  await load()
  assert.equal(context.historicalImportSetting.value, null)
  assert.match(context.historicalImportSettingError.value, /历史项目导入开关读取失败/)
  assert.doesNotMatch(context.historicalImportSettingError.value, /<html>/)
  assert.match(view, /<section v-if="historicalImportSettingError" class="pm-contract-warning" role="alert">/)
})

test('部署能力位关闭时不显示开关也不请求设置；残留设置会被清空', async () => {
  const { context, load, calls } = mountHistoricalImportSetting({ capability: false })
  await load()
  assert.equal(calls.get, 0)
  assert.equal(context.historicalImportSetting.value, null)
  assert.equal(context.historicalImportSettingError.value, '')

  const stale = mountHistoricalImportSetting({ capability: false, setting: { enabled: true, version: 1 } })
  await stale.load()
  assert.equal(stale.calls.get, 0)
  assert.equal(stale.context.historicalImportSetting.value, null)
  assert.match(view, /v-if="activeSection === 'projects' && historicalImportCapability && historicalImportSetting"/)
})

test('切换开关先二次确认，带 expected_version 提交，成功后更新状态、刷新生效能力并回读', async () => {
  const initial = { enabled: false, version: 3, updated_by: 'admin', updated_at: '2026-12-15T03:00:00Z', capability_enabled: true }
  let current = initial
  const { context, toggle, calls } = mountHistoricalImportSetting({
    setting: initial,
    getSetting: async () => current,
    setSetting: async (payload) => {
      current = { ...initial, enabled: payload.enabled, version: payload.expected_version + 1 }
      return current
    },
  })
  await toggle()
  assert.equal(calls.confirm, 1)
  assert.equal(calls.set.length, 1)
  assert.deepEqual(JSON.parse(JSON.stringify(calls.set[0])), { enabled: true, expected_version: 3 })
  assert.equal(calls.refresh, 1, '切换成功后必须刷新项目创建能力生效值')
  assert.equal(calls.get, 1, '刷新能力后应回读最新设置')
  assert.equal(calls.toasts[0][0], '历史项目导入已开启')
  assert.equal(context.historicalImportSetting.value.enabled, true)
  assert.equal(context.historicalImportSetting.value.version, 4)
  assert.equal(context.historicalImportSettingBusy.value, false)
  assert.equal(context.historicalImportSettingError.value, '')

  // 取消确认时不写服务端，不刷新能力，也不改变现有状态。
  const cancelled = mountHistoricalImportSetting({ setting: initial, confirm: () => false })
  await cancelled.toggle()
  assert.equal(cancelled.calls.confirm, 1)
  assert.equal(cancelled.calls.set.length, 0)
  assert.equal(cancelled.calls.refresh, 0)
  assert.equal(cancelled.calls.get, 0)
  assert.equal(cancelled.context.historicalImportSetting.value.enabled, false)

  // 已开启时再次切换应提交 enabled=false，并用返回的新版本更新状态。
  const enabledInitial = { enabled: true, version: 8, updated_by: 'admin', updated_at: '2026-12-15T03:00:00Z', capability_enabled: true }
  let enabledCurrent = enabledInitial
  const disabling = mountHistoricalImportSetting({
    setting: enabledInitial,
    getSetting: async () => enabledCurrent,
    setSetting: async (payload) => {
      enabledCurrent = { ...enabledInitial, enabled: payload.enabled, version: payload.expected_version + 1 }
      return enabledCurrent
    },
  })
  await disabling.toggle()
  assert.deepEqual(JSON.parse(JSON.stringify(disabling.calls.set[0])), { enabled: false, expected_version: 8 })
  assert.equal(disabling.context.historicalImportSetting.value.enabled, false)
  assert.equal(disabling.context.historicalImportSetting.value.version, 9)
  assert.equal(disabling.calls.toasts[0][0], '历史项目导入已关闭')
})

test('切换遇 409 版本冲突：提示已被其他管理员修改并回读最新设置', async () => {
  const initial = { enabled: false, version: 3, updated_by: 'admin', updated_at: '2026-12-15T03:00:00Z', capability_enabled: true }
  const latest = { enabled: true, version: 4, updated_by: 'other-admin', updated_at: '2026-12-15T03:05:00Z', capability_enabled: true }
  const { context, toggle, calls } = mountHistoricalImportSetting({
    setting: initial,
    getSetting: async () => latest,
    setSetting: async () => { throw Object.assign(new Error('资源状态已被其他操作修改，请刷新后重试'), { status: 409, code: 'PM_STATE_CONFLICT' }) },
  })
  await toggle()
  assert.equal(calls.set.length, 1)
  assert.equal(calls.refresh, 0, '冲突时开关未生效，不应刷新能力')
  assert.equal(calls.get, 1, '409 后必须回读最新设置')
  assert.equal(context.historicalImportSettingError.value, '已被其他管理员修改，请刷新后重试')
  assert.deepEqual(JSON.parse(JSON.stringify(context.historicalImportSetting.value)), latest)
  assert.equal(context.historicalImportSettingBusy.value, false)
})

test('切换失败不乐观更新：普通失败展示可读原因，能力位关闭失败刷新能力', async () => {
  const initial = { enabled: true, version: 6, updated_by: 'admin', updated_at: '2026-12-15T03:00:00Z', capability_enabled: true }
  const failed = mountHistoricalImportSetting({
    setting: initial,
    setSetting: async () => { throw new Error('<html>gateway</html>') },
  })
  await failed.toggle()
  assert.equal(failed.calls.set.length, 1)
  assert.equal(failed.calls.refresh, 0)
  assert.equal(failed.context.historicalImportSetting.value.enabled, true)
  assert.match(failed.context.historicalImportSettingError.value, /历史项目导入开关保存失败/)
  assert.doesNotMatch(failed.context.historicalImportSettingError.value, /<html>/)
  assert.equal(failed.context.historicalImportSettingBusy.value, false)

  const disabled = mountHistoricalImportSetting({
    setting: initial,
    setSetting: async () => {
      throw Object.assign(new Error('历史项目导入能力未开启（需部署配置 PROJECT_HISTORICAL_IMPORT_ENABLED=true）'), { status: 412, code: 'PM_PRECONDITION_FAILED' })
    },
  })
  await disabled.toggle()
  assert.equal(disabled.calls.refresh, 1, '能力位关闭后应刷新能力')
  assert.match(disabled.context.historicalImportSettingError.value, /数据已被修改或当前状态不允许此操作|历史项目导入能力未开启/)
  assert.doesNotMatch(disabled.context.historicalImportSettingError.value, /PROJECT_HISTORICAL_IMPORT_ENABLED|<html>/)
  assert.equal(disabled.context.historicalImportSettingBusy.value, false)
})
