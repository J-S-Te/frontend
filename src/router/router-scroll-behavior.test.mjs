// 回归锁定：筛选 / 搜索词逐键同步 URL 时不得把页面滚回顶部。
// 背景：useUrlFilterState 曾每按键写一次 URL，同一路由的查询串变化会被当成一次导航，
// scrollBehavior 无条件 return { top: 0 } 把列表拉回第一屏，现场表现为每敲一个字闪一下、
// 光标丢失。router/index.js 依赖 .vue 与浏览器 history，无法在 node 测试里直接导入实例，
// 因此这里锁定 scrollBehavior 的源码契约（与 shared 错误边界的源码断言同一做法）。
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'

const source = await readFile(new URL('./index.js', import.meta.url), 'utf8')

// 用途：取出 scrollBehavior 的函数体文本。
// 参数：无。
// 返回值：从函数签名到其结束的源码片段；缺失时断言失败。
function scrollBehaviorBody() {
  const start = source.indexOf('scrollBehavior(')
  assert.ok(start >= 0, '缺少 scrollBehavior')
  const end = source.indexOf('},', start)
  assert.ok(end > start, 'scrollBehavior 结构不符合预期')
  return source.slice(start, end)
}

test('同路径仅查询串变化时不回滚页面顶部', () => {
  const body = scrollBehaviorBody()
  assert.match(body, /to\.path === from\.path/, '必须显式区分同路径导航')
  assert.match(body, /return false/, '同路径导航必须返回 false 以保持当前滚动位置')
})

test('跨页导航仍回到顶部，前进后退仍优先恢复原位置', () => {
  const body = scrollBehaviorBody()
  assert.match(body, /if \(savedPosition\) return savedPosition/, '浏览器前进后退必须优先恢复原位置')
  assert.match(body, /return \{ top: 0 \}/, '跨页导航仍需回到顶部')
})
