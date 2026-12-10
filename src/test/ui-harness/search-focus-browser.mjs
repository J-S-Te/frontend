// 搜索框逐键焦点回归：真实页面视图 + 调度替身，不连接业务后端、不写业务数据。
//
// 背景：现场反馈搜索框每输入一个字就自动检索，随后光标丢失，必须再用鼠标点一次
// 才能输入第二个字。静态阅读未能在模板层找到「把输入框 v-if 掉」的路径，因此这里用
// 真实浏览器复现，并把失焦机制归入三类之一：
//   A 重挂载   —— 输入节点被替换（同一节点引用失效 / 原节点脱离文档）
//   B 被禁用   —— 节点仍在文档中，但 activeElement 落到 body（disabled/inert 翻转）
//   C 焦点转移 —— 节点与值都正常，但 activeElement 变成别的元素
//
// 用法：
//   CHROMIUM_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
//     node src/test/ui-harness/search-focus-browser.mjs
//
// 退出码 0 = 连续输入保持焦点且检索被防抖合并；非 0 = 复现到失焦，并打印归因。
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { parse, compileScript, compileStyle } from '@vue/compiler-sfc'
import { chromium } from 'playwright-core'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const componentStyles = new Map()

// 目标站点：先用项目监控（筛选栏搜索框），后续可扩展其它站点。
const SITE = {
  key: 'monitoring',
  section: 'monitoring',
  inputSelector: 'input[placeholder="搜索项目 / 客户 / 团队"]',
  requestPrefix: '/project_management/api/v1',
}

// 路由替身：view 只依赖 useRoute/useRouter 的少量能力，用 reactive 模拟即可。
const routerStub = `import { h, reactive } from 'vue'
export const __route = reactive({ params: { section: 'dashboard' }, query: {} })
export function __setRoute(section, query = {}) {
  __route.params = { section }
  __route.query = query
  __route.fullPath = '/project_management/' + section
  __route.path = '/project_management/' + section
}
export function useRoute() { return __route }
export function useRouter() {
  return {
    push(to) {
      if (to?.name === 'project_management') __setRoute(to.params?.section || 'dashboard', to.query || {})
      else if (to?.params?.section) __setRoute(to.params.section, to.query || {})
      return Promise.resolve()
    },
    replace(to) {
      if (to?.name === 'project_management') __setRoute(to.params?.section || 'dashboard', to.query || {})
      else if (to?.params?.section) __setRoute(to.params.section, to.query || {})
      else {
        __route.query = to?.query || __route.query
        // 统计纯查询串导航次数：逐键输入必须被合并，否则每键一次导航会把页面拉回顶部。
        __route.replaceCount = (__route.replaceCount || 0) + 1
      }
      return Promise.resolve()
    },
  }
}
export function onBeforeRouteLeave() {}
export function onBeforeRouteUpdate() {}
export const NavigationFailureType = { aborted: 4, cancelled: 8, duplicated: 16 }
export const RouterLink = { props: ['to'], setup(_props, { slots }) { return () => h('a', {}, slots.default?.()) } }
`

const entry = `import { createApp } from 'vue'
import View from './src/modules/project_management/views/ProjectManagementView.vue'
import { __setRoute, __route, RouterLink } from 'vue-router'
import './src/modules/platform/shared/styles/main.css'
import './src/modules/platform/shared/styles/state.css'
import './src/modules/shared/styles/global-ux.css'
import './src/modules/project_management/styles/project-management.css'
window.__stubRoute = __route
window.__mountView = ({ section, query = {} }) => {
  __setRoute(section, query)
  const app = createApp(View)
  app.component('RouterLink', RouterLink)
  app.mount('#app')
  return app
}
`

const session = {
  tenant_id: 'tenant-demo', user_id: 'actor-pm', identity_id: 'actor-pm', subject_id: 'actor-pm',
  username: '张磊', display_name: '张磊',
  roles: ['admin', 'business_admin', 'project_manager', 'team_lead', 'engineer'],
  permissions: [
    'project.read', 'project.create', 'project.contract.import', 'project.decomposition.manage',
    'service_item.confirm', 'project.team.assign', 'project.team.revoke', 'project.execution.assign',
    'project.execution.revoke', 'project.implementation.plan', 'project.implementation.revoke',
    'project.field.execute', 'project.field.complete', 'project.deviation.report', 'project.deviation.review',
    'project.report.prepare', 'project.report.review', 'project.report.issue', 'project.report.archive',
    'project.special_method.review', 'project.resource.manage', 'project.resource.read',
    'project.device.manage', 'project.device.read', 'project_rule.manage', 'project.field_permission.manage',
    'project.capability_code.manage', 'project.rollback.request', 'project.rollback.approve',
  ],
  data_scopes: [{ type: 'TENANT', id: 'tenant-demo' }],
  authorization_revision: 12, catalog_version: 'v2026.11', idle_timeout_seconds: 3600,
}

