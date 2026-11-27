import test from 'node:test'
import assert from 'node:assert/strict'

import { sessionAuthorizationFingerprint } from './useSessionAuthorizationRefresh.js'

test('fingerprint 忽略展示字段与集合顺序', () => {
  const left = sessionAuthorizationFingerprint({
    identity_id: 'user-1',
    authorization_revision: 7,
    permissions: ['project.read', 'project.create'],
    roles: ['project_manager'],
    display_name: '张三',
    username: 'zhangsan',
  })
  const right = sessionAuthorizationFingerprint({
    identity_id: 'user-1',
    authorization_revision: 7,
    permissions: ['project.create', 'project.read'],
    roles: ['project_manager'],
    display_name: '李四',
    username: 'lisi',
  })
  assert.equal(left, right)
})

test('fingerprint 在权限或修订号变化时改变', () => {
  const base = { identity_id: 'user-1', authorization_revision: 7, permissions: ['project.read'], roles: ['project_manager'] }
  const baseFingerprint = sessionAuthorizationFingerprint(base)
  assert.notEqual(baseFingerprint, sessionAuthorizationFingerprint({ ...base, permissions: ['project.read', 'project.create'] }))
  assert.notEqual(baseFingerprint, sessionAuthorizationFingerprint({ ...base, roles: ['admin'] }))
  assert.notEqual(baseFingerprint, sessionAuthorizationFingerprint({ ...base, authorization_revision: 8 }))
  assert.notEqual(baseFingerprint, sessionAuthorizationFingerprint({ ...base, identity_id: 'user-2' }))
})

test('fingerprint 对缺失会话返回空串', () => {
  assert.equal(sessionAuthorizationFingerprint(null), '')
  assert.equal(sessionAuthorizationFingerprint(undefined), '')
  assert.equal(sessionAuthorizationFingerprint('nope'), '')
})
