import { formatBusinessDate } from '../../shared/utils/businessTime.js'

// 关注条只提示可行动项：待排期、待评审偏离、盖章合同缺失。
// 参数：detailProject / detailItems / detailPendingDeviations / stampedContractStateByProject 为详情数据。
// 返回值：{key,text,tab} 数组。
export function buildDetailAttention(detailProject, detailItems, detailPendingDeviations, stampedContractStateByProject) {
  if (!detailProject.value) return []
  const list = []
  const waitingPlan = detailItems.value.filter((item) => !item.implementation_plan).length
  if (waitingPlan) list.push({ key: 'plan', text: waitingPlan + ' 项待排期', tab: 'plan' })
  if (detailPendingDeviations.value.length) list.push({ key: 'deviation', text: detailPendingDeviations.value.length + ' 项待评审偏离', tab: 'exceptions' })
  if (stampedContractStateByProject.value?.get(detailProject.value.id) === false) list.push({ key: 'stamp', text: '盖章合同未上传', tab: 'archive' })
  return list
}

// 甘特条以项目内全部已排期服务项的窗口并集为坐标系，按状态着色。
// 参数：detailItems 为详情服务项列表。
// 返回值：甘特条数组（id/label/status/left/width/window）。
export function buildDetailGantt(detailItems) {
  const items = detailItems.value.filter((item) => item.planned_start && item.planned_end)
  if (!items.length) return []
  const times = items.flatMap((item) => [new Date(item.planned_start).getTime(), new Date(item.planned_end).getTime()])
  const min = Math.min(...times)
  const span = Math.max(1, Math.max(...times) - min)
  return items.map((item) => {
    const start = new Date(item.planned_start).getTime()
    const end = new Date(item.planned_end).getTime()
    return {
      id: item.id,
      label: item.category || item.site || item.id,
      status: item.status,
      left: ((start - min) / span) * 100,
      width: Math.max(3, ((end - start) / span) * 100),
      window: `${formatBusinessDate(item.planned_start)} ~ ${formatBusinessDate(item.planned_end)}`,
    }
  })
}
