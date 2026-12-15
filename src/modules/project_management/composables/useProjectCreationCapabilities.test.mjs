import test from 'node:test'
import assert from 'node:assert/strict'
import { effectScope, nextTick, ref } from 'vue'

// 用途：创建可控的能力响应，用于验证授权切换与迟到请求。
// 参数：无。
// 返回值：待完成Promise及其完成函数。
function deferred() {
  let resolve
  const promise = new Promise((done) => { resolve = done })
  return { promise, resolve }
}

test('无模式读取权限不查能力，权限撤销后迟到响应不能重新开放原生入口', async () => {
  const { useProjectCreationCapabilities } = await import('./useProjectCreationCapabilities.js')
  const allowed = ref(false), session = ref(null), pending = deferred()
  let calls = 0
  const scope = effectScope()
  const ui = scope.run(() => useProjectCreationCapabilities({
    allowed, session, loader: () => { calls++; return pending.promise },
  }))
  assert.equal(calls, 0)
  allowed.value = true; session.value = { user_id: 'U1' }
  await nextTick()
  assert.equal(calls, 1)
  allowed.value = false
  await nextTick()
  pending.resolve({ native_enabled: true })
  await pending.promise; await nextTick()
  assert.equal(ui.nativeEnabled.value, false)
  assert.equal(ui.error.value, '')
  scope.stop()
})

test('能力异常只关闭新入口，刷新可恢复；仅严格true开放入口', async () => {
  const { useProjectCreationCapabilities } = await import('./useProjectCreationCapabilities.js')
  const allowed = ref(true), session = ref({ user_id: 'U1' })
  let result = new Error('能力读取失败')
  const scope = effectScope()
  const ui = scope.run(() => useProjectCreationCapabilities({
    allowed, session, loader: async () => { if (result instanceof Error) throw result; return result },
  }))
  await nextTick(); await nextTick()
  assert.equal(ui.nativeEnabled.value, false)
  assert.ok(ui.error.value.includes('能力读取失败'))
  result = { native_enabled: 'false' }
  await ui.refresh()
  assert.equal(ui.nativeEnabled.value, false)
  result = { native_enabled: true }
  await ui.refresh()
  assert.equal(ui.nativeEnabled.value, true)
  assert.equal(ui.error.value, '')
  scope.stop()
})

test('历史导入部署能力位独立于生效值，仅严格 true 暴露', async () => {
  const { useProjectCreationCapabilities } = await import('./useProjectCreationCapabilities.js')
  const allowed = ref(true), session = ref({ user_id: 'U1' })
  let result = { native_enabled: false, historical_import_enabled: true, historical_import_capability: false }
  const scope = effectScope()
  const ui = scope.run(() => useProjectCreationCapabilities({
    allowed, session, loader: async () => result,
  }))
  await nextTick(); await nextTick()
  assert.equal(ui.historicalImportEnabled.value, true)
  assert.equal(ui.historicalImportCapability.value, false, '生效值不能冒充部署能力位')

  result = { native_enabled: true, historical_import_enabled: false, historical_import_capability: true }
  await ui.refresh()
  assert.equal(ui.nativeEnabled.value, true)
  assert.equal(ui.historicalImportEnabled.value, false)
  assert.equal(ui.historicalImportCapability.value, true, '能力位必须单独读取 historical_import_capability')

  result = { native_enabled: false, historical_import_enabled: 'true', historical_import_capability: 'true' }
  await ui.refresh()
  assert.equal(ui.historicalImportEnabled.value, false)
  assert.equal(ui.historicalImportCapability.value, false, '非布尔 true 不开放能力位')
  scope.stop()
})

test('授权刷新在途不把历史导入部署能力位短暂归零，无权限或读取失败才关闭', async () => {
  const { useProjectCreationCapabilities } = await import('./useProjectCreationCapabilities.js')
  const allowed = ref(true), session = ref({ user_id: 'U1' })
  let result = { native_enabled: false, historical_import_enabled: true, historical_import_capability: true }
  let hold = false, releaseHold = null, failNext = false
  const loader = async () => {
    if (hold) await new Promise((resolve) => { releaseHold = resolve })
    if (failNext) throw new Error('能力读取失败')
    return result
  }
  const scope = effectScope()
  const ui = scope.run(() => useProjectCreationCapabilities({ allowed, session, loader }))
  await nextTick(); await nextTick()
  assert.equal(ui.historicalImportCapability.value, true)

  // 授权复核会反复触发 refresh：在途期间能力位保持原值，避免页面误判能力关闭而重复读取开关。
  hold = true
  result = { native_enabled: false, historical_import_enabled: false, historical_import_capability: false }
  const refreshPromise = ui.refresh()
  assert.equal(ui.historicalImportCapability.value, true, '刷新在途期间能力位不得短暂归零')
  assert.equal(ui.historicalImportEnabled.value, false, '既有生效值仍在刷新开始时归零')
  releaseHold()
  await refreshPromise
  assert.equal(ui.historicalImportCapability.value, false, '服务端明确返回 false 后才关闭能力位')

  // 读取失败同样关闭能力位，避免沿用旧的部署能力状态。
  hold = false
  result = { native_enabled: false, historical_import_enabled: true, historical_import_capability: true }
  await ui.refresh()
  assert.equal(ui.historicalImportCapability.value, true)
  failNext = true
  await ui.refresh()
  assert.equal(ui.historicalImportCapability.value, false, '能力读取失败时必须关闭能力位')
  assert.ok(ui.error.value.includes('能力读取失败'))

  // 失去来源模式读取权限时立即关闭能力位，不再请求能力。
  failNext = false
  result = { native_enabled: false, historical_import_enabled: true, historical_import_capability: true }
  await ui.refresh()
  assert.equal(ui.historicalImportCapability.value, true)
  allowed.value = false
  await nextTick(); await nextTick()
  assert.equal(ui.historicalImportCapability.value, false, '无权限后能力位必须关闭')
  scope.stop()
})
