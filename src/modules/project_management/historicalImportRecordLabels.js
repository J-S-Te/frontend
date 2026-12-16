// 历史项目导入记录展示映射：档位与批次状态；未知值原样显示，避免把新状态误标成成功。
export function historicalImportRecordModeLabel(value) {
  return ({ ARCHIVED: '已完结', TAKEOVER: '进行中', TERMINATED: '已终止', DISPLAY_ONLY: '仅展示' }[value]) || value || '—'
}
export function historicalImportRecordStatusLabel(value) {
  return ({ COMMITTED: '已导入', REVERTED: '已撤销' }[value]) || value || '—'
}
