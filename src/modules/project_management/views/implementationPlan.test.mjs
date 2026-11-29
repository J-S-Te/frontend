import { AUTHORIZATION_REFRESH_HEADERS, createAuthorizationSnapshotReader }
  from '../../shared/authz/authorizationSnapshot.js'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'
import { computed, effectScope, nextTick, ref, watch } from 'vue'
import { formatUserError } from '../../shared/utils/userError.js'
import { formatBusinessDate } from '../../shared/utils/businessTime.js'
import { attachStructuredContext } from '../../platform/shared/api/requestContext.js'
import { normalizeAuthorizationSession, principalIdentityID, shouldStartSubsystemLogin } from '../../shared/authz/sessionCompatibility.js'
import { datetimeLocalToInstant, toDateTimeLocal, planPersonnelFor, planPersonnelRows, planEquipmentFor, isEmbeddedPenetrationItem, travelTravelerDefaults } from '../projectDisplay.js'

const view = await readFile(new URL('./ProjectManagementView.vue', import.meta.url), 'utf8')
const api = (await readFile(new URL('../api/projectManagement.js', import.meta.url), 'utf8'))
  .replace(/^import\s[\s\S]*?from ['"][^'"]+['"]\n/gm, '')
  .replaceAll('import.meta.env', '({})').replace(/^export /gm, '')

function section(start, end) {
  const offset = view.indexOf(start)
  const limit = view.indexOf(end, offset)
  assert.ok(offset >= 0 && limit > offset, `无法读取组件行为：${start}`)
  return view.slice(offset, limit)
}

// 用途：装配真实 API 源码及共享授权读取依赖，保留既有测试网络边界。
// 参数：status 为计划提交接口的 HTTP 状态，默认成功。
// 返回值：真实计划操作上下文、请求及提示记录和刷新次数。
function workspace({ status = 200 } = {}) {
  const requests = [], toasts = []
  let refreshes = 0
  const context = {
    createAuthorizationSnapshotReader, AUTHORIZATION_REFRESH_HEADERS,
    computed, ref, watch, FormData, Response, formatUserError, attachStructuredContext,
    normalizeAuthorizationSession, principalIdentityID, shouldStartSubsystemLogin,
    selectedServiceItem: ref(null), selectedServiceItems: ref([]),
    activeSection: ref('planning'),
    planningBlocked: ref(null), signaturePadKey: ref(0), saving: ref(false),
    datetimeLocalToInstant, toDateTimeLocal, planPersonnelFor, planPersonnelRows, planEquipmentFor, isEmbeddedPenetrationItem, travelTravelerDefaults,
    // 出行人员默认值依赖能力目录（档案编号→平台 user_id 映射）；沙箱内为空即回落指派团队。
    capabilities: ref([]),
    formatBusinessDate,
    loadWorkspace: async () => { refreshes++ },
    // 写成功后的工作区刷新统一走 refreshAfterWrite（保存/刷新分离）。
    refreshAfterWrite: async () => { refreshes++ },
    showToast: (message, tone) => toasts.push({ message, tone }),
    fetch: async (url, options) => {
      requests.push({ url, ...options, payload: JSON.parse(options.body) })
      const body = status === 200 ? { data: { status: '待实施' } }
        : { code: 'PM_RESOURCE_CONFLICT', message: '数据已更新，请刷新后重试' }
      return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
    },
  }
  // 执行真实组件状态、回填和提交函数，保留真实 API 序列化；只替换网络与工作区刷新。
  const init = section('const operationForm = ref(', 'const pendingFieldSyncCount = ref(')
  const personnelWatcher = 'watch([activeSection, selectedServiceItem],'
  const scope = effectScope()
  scope.run(() => vm.runInNewContext([
    api, init,
    section('const planningWindow = computed(', 'const serviceFlow = computed('),
    section('function fillOperationForm(item)', 'function updatePenetrationPackage('),
    section('function removePlanPersonnel(index)', 'function toggleServiceItem('),
    section('async function runOperation(kind)', 'async function revokeSelectedAssignment('),
    section(personnelWatcher, '// 工作区成功刷新后'),
    'this.form = operationForm; this.fill = fillOperationForm; this.run = runOperation;',
    'this.setPersonnel = setPlanPersonnelSelected;',
    'this.editPersonnelDate = typeof editPlanPersonnelDate === "function" ? editPlanPersonnelDate : null;',
  ].join('\n'), context))
  return { context, requests, toasts, stop: () => scope.stop(), get refreshes() { return refreshes } }
}

function select(w, item = {}) {
  const row = { id: 'SI/1', version: 7, test_mode: 'STANDARD', team_lead_id: 'lead-1', project_manager_id: 'manager-1', engineer_ids: ['engineer-1'], ...item }
  w.context.selectedServiceItem.value = row
  w.context.fill(row)
  w.context.form.value.plannedStart = '2026-10-22T09:00'
  w.context.form.value.plannedEnd = '2026-10-22T18:00'
}

test('现场计划初始为空字符串，可直接提交空文本', async () => {
  const w = workspace()
  assert.equal(w.context.form.value.sitePlan, '')
  select(w)
  await w.context.run('planning')
  assert.equal(w.requests.length, 1)
  assert.equal(w.requests[0].payload.site_plan, '')
})

