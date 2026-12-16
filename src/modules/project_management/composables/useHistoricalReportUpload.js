import { ref } from 'vue'
import { uploadHistoricalReportFile } from '../api/projectManagement.js'
import { formatUserError } from '../../shared/utils/userError.js'

// 历史报告文件导入：仅历史来源且报告已归档的服务项可用，并按页面既有历史导入入口同权门控。
// 参数：deps 含 detailProject、canCreateProject、historicalProjectImportEnabled、showToast、refreshAfterWrite。
// 返回值：上传在途状态、门控判断、扩展名校验与文件选择处理函数。
export function useHistoricalReportUpload(deps) {
  const { detailProject, canCreateProject, historicalProjectImportEnabled, showToast, refreshAfterWrite } = deps

  // 历史报告文件导入：仅历史来源且报告已归档的服务项可用，并按页面既有历史导入入口同权门控。
  const historicalReportUploading = ref({})

  // 用途：判断某服务项是否有历史报告文件正在上传，用于锁定当前行的文件选择入口。
  // 参数：itemID 为服务项内部 ID。
  // 返回值：true 表示该行上传在途。
  function isHistoricalReportUploading(itemID) {
    return Boolean(historicalReportUploading.value[itemID])
  }

  // 用途：按服务项同步上传在途标记，保留其它行已有的并发上传状态。
  // 参数：itemID 为服务项内部 ID；busy 表示开始或结束。
  // 返回值：无。
  function setHistoricalReportUploading(itemID, busy) {
    const next = { ...historicalReportUploading.value }
    if (busy) next[itemID] = true
    else delete next[itemID]
    historicalReportUploading.value = next
  }

  // 用途：判断当前详情里的服务项是否允许导入历史报告文件；模板与提交动作共用同一门控。
  // 参数：item 为待上传的服务项。
  // 返回值：历史来源、报告已归档、创建能力与历史导入开关均满足时为 true。
  function canImportHistoricalReport(item) {
    return detailProject.value?.source_kind === 'HISTORICAL'
      && item?.report_status === 'ARCHIVED'
      && canCreateProject.value
      && historicalProjectImportEnabled.value
  }

  // 用途：选择后先校验扩展名/类型与 20MB 上限，减少无效上传；最终仍由服务端校验。
  // 参数：file 为用户选择文件。
  // 返回值：可读的拒绝原因；通过时为空串。
  function historicalReportFileError(file) {
    const name = String(file?.name || '')
    const type = String(file?.type || '').toLowerCase()
    const allowedType = ['application/pdf', 'image/png', 'image/jpeg', 'image/jpg'].includes(type)
    if (!/\.(pdf|png|jpe?g)$/i.test(name) && !allowedType) return '仅支持 PDF、PNG、JPEG 格式的报告文件'
    if (Number(file?.size) > 20 * 1024 * 1024) return '报告文件不能超过 20MB'
    return ''
  }

  // 用途：历史项目已归档服务项选中文件后立即上传，成功后提示并刷新工作区/详情。
  // 参数：item 为当前行服务项；event 为文件选择事件。
  // 返回值：无；校验失败给出提示且不上传，接口失败使用可读错误提示并释放当前行 loading。
  async function onHistoricalReportFileSelected(item, event) {
    const input = event?.target
    const file = input?.files?.[0] || null
    // 清空文件输入使同一文件可再次选择；开始上传前已持有 file 引用。
    if (input) input.value = ''
    if (!file) return
    if (!canImportHistoricalReport(item)) { showToast('当前项目或服务项不允许导入报告文件', 'warning'); return }
    if (isHistoricalReportUploading(item.id)) return
    const invalid = historicalReportFileError(file)
    if (invalid) { showToast(invalid, 'warning'); return }
    setHistoricalReportUploading(item.id, true)
    try {
      await uploadHistoricalReportFile(item.id, file)
      showToast('报告文件已导入')
      await refreshAfterWrite()
    } catch (error) {
      showToast(formatUserError(error, { fallback: '报告文件导入失败，请稍后重试。' }), 'error')
    } finally {
      setHistoricalReportUploading(item.id, false)
    }
  }

  return {
    historicalReportUploading, isHistoricalReportUploading, setHistoricalReportUploading,
    canImportHistoricalReport, historicalReportFileError, onHistoricalReportFileSelected,
  }
}