const projects = [
  { id: 'PJ-2026-0823', source_kind: 'CONTRACT', source_id: 'HT-2026-0408', scope_version: 2, owner_org_id: 'org-1',
    name: '某银行股份 2026 年度测评项目', customer: '某银行股份有限公司', customer_id: 'C-001',
    contract: 'HT-2026-0408', contract_id: 'contract-0408', services: 22, category: '等保测评',
    team: '测评一组', manager: '张磊', status: '实施中', progress: 65, report_stage: '',
    due: '2026-08-15', created_at: '2026-05-10T09:00:00+08:00', updated_at: '2026-11-12T10:30:00+08:00',
    risk: false, version: 4 },
  { id: 'PJ-2026-0826', source_kind: 'CONTRACT', source_id: 'HT-2026-0410', scope_version: 1, owner_org_id: 'org-1',
    name: '某省政务云 2026 年度安全测评', customer: '某省政务云运营中心', customer_id: 'C-002',
    contract: 'HT-2026-0410', contract_id: 'contract-0410', services: 14, category: '渗透测试',
    team: '渗透测试组', manager: '王明', status: '报告编制', progress: 88, report_stage: 'COMPILING',
    due: '2026-07-25', created_at: '2026-06-01T09:00:00+08:00', updated_at: '2026-11-12T10:30:00+08:00',
    risk: false, version: 6 },
]

function jsonResponse(value) {
  return {
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ code: 'OK', message: 'ok', request_id: 'harness', data: value }),
  }
}

// 只读接口替身：pathname 已剥离模块前缀（如 /projects、/auth/me）。
// 监控筛选栏渲染所需给最小集合，其余一律空集合。
function projectFixture(pathname) {
  if (pathname === '/auth/me') return session
  // 栏目清单以服务端 navigation 为准；缺失时视图会静默回落到 dashboard。
  if (pathname === '/navigation') {
    return {
      sections: [
        'dashboard', 'monitoring', 'projects', 'decomposition', 'allocation', 'inbox',
        'planning', 'preparation', 'qualifications', 'equipment', 'assignments', 'methods',
        'implementation', 'exceptions', 'standards', 'reports', 'notifications',
      ],
      default_section: 'dashboard',
      roles: [],
      authorization_revision: 12,
      catalog_version: 'v2026.11',
    }
  }
  if (pathname.endsWith('/projects') || pathname.endsWith('/projects/board')) {
    return { items: projects, total: projects.length, page: 1, page_size: 20 }
  }
  if (pathname.endsWith('/dashboard')) {
    return { project_count: projects.length, service_items: 0, risk_projects: 0, in_flight: projects.length }
  }
  if (pathname.includes('/monitoring')) {
    return {
      snapshot: { total: projects.length, snapshot_version: 'v1', updated_at: '2026-11-12T10:30:00+08:00' },
      items: projects.map((project) => ({
        project,
        milestone: { current: '项目启动', next: '现场实施', done: 1, total: 4 },
        sla_items: [],
        resources: { conflict_items: 0 },
        latest_event: null,
      })),
      total: projects.length,
      page: 1,
    }
  }
  if (pathname.endsWith('/sla-overdue')) return { items: [], total: 0 }
  if (pathname.endsWith('/personnel') || pathname.endsWith('/users')) return { items: [], total: 0 }
  return { items: [], total: 0, page: 1 }
}

function platformFixture(pathname) {
  if (pathname === '/api/v1/auth/me') return session
  if (pathname === '/api/v1/notifications/inbox/unread-count') return { unread_count: 0 }
  if (pathname === '/api/v1/notifications/inbox') return { items: [], total: 0, page: 1 }
  return { items: [], total: 0 }
}

const stubPlugin = {
  name: 'search-focus-stubs',
  setup(builder) {
    builder.onResolve({ filter: /^vue-router$/ }, () => ({ path: 'vue-router', namespace: 'stub' }))
    builder.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: routerStub, loader: 'js', resolveDir: root }))
    builder.onLoad({ filter: /vue$/ }, async ({ path }) => {
      const { descriptor } = parse(await readFile(path, 'utf8'), { filename: path })
      const id = 'data-v-' + createHash('sha256').update(path).digest('hex').slice(0, 8)
      const script = compileScript(descriptor, {
        id,
        inlineTemplate: true,
        genDefaultAs: '__fixtureComponent',
        templateOptions: { compilerOptions: { scopeId: id } },
      })
      componentStyles.set(path, descriptor.styles.map((style) => compileStyle({
        source: style.content, filename: path, id, scoped: style.scoped,
      }).code).join(String.fromCharCode(10)))
      return {
        contents: script.content + String.fromCharCode(10) + '__fixtureComponent.__scopeId='
          + JSON.stringify(id) + ';export default __fixtureComponent;',
        loader: 'ts',
        resolveDir: fileURLToPath(new URL('.', 'file://' + path)),
      }
    })
  },
}

