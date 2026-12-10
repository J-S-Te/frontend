import { getCurrentScope, onScopeDispose, watch } from 'vue'

// 默认合并窗口：筛选 / 搜索框逐键输入时，URL 不应每个按键都触发一次导航。
// 每次 router.replace 都是一次真实导航（守卫重跑 + scrollBehavior 生效），现场表现为
// 「每敲一个字页面跳一下、列表重排、光标丢失」。250ms 与各模块检索防抖同量级，
// 用户停手后 URL 仍会被写入，深链与刷新行为不变。
const DEFAULT_SYNC_DELAY_MS = 250

function queryValue(value) {
  if (Array.isArray(value)) return value.length ? String(value[0]) : ''
  return typeof value === 'string' ? value : ''
}

/**
 * Keep a small set of list filters in the route query so browser back/forward,
 * refresh and copied URLs restore the same working context.
 */
export function useUrlFilterState({
  route, router, fields, onRestore, normalize, parse,
  syncDelayMs = DEFAULT_SYNC_DELAY_MS,
}) {
  const names = Object.keys(fields)
  let timer = null

  function applyQuery(query, notify = true) {
    let changed = false
    for (const name of names) {
      const raw = queryValue(query?.[name])
      const normalized = normalize ? normalize(raw, name) : raw
      const next = parse ? parse(normalized, name) : normalized
      if (fields[name].value !== next) {
        fields[name].value = next
        changed = true
      }
    }
    if (changed && notify) onRestore?.()
  }

  function queryFromFields() {
    const query = { ...(route.query || {}) }
    for (const name of names) {
      const value = String(fields[name].value || '').trim()
      if (value) query[name] = value
      else delete query[name]
    }
    return query
  }

  // 用途：立即把当前筛选写入 URL，并跳过尚未到期的合并窗口。
  // 参数：无。
  // 返回值：布尔，true 表示确实发起了一次导航；测试与离开页面前可显式调用。
  function flush() {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    const next = queryFromFields()
    const current = route.query || {}
    if (JSON.stringify(next) === JSON.stringify(current)) return false
    Promise.resolve(router.replace({ query: next })).catch(() => {})
    return true
  }

  applyQuery(route.query, false)
  watch(() => route.query, (query) => applyQuery(query))
  watch(names.map((name) => fields[name]), () => {
    if (timer) clearTimeout(timer)
    if (syncDelayMs <= 0) {
      flush()
      return
    }
    timer = setTimeout(() => {
      timer = null
      flush()
    }, syncDelayMs)
  })
  // 组件卸载时丢弃未到期的写入：页面已经离开，再导航只会制造无意义的守卫调用。
  if (getCurrentScope()) {
    onScopeDispose(() => {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
    })
  }

  return { applyQuery, flush }
}
