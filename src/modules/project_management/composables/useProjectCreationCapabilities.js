import { ref, watch } from 'vue'
import { createRequestScope } from '../../platform/shared/composables/requestScope.js'
import { formatUserError } from '../../shared/utils/userError.js'

// 用途：读取有权查看来源模式的当前会话能力，隔离旧版本及能力读取故障。
// 参数：allowed为来源模式读取授权（读取或创建项目），session为会话引用，loader读取服务端能力。
// 返回值：原生建项与历史导入两个入口开关、历史导入部署能力位、独立错误及刷新函数，不影响已有合同建项。
export function useProjectCreationCapabilities({ allowed, session, loader }) {
  const nativeEnabled = ref(false)
  const historicalImportEnabled = ref(false)
  // 部署能力位独立于生效值：供超级管理员运行开关判断是否展示，不能与租户开关混用。
  const historicalImportCapability = ref(false)
  const error = ref('')
  const scope = createRequestScope()

  // 用途：刷新当前会话的来源能力，撤权或会话切换后舍弃旧响应。
  // 参数：无。
  // 返回值：异步完成；失败保留关闭状态并显示可重试原因。
  async function refresh() {
    const ticket = scope.begin('PROJECT_CREATION_CAPABILITIES')
    nativeEnabled.value = false
    historicalImportEnabled.value = false
    error.value = ''
    if (!allowed.value) {
      // 无权读取来源能力时同步关闭部署能力位，不能沿用上一个账号的状态。
      historicalImportCapability.value = false
      return
    }
    try {
      const capabilities = await loader()
      if (!scope.isCurrent(ticket)) return
      nativeEnabled.value = capabilities?.native_enabled === true
      historicalImportEnabled.value = capabilities?.historical_import_enabled === true
      // 部署能力位是环境属性，不在每次授权刷新开始时归零：授权刷新会反复重跑本函数，
      // 提前归零会让页面误以为能力关闭，从而重复读取运行开关甚至形成 403 循环。
      historicalImportCapability.value = capabilities?.historical_import_capability === true
    } catch (failure) {
      if (scope.isCurrent(ticket)) {
        historicalImportCapability.value = false
        error.value = formatUserError(failure, { fallback: '项目来源能力读取失败，请重试。' })
      }
    }
  }

  watch([allowed, session], refresh, { immediate: true })
  return { nativeEnabled, historicalImportEnabled, historicalImportCapability, error, refresh }
}