test('选择服务项时回显该项已保存的现场计划', () => {
  const w = workspace()
  select(w, { implementation_plan: { site_plan: 'A 项已保存的现场步骤' } })
  assert.equal(w.context.form.value.sitePlan, 'A 项已保存的现场步骤')
})

test('从有草稿的服务项切到无计划项时清空现场计划', async () => {
  const w = workspace()
  select(w)
  w.context.form.value.sitePlan = '仅属于 A 的未提交草稿'
  select(w, { id: 'SI-B', version: 3 })
  assert.equal(w.context.form.value.sitePlan, '')
  await w.context.run('planning')
  assert.equal(w.requests[0].url, '/project_management/api/v1/service-items/SI-B/implementation-plan')
  assert.equal(w.requests[0].payload.site_plan, '')
})

test('切到已有计划项时用目标项现场计划覆盖上一项草稿', () => {
  const w = workspace()
  select(w)
  w.context.form.value.sitePlan = 'A 项草稿'
  select(w, { id: 'SI-B', implementation_plan: { site_plan: 'B 项已保存计划' } })
  assert.equal(w.context.form.value.sitePlan, 'B 项已保存计划')
})

test('发布普通实施计划的实际 JSON 包含现场计划及原有版本和人员字段', async () => {
  const w = workspace()
  select(w)
  w.context.form.value.sitePlan = '现场核对\n步骤包含 "引号" 与 <标签>，按原文本保存。'
  await w.context.run('planning')
  assert.equal(w.requests.length, 1)
  const request = w.requests[0]
  assert.equal(request.url, '/project_management/api/v1/service-items/SI%2F1/implementation-plan')
  assert.equal(request.method, 'POST')
  assert.equal(request.credentials, 'include')
  assert.equal(request.payload.site_plan, '现场核对\n步骤包含 "引号" 与 <标签>，按原文本保存。')
  assert.equal(request.payload.expected_version, 7)
  // datetime-local 里的 09:00 是北京墙钟，等价 UTC 01:00；不能按宿主机本地时区解释。
  assert.equal(request.payload.planned_start, '2026-10-22T01:00:00.000Z')
  assert.deepEqual(request.payload.personnel, [
    { resource_type: 'PERSON', resource_id: 'lead-1', window_start: '2026-10-22', window_end: '2026-10-22', note: '' },
    { resource_type: 'PERSON', resource_id: 'manager-1', window_start: '2026-10-22', window_end: '2026-10-22', note: '' },
    { resource_type: 'PERSON', resource_id: 'engineer-1', window_start: '2026-10-22', window_end: '2026-10-22', note: '' },
  ])
  assert.equal(w.refreshes, 1)
  assert.ok(w.toasts.some((toast) => toast.message === '实施计划已发布'))
})

test('已有计划按北京时间回显缺省人员日期，并保留已保存的个人时段', (t) => {
  const w = workspace()
  t.after(w.stop)
  w.context.fill({
    planned_start: '2026-10-21T17:30:00Z',
    planned_end: '2026-10-25T02:00:00Z',
    implementation_plan: { personnel: [
      { resource_id: 'lead-1' },
      { resource_id: 'engineer-1', window_start: '2026-10-23', window_end: '2026-10-24' },
    ] },
  })
  const form = w.context.form.value
  assert.equal(form.personnel[0].windowStart, '2026-10-22')
  assert.equal(form.personnel[0].windowEnd, '2026-10-25')
  form.plannedEnd = '2026-10-26T18:00'
  assert.equal(form.personnel[0].windowEnd, '2026-10-26')
  assert.equal(form.personnel[1].windowStart, '2026-10-23')
  assert.equal(form.personnel[1].windowEnd, '2026-10-24')
})

test('各人各端独立跟随计划，发布保留手动日期和全程留空', async (t) => {
  const w = workspace()
  t.after(w.stop)
  select(w)
  const form = w.context.form.value
  const [lead, manager, engineer] = form.personnel
  assert.equal(lead.windowStart, '2026-10-22')
  form.plannedEnd = '2026-10-25T18:00'
  w.context.editPersonnelDate(lead, 'windowStart', '2026-10-23')
  w.context.editPersonnelDate(manager, 'windowStart', '')
  w.context.editPersonnelDate(manager, 'windowEnd', '')
  form.plannedStart = '2026-10-21T09:00'
  form.plannedEnd = '2026-10-26T18:00'
  assert.equal(engineer.windowStart, '2026-10-21')
  assert.equal(engineer.windowEnd, '2026-10-26')
  await w.context.run('planning')
  assert.deepEqual(w.requests[0].payload.personnel.map((row) => [
    row.window_start, row.window_end,
  ]), [['2026-10-23', '2026-10-26'], ['', ''], ['2026-10-21', '2026-10-26']])
})

test('现场计划在既有 5000 字上限内不截断', async () => {
  const w = workspace()
  select(w)
  w.context.form.value.sitePlan = '计'.repeat(5000)
  await w.context.run('planning')
  assert.equal(w.requests[0].payload.site_plan, '计'.repeat(5000))
})