const result = await build({
  stdin: { contents: entry, resolveDir: root, sourcefile: 'search-focus-entry.js' },
  bundle: true, write: false, format: 'iife', platform: 'browser', outdir: 'out',
  define: { 'import.meta.env': '{}' }, alias: { '@': root + 'src' },
  loader: { '.css': 'css' }, plugins: [stubPlugin],
})
const js = result.outputFiles.find((file) => file.path.endsWith('.js'))?.text || ''
const css = result.outputFiles.find((file) => file.path.endsWith('.css'))?.text || ''
const scopedCss = [...componentStyles.values()].join(String.fromCharCode(10))
if (!js) throw new Error('search-focus fixture bundle incomplete')

const shell = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'
  + '<meta name="viewport" content="width=device-width, initial-scale=1">'
  + '<style>html,body{margin:0;background:#f0f2f5}' + css + scopedCss + '</style></head>'
  + '<body><div id="app"></div></body></html>'
const server = createServer((request, response) => {
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
  response.end(shell)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const origin = 'http://127.0.0.1:' + server.address().port

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
})

let exitCode = 0
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' })
  const pageErrors = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  page.on('console', (message) => { if (message.type() === 'error') pageErrors.push(message.text()) })

  let searchRequests = 0
  const requestLog = []
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    if (url.pathname === '/') return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: shell })
    if (url.pathname.endsWith('/stream')) {
      return route.fulfill({ status: 200, contentType: 'text/event-stream', body: ': fixture\n\n' })
    }
    if (url.pathname.startsWith(SITE.requestPrefix)) {
      if (url.searchParams.get('q') || url.searchParams.get('keyword')) searchRequests += 1
      const modulePath = url.pathname.slice(SITE.requestPrefix.length)
      requestLog.push(modulePath + (url.search || ''))
      return route.fulfill(jsonResponse(projectFixture(modulePath)))
    }
    return route.fulfill(jsonResponse(platformFixture(url.pathname)))
  })

  await page.goto(origin + '/', { waitUntil: 'load' })
  await page.addScriptTag({ content: js })
  await page.evaluate(({ site }) => { window.__mountView({ section: site.section }) }, { site: SITE })

  const input = page.locator(SITE.inputSelector)
  try {
    await input.waitFor({ state: 'visible', timeout: 8000 })
  } catch (error) {
    const diagnostics = await page.evaluate(() => ({
      inputs: [...document.querySelectorAll('input')].map((node) => node.getAttribute('placeholder') || '(no placeholder)'),
      text: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 1200),
      appHtmlLength: document.querySelector('#app')?.innerHTML.length ?? 0,
      stubRoute: window.__stubRoute ? { params: window.__stubRoute.params, query: window.__stubRoute.query } : null,
    }))
    console.error('[search-focus] 输入框未渲染，诊断：')
    console.error(JSON.stringify(diagnostics, null, 2))
    console.error('pageErrors=' + JSON.stringify(pageErrors.slice(0, 5), null, 2))
    console.error('requests=' + JSON.stringify([...new Set(requestLog)].slice(0, 20), null, 2))
    throw error
  }
  await page.waitForTimeout(600)

  // 记录焦点事件与原始节点引用，用于区分「重挂载 / 禁用 / 焦点转移」。
  await page.evaluate((selector) => {
    const node = document.querySelector(selector)
    window.__probe = { node, events: [] }
    const push = (type) => window.__probe.events.push({
      type,
      t: Math.round(performance.now()),
      connected: node ? node.isConnected : null,
    })
    document.addEventListener('focusin', (event) => { if (event.target === node) push('focusin') }, true)
    document.addEventListener('focusout', (event) => { if (event.target === node) push('focusout') }, true)
    window.__probeNode = node
  }, SITE.inputSelector)

  await input.click()
  const steps = []
  for (const char of ['某', '银', '行']) {
    await page.keyboard.type(char, { delay: 20 })
    // 防抖 250ms：必须等它真正发出检索并按响应重渲染后，再判断焦点是否还留在输入框。
    await page.waitForTimeout(320)
    const state = await page.evaluate((selector) => {
      const current = document.querySelector(selector)
      const original = window.__probeNode
      const active = document.activeElement
      return {
        value: current ? current.value : null,
        sameNode: current === original,
        originalConnected: !!(original && original.isConnected),
        activeTag: active ? active.tagName : null,
        activeIsCurrentInput: !!current && active === current,
        activePlaceholder: active && active.getAttribute ? active.getAttribute('placeholder') : null,
        disabled: current ? current.disabled : null,
        events: window.__probe.events.slice(),
      }
    }, SITE.inputSelector)
    steps.push({ char, ...state })
  }

  const phaseARequests = searchRequests

  // 阶段 B：快速连续输入（间隔远小于合并窗口）必须只写一次 URL，且焦点仍在输入框。
  // 修复前每次按键都会 router.replace 一次，等价于每敲一个字导航一次并滚回顶部。
  await input.fill('')
  await page.waitForTimeout(400)
  const baselineReplace = await page.evaluate(() => window.__stubRoute?.replaceCount || 0)
  await page.keyboard.type('甲乙丙', { delay: 10 })
  await page.waitForTimeout(400)
  const burst = await page.evaluate((selector) => {
    const node = document.querySelector(selector)
    return {
      replaceCount: window.__stubRoute?.replaceCount || 0,
      value: node ? node.value : null,
      focused: document.activeElement === node,
      query: window.__stubRoute?.query || null,
    }
  }, SITE.inputSelector)
  const burstWrites = burst.replaceCount - baselineReplace
  const phaseBRequests = searchRequests - phaseARequests

  const baselineValue = '某银行'
  const last = steps[steps.length - 1]
  const failures = []
  if (!burst.focused) failures.push('快速连续输入后焦点丢失')
  if (burst.value !== '甲乙丙') failures.push('快速连续输入值未累积：' + JSON.stringify(burst.value))
  if (burstWrites !== 1) failures.push('逐键输入未合并为一次 URL 写入：实际 ' + burstWrites + ' 次')
  if (burst.query?.keyword !== '甲乙丙') {
    failures.push('合并窗口后 URL 未写入最终值：' + JSON.stringify(burst.query))
  }
  if (last.value !== baselineValue) failures.push('输入值未累积：' + JSON.stringify(steps.map((step) => step.value)))
  if (!last.sameNode || !last.originalConnected) failures.push('A 重挂载：输入节点被替换或脱离文档')
  else if (!last.activeIsCurrentInput && last.disabled === false) {
    failures.push('C 焦点转移：节点仍在文档中，但 activeElement=' + last.activeTag
      + (last.activePlaceholder ? '（' + last.activePlaceholder + '）' : ''))
  } else if (!last.activeIsCurrentInput) {
    failures.push('B 被禁用：输入框 disabled=' + last.disabled)
  }
  if (phaseARequests !== 3) failures.push('停顿式输入未逐次触发检索：请求数 ' + phaseARequests)
  if (phaseBRequests !== 1) failures.push('快速连续输入未合并为一次检索：请求数 ' + phaseBRequests)

  console.log('[search-focus] site=' + SITE.key)
  for (const step of steps) {
    console.log('  char=' + step.char
      + ' value=' + JSON.stringify(step.value)
      + ' sameNode=' + step.sameNode
      + ' activeIsInput=' + step.activeIsCurrentInput
      + ' active=' + step.activeTag
      + (step.activePlaceholder ? '(' + step.activePlaceholder + ')' : ''))
  }
  console.log('  events=' + JSON.stringify(steps[steps.length - 1].events))
  console.log('  searchRequests=' + JSON.stringify({ phaseA: phaseARequests, phaseB: phaseBRequests }))
  console.log('  burst=' + JSON.stringify({ value: burst.value, focused: burst.focused, urlWrites: burstWrites, query: burst.query }))
  console.log('  recentRequests=' + JSON.stringify(requestLog.slice(-8)))
  console.log('  stubQuery=' + JSON.stringify(await page.evaluate(() => window.__stubRoute?.query || null)))
  if (pageErrors.length) failures.push('页面错误：' + pageErrors.slice(0, 3).join(' | '))

  if (failures.length) {
    exitCode = 1
    console.error('[search-focus] FAIL')
    for (const failure of failures) console.error('  - ' + failure)
  } else {
    console.log('[search-focus] OK：连续输入保持焦点，检索按防抖合并')
  }
} finally {
  await browser.close()
  server.close()
}

assert.equal(exitCode, 0, '搜索框逐键焦点回归失败（详见上方归因）')
