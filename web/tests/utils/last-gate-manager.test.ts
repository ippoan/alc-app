// 運行管理者の入口の「前にこの PC で入った人」の控え (Refs ippoan/alc-app#1114)
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { clearLastGateManager, LAST_GATE_MANAGER_STORAGE_KEY, readLastGateManager, rememberVerifiedManager, writeLastGateManager } from '~/utils/last-gate-manager'
import { IT_TENKO_MANAGER_STORAGE_KEY } from '~/composables/useItTenkoManager'

beforeEach(() => localStorage.clear())
afterEach(() => vi.unstubAllGlobals())

describe('last-gate-manager', () => {
  it('id を控え、消せる。IT点呼 の「この席の運行管理者」とは別の key', () => {
    expect(readLastGateManager()).toBeNull()
    writeLastGateManager('e1')
    expect(readLastGateManager()).toBe('e1')
    expect({ ...localStorage }).toEqual({ [LAST_GATE_MANAGER_STORAGE_KEY]: 'e1' })
    expect(LAST_GATE_MANAGER_STORAGE_KEY).not.toBe(IT_TENKO_MANAGER_STORAGE_KEY)
    clearLastGateManager()
    expect(readLastGateManager()).toBeNull()
  })

  it.each([
    ['approved', 'e2'], ['none', 'e1'], ['pending', 'e1'], ['rejected', 'e1'], [undefined, 'e1'],
  ])('rememberVerifiedManager は顔が登録・承認済みの人だけ控える (%s)', (status, expected) => {
    writeLastGateManager('e1')
    rememberVerifiedManager({ id: 'e2', name: '交代 管理', face_approval_status: status })
    expect(readLastGateManager()).toBe(expected)
  })

  it('localStorage が使えない環境でも投げず、控え無しになる', () => {
    const fail = () => { throw new Error('denied') }
    vi.stubGlobal('localStorage', { getItem: fail, setItem: fail, removeItem: fail })
    expect(() => { writeLastGateManager('e1'); clearLastGateManager() }).not.toThrow()
    expect(readLastGateManager()).toBeNull()
  })
})

// 旧検知機の PC は Windows 7 = Chrome 109 で止まっている。109 より後に入った API を入口の経路で呼ぶと、そこで落ちる
describe('★ 運行管理者の入口の顔認証は Chrome 109 に無い API を使わない', () => {
  const AFTER_109 = /\.(toSorted|toReversed|toSpliced|isSubsetOf|isSupersetOf|isDisjointFrom|symmetricDifference|isWellFormed|toWellFormed)\(|Promise\.(withResolvers|try)|(Object|Map)\.groupBy|Array\.fromAsync|AbortSignal\.any|URL\.(canParse|parse)\(|Iterator\.from|requestClose\(|startViewTransition/
  it.each([
    'components/RoleAuthGate.vue', 'components/FaceIdentityOption.vue', 'components/FaceAuth.vue',
    'composables/useFaceSync.ts', 'composables/useFaceAuth.ts', 'composables/useFaceDetection.ts', 'composables/useCamera.ts',
    'utils/last-gate-manager.ts', 'utils/face-approval.ts', 'utils/face-db.ts', 'utils/face-event.ts', 'utils/employee-in-service.ts',
  ])('%s', (path) => {
    expect(readFileSync(resolve(import.meta.dirname!, '../../app', path), 'utf-8')).not.toMatch(AFTER_109)
  })
  it('見つけ方が壊れていない', () => {
    expect('rows.toSorted()').toMatch(AFTER_109)
  })
})