test('同一项目下两个服务项分别勾选和发布，不覆盖对方的名单', async () => {
  const w = workspace()
  assert.equal(typeof w.context.setPersonnel, 'function', '实施计划需要可取消和重新勾选的人员选择操作')
  const itemA = { id: 'SI-A', project_id: 'PJ-SHARED', engineer_ids: ['engineer-a'] }
  const itemB = { id: 'SI-B', project_id: 'PJ-SHARED', version: 3, engineer_ids: ['engineer-b'] }
  const currentPersonnel = () => Array.from(w.context.form.value.personnel, (row) => row.resourceID)

  select(w, itemA)
  assert.deepEqual(currentPersonnel(), ['lead-1', 'manager-1', 'engineer-a'])
  w.context.setPersonnel('engineer-a', false)
  w.context.setPersonnel('engineer-b', true)
  assert.deepEqual(currentPersonnel(), ['lead-1', 'manager-1'])

  select(w, itemB)
  assert.deepEqual(currentPersonnel(), ['lead-1', 'manager-1', 'engineer-b'])
  w.context.setPersonnel('lead-1', false)

  select(w, itemA)
  assert.deepEqual(currentPersonnel(), ['lead-1', 'manager-1'])
  w.context.setPersonnel('engineer-a', true)
  w.context.setPersonnel('engineer-a', true)
  w.context.setPersonnel('manager-1', false)
  await w.context.run('planning')

  select(w, itemB)
  assert.deepEqual(currentPersonnel(), ['manager-1', 'engineer-b'])
  await w.context.run('planning')

  assert.deepEqual(w.requests.map(({ url, payload }) => ({ url, version: payload.expected_version, ids: payload.personnel.map((row) => row.resource_id) })), [
    { url: '/project_management/api/v1/service-items/SI-A/implementation-plan', version: 7, ids: ['lead-1', 'engineer-a'] },
    { url: '/project_management/api/v1/service-items/SI-B/implementation-plan', version: 3, ids: ['manager-1', 'engineer-b'] },
  ])
})

test('取消全部人员时阻止发布，重新勾选一人后可发布', async () => {
  const w = workspace()
  assert.equal(typeof w.context.setPersonnel, 'function')
  select(w)
  for (const id of ['lead-1', 'manager-1', 'engineer-1']) w.context.setPersonnel(id, false)
  await w.context.run('planning')
  assert.equal(w.requests.length, 0)
  assert.ok(w.toasts.some(({ message }) => message === '请至少添加一名实施人员'))
  w.context.setPersonnel('engineer-1', true)
  await w.context.run('planning')
  assert.deepEqual(w.requests[0].payload.personnel.map((row) => row.resource_id), ['engineer-1'])
})

test('工作区重新读取后，只在当前服务项版本实际变化时重载人员名单', async () => {
  const w = workspace()
  assert.equal(typeof w.context.setPersonnel, 'function')
  select(w)
  await nextTick()
  w.context.setPersonnel('engineer-1', false)
  const item = w.context.selectedServiceItem.value
  w.context.selectedServiceItem.value = { ...item }
  await nextTick()
  assert.deepEqual(Array.from(w.context.form.value.personnel, (row) => row.resourceID), ['lead-1', 'manager-1'])
  w.context.selectedServiceItem.value = { ...item, version: 8, engineer_ids: ['engineer-reassigned'] }
  await nextTick()
  assert.deepEqual(Array.from(w.context.form.value.personnel, (row) => row.resourceID), ['lead-1', 'manager-1', 'engineer-reassigned'])
})

test('补齐现场计划传输仍保留计划前置条件和独立渗透合规拦截', async () => {
  const blocked = workspace()
  select(blocked)
  blocked.context.planningBlocked.value = { reason: '请先完成能力校验' }
  await blocked.context.run('planning')
  assert.equal(blocked.requests.length, 0)
  assert.ok(blocked.toasts.some((toast) => toast.message === '请先完成能力校验'))
  const penetration = workspace()
  select(penetration, { test_mode: 'PENETRATION' })
  penetration.context.form.value.sitePlan = '现场计划不能代替专项合规资料'
  await penetration.context.run('planning')
  assert.equal(penetration.requests.length, 0)
  assert.ok(penetration.toasts.some((toast) => toast.message.includes('请补充渗透测试专项合规要素')))
})

test('旧版本计划被拒绝后刷新工作区，不重试或提示发布成功', async () => {
  const w = workspace({ status: 409 })
  select(w)
  w.context.form.value.sitePlan = '版本冲突时仍属于当前项的草稿'
  await w.context.run('planning')
  assert.equal(w.requests.length, 1)
  assert.equal(w.requests[0].payload.site_plan, '版本冲突时仍属于当前项的草稿')
  assert.equal(w.requests[0].payload.expected_version, 7)
  assert.equal(w.refreshes, 1)
  assert.equal(w.context.saving.value, false)
  assert.ok(w.toasts.some((toast) => toast.tone === 'error'))
  assert.ok(!w.toasts.some((toast) => toast.message === '实施计划已发布'))
})
