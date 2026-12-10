import assert from 'node:assert/strict'
import test from 'node:test'
import { nextTick, reactive, ref } from 'vue'
import { useUrlFilterState } from './useUrlFilterState.js'

test('restores filters from URL and writes changes back', async () => {
  const route = reactive({ query: { keyword: '合同', status: '草稿' } })
  // 假 router 与真实 SPA 一致地回写 route.query：否则「无变化不再导航」的幂等性测不出来。
  const router = {
    last: null,
    replace(value) {
      this.last = value
      route.query = { ...(value.query || {}) }
      return Promise.resolve()
    },
  }
  const keyword = ref('')
  const status = ref('')
  const restores = []
  const { flush } = useUrlFilterState({
    route, router,
    fields: { keyword, status },
    onRestore: () => restores.push([keyword.value, status.value]),
  })
  await nextTick()
  assert.equal(keyword.value, '合同')
  assert.equal(status.value, '草稿')
  assert.equal(restores.length, 0)

  route.query = { keyword: '项目', status: '已生效', other: 'x' }
  await nextTick()
  assert.equal(keyword.value, '项目')
  assert.deepEqual(restores.at(-1), ['项目', '已生效'])

  // 逐键输入被合并进同步窗口：flush 前不得产生导航，flush 后只写一次。
  keyword.value = ''
  await nextTick()
  assert.equal(router.last, null)
  assert.equal(flush(), true)
  assert.deepEqual(router.last.query, { status: '已生效', other: 'x' })
  assert.equal(flush(), false)
})
