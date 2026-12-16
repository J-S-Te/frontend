import { ref, watch } from 'vue'
import { getHistoricalImportRecord } from '../api/projectManagement.js'
import { createRequestScope } from '../../platform/shared/composables/requestScope.js'
import { formatUserError } from '../../shared/utils/userError.js'

// 历史项目导入记录：detailProject 变化时按 source_id 读取并作废旧作用域票据。
// 参数：detailProject 当前项目 ref。
// 返回值：记录/加载/错误/无权限状态与 reset/load/reload 函数。
export function useHistoricalImportRecord(detailProject) {
  const historicalImportRecord = ref(null)
  const historicalImportRecordLoading = ref(false)
  const historicalImportRecordError = ref('')
  const historicalImportRecordForbidden = ref(false)
  const historicalImportRecordScope = createRequestScope()


  // 用途：清空导入记录并作废在途读取，避免旧项目内容留在新项目下。
  // 参数：无。
  // 返回值：无。
  function resetHistoricalImportRecord() {
    historicalImportRecordScope.invalidate()
    historicalImportRecord.value = null
    historicalImportRecordLoading.value = false
    historicalImportRecordError.value = ''
    historicalImportRecordForbidden.value = false
  }

  // 用途：读取当前历史项目的导入记录；404 视为暂无记录，403 仅显示无权限提示，其它失败保留可读原因。
  // 参数：无，读取 detailProject 的 source_id。
  // 返回值：异步完成；非当前票据的响应不更新数据、加载态与错误。
  async function loadHistoricalImportRecord() {
    const project = detailProject.value
    if (!project || project.source_kind !== 'HISTORICAL' || !project.source_id) {
      resetHistoricalImportRecord()
      return
    }
    const ticket = historicalImportRecordScope.begin(`HISTORICAL_IMPORT_RECORD:${project.id}:${project.source_id}`)
    historicalImportRecordLoading.value = true
    historicalImportRecordError.value = ''
    historicalImportRecordForbidden.value = false
    historicalImportRecord.value = null
    try {
      const record = await getHistoricalImportRecord(project.source_id)
      if (!historicalImportRecordScope.isCurrent(ticket)) return
      historicalImportRecord.value = record && typeof record === 'object' && !Array.isArray(record) ? record : null
    } catch (failure) {
      if (!historicalImportRecordScope.isCurrent(ticket)) return
      historicalImportRecord.value = null
      const status = Number(failure?.status) || 0
      if (status === 404) return
      if (status === 403) { historicalImportRecordForbidden.value = true; return }
      historicalImportRecordError.value = formatUserError(failure, { fallback: '导入记录读取失败，请稍后重试。' })
    } finally {
      if (historicalImportRecordScope.isCurrent(ticket)) historicalImportRecordLoading.value = false
    }
  }

  // 用途：项目切换或来源变化后按当前项目重新读取导入记录。
  // 参数：无，响应 detailProject 的 id/source_kind/source_id 变化。
  // 返回值：读取 Promise；非历史项目直接清空且不发请求。
  function reloadHistoricalImportRecord() {
    if (detailProject.value?.source_kind !== 'HISTORICAL') {
      resetHistoricalImportRecord()
      return Promise.resolve()
    }
    return loadHistoricalImportRecord()
  }
  watch(
    [() => detailProject.value?.id, () => detailProject.value?.source_kind, () => detailProject.value?.source_id],
    reloadHistoricalImportRecord,
    { immediate: true },
  )

  return { historicalImportRecord, historicalImportRecordLoading, historicalImportRecordError, historicalImportRecordForbidden, resetHistoricalImportRecord, loadHistoricalImportRecord, reloadHistoricalImportRecord }
}
