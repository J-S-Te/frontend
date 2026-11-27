/**
 * 子系统会话授权快照的周期刷新。
 *
 * 平台是授权事实源，子系统会话持有权限快照；只靠路由导航刷新会让“管理员改了岗位模板、
 * 用户停留在当前页面”的场景长期显示旧按钮。这里按固定间隔只读重取会话，并且只在
 * 权限/角色/修订号真正变化时替换 ref，避免无意义的模板重渲染和 dependent 数据重载。
 *
 * 刷新失败保留现有会话：401 由各模块既有会话流程处理，网络错误不应把用户踢出页面。
 */
import { onBeforeUnmount, onMounted } from 'vue'

export const SESSION_REFRESH_INTERVAL_MS = 15000

// sessionAuthorizationFingerprint 只提取会影响授权展示的稳定字段并排序。
// 参数：session 为子系统 /auth/session 或 /auth/me 响应。
// 返回值：稳定字符串；空/非法会话返回空串，调用方据此跳过替换。
export function sessionAuthorizationFingerprint(session) {
  if (!session || typeof session !== 'object') return ''
  const permissions = Array.isArray(session.permissions)
    ? session.permissions.map((code) => String(code || '').trim()).filter(Boolean).sort()
    : []
  const roles = Array.isArray(session.roles)
    ? session.roles.map((role) => String(role || '').trim()).filter(Boolean).sort()
    : []
  const identity = String(session.identity_id || session.subject_id || session.user_id || '').trim()
  const revision = Number.isFinite(Number(session.authorization_revision)) ? Number(session.authorization_revision) : 0
  return JSON.stringify({ identity, revision, permissions, roles })
}

/**
 * useSessionAuthorizationRefresh 在当前组件生命周期内周期刷新授权快照。
 * 参数：sessionRef 为目标会话 ref；loadSession 为无参/幂等加载函数；options.intervalMs 为间隔。
 * 返回值：{ refresh } 手动刷新入口，便于测试或页面恢复可见时触发。
 */
export function useSessionAuthorizationRefresh(sessionRef, loadSession, { intervalMs = SESSION_REFRESH_INTERVAL_MS } = {}) {
  if (!sessionRef || typeof loadSession !== 'function') return { refresh: async () => {} }

  let timer = null
  let stopped = false
  let inFlight = false
  let lastFingerprint = sessionAuthorizationFingerprint(sessionRef.value)

  async function refresh() {
    if (stopped || inFlight) return
    if (typeof document !== 'undefined' && document.visibilityState && document.visibilityState !== 'visible') return
    inFlight = true
    try {
      const next = await loadSession()
      if (stopped || !next || typeof next !== 'object') return
      const fingerprint = sessionAuthorizationFingerprint(next)
      if (!fingerprint || fingerprint === lastFingerprint) return
      lastFingerprint = fingerprint
      sessionRef.value = next
    } catch {
      // 保留当前快照；会话失效由模块现有 401 处理链路负责。
    } finally {
      inFlight = false
    }
  }

  function onVisibilityChange() {
    if (document.visibilityState === 'visible') void refresh()
  }

  onMounted(() => {
    if (typeof window === 'undefined') return
    timer = window.setInterval(() => { void refresh() }, Math.max(1000, Number(intervalMs) || SESSION_REFRESH_INTERVAL_MS))
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibilityChange)
  })

  onBeforeUnmount(() => {
    stopped = true
    if (timer && typeof window !== 'undefined') window.clearInterval(timer)
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibilityChange)
  })

  return { refresh }
}
