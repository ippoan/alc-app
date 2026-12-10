import { describe, it, expect, beforeEach } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'
import { maskPathIds, noteStep, notePage, resetPageLog, routeLogName, useStepLog } from '~/utils/page-log'
import { clearVeinLines, snapshotVeinLines } from '~/utils/vein-line-log'

/** 溜めた行から時刻を除いた本文だけを返す */
function logged(): string[] {
  const text = snapshotVeinLines()
  return text ? text.split('\n').map(l => l.replace(/^\d\d:\d\d:\d\d\.\d{3} /, '')) : []
}

describe('utils/page-log', () => {
  beforeEach(() => {
    clearVeinLines()
    resetPageLog()
  })

  it('ルートが変わると PC PAGE を 1 行出す', () => {
    notePage('index')
    notePage('login')
    expect(logged()).toEqual(['PC PAGE index', 'PC PAGE login'])
  })

  it('同じ名前が続けて来たら出さない', () => {
    notePage('index')
    notePage('index')
    noteStep('tenko', 'nfc')
    noteStep('tenko', 'nfc')
    expect(logged()).toEqual(['PC PAGE index', 'PC STEP tenko.nfc'])
  })

  it('間に別の名前を挟めばまた出す', () => {
    notePage('index')
    notePage('login')
    notePage('index')
    expect(logged()).toEqual(['PC PAGE index', 'PC PAGE login', 'PC PAGE index'])
  })

  it('ルート名があればそれを使う (パターンなので ID は入らない)', () => {
    expect(routeLogName({ name: 'admin-vein-exclusions', path: '/admin/vein-exclusions' })).toBe('admin-vein-exclusions')
  })

  it('ルート名が無ければ、パスの ID を :id にしてクエリを落とす', () => {
    const uuid = '123e4567-e89b-12d3-a456-426614174000'
    expect(routeLogName({ name: undefined, path: `/room/${uuid}/join` })).toBe('/room/:id/join')
    expect(maskPathIds('/employee/12345?tab=x#h')).toBe('/employee/:id')
    expect(maskPathIds('/emp/ab12cd34ef')).toBe('/emp/:id')
    expect(maskPathIds('/admin/vein-exclusions')).toBe('/admin/vein-exclusions')
    expect(maskPathIds('/')).toBe('/')
    expect(maskPathIds('?x=1')).toBe('/')
    expect(routeLogName({ name: '', path: '/a/99' })).toBe('/a/:id')
  })

  it('別の画面へ移ったら、同じ段でも出し直す', () => {
    noteStep('tenko', 'nfc')
    notePage('login')
    noteStep('tenko', 'nfc')
    expect(logged()).toEqual(['PC STEP tenko.nfc', 'PC PAGE login', 'PC STEP tenko.nfc'])
  })

  it('段の state が変わるたびに PC STEP <画面>.<段> を出す (最初の値も)', async () => {
    const step = ref('nfc')
    const scope = effectScope()
    scope.run(() => useStepLog('tenko', step))
    step.value = 'face_auth'
    await nextTick()
    step.value = 'face_auth'
    await nextTick()
    step.value = 'alcohol'
    await nextTick()
    expect(logged()).toEqual(['PC STEP tenko.nfc', 'PC STEP tenko.face_auth', 'PC STEP tenko.alcohol'])
    scope.stop()
  })

  it('画面を閉じて開き直したら、最初の段をもう一度出す', () => {
    const step = ref('nfc')
    const a = effectScope()
    a.run(() => useStepLog('normal', step))
    a.stop()
    const b = effectScope()
    b.run(() => useStepLog('normal', step))
    b.stop()
    expect(logged()).toEqual(['PC STEP normal.nfc', 'PC STEP normal.nfc'])
  })

  it('scope の外 (コンポーネント外) で呼んでも落ちない', () => {
    useStepLog('bp', ref('nfc'))
    expect(logged()).toEqual(['PC STEP bp.nfc'])
  })
})
