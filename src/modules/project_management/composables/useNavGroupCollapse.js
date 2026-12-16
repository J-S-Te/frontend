import { ref, watch } from 'vue'

// 导航分组折叠状态：默认全部展开；切换导航项或授权范围变化时重置。
// 参数：activeSection 当前分区 ref，navigation 当前授权导航 ref。
// 返回值：折叠状态与查询/切换函数。
export function useNavGroupCollapse(activeSection, navigation) {
  const collapsedNavGroups = ref(new Set())
  function isNavGroupCollapsed(group) {
    return collapsedNavGroups.value.has(group.label)
  }
  function toggleNavGroup(group) {
    const next = new Set(collapsedNavGroups.value)
    if (next.has(group.label)) next.delete(group.label)
    else next.add(group.label)
    collapsedNavGroups.value = next
  }
  // 原型侧栏默认展开全部业务分组：条目数与原型一致，桌面高度内可完整浏览；
  // 折叠能力保留给用户按需收起，不再在首屏把非当前分组全部折起。
  watch([activeSection, () => navigation.value.sections.join('|')], () => {
    collapsedNavGroups.value = new Set()
  }, { immediate: true })
  return { collapsedNavGroups, isNavGroupCollapsed, toggleNavGroup }
}
