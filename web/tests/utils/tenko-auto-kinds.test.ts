import { describe, expect, it } from 'vitest'
import type { DtakoVehicleLog } from '~/types'
import { autoTenkoKinds } from '~/utils/tenko-auto-kinds'
import { fakeCall } from '../helpers/tenko-book'

/** `20T06:00` (日本時間) */
const iso = (at: string) => new Date(`2026-12-${at}:00+09:00`).toISOString()
const log = (at: string, AllState: string) => ({ DataDateTime: iso(at), AllState }) as DtakoVehicleLog
const call = (id: string, at: string, extra: object = {}) => fakeCall(id, iso(at), { tenko_kinds: [], ...extra })
const legacy = { source: 'legacy' as never }
const kinds = (entries: Parameters<typeof autoTenkoKinds>[0], logs = DAY) => Object.fromEntries(autoTenkoKinds(entries, logs))

/** 前の日から休息 → 7:00 運転 → 積み → 途中の休憩 → 運転 → 17:00 停車 → 休憩 → 20:00 休息 → 次の日 6:00 運転 */
const DAY = [
  log('19T20:00', '休息'), log('20T06:50', '停車'), log('20T07:00', '運転'), log('20T09:00', '積み開始'), log('20T09:10', '積み'), log('20T10:00', '積み終了'),
  log('20T10:10', '休憩'), log('20T11:00', '高速道開始'), log('20T12:00', '降し'), log('20T13:00', '運転'), log('20T17:00', '停車'), log('20T17:20', '休憩'),
  log('20T20:00', '休息'), log('21T06:00', '運転'), log('21T06:20', '運転'),
]

describe('autoTenkoKinds', () => {
  it('★ 休息から運転の前は始業、運転・積み・降しと途中の停車・休憩は中間、運行の後は休息に入る前も後も終業', () => {
    expect(kinds([call('a', '20T06:30')])).toEqual({ a: 'pre' })
    expect(kinds([call('a', '20T06:55')])).toEqual({ a: 'pre' })
    expect(kinds([call('a', '20T08:00'), call('b', '20T09:30'), call('c', '20T10:30'), call('d', '20T11:30'), call('e', '20T12:30')])).toEqual({ a: 'mid', b: 'mid', c: 'mid', d: 'mid', e: 'mid' })
    // 動態は 10 分おきなので、終わる 10 分前からは終業
    for (const at of ['20T16:50', '20T17:10', '20T19:00', '20T20:30']) expect(kinds([call('a', at)])).toEqual({ a: 'post' })
    expect(kinds([call('a', '20T16:49')])).toEqual({ a: 'mid' })
  })

  it('★ 決められない物は入れない: 運行の端から 4 時間より離れた・動態が無い・運行が終わったかまだ分からない・古い動態で運転中', () => {
    expect(kinds([call('a', '20T22:30')])).toEqual({})
    expect(kinds([call('a', '20T01:00'), call('b', '19T19:00')])).toEqual({})
    const now = [log('20T07:00', '運転'), log('20T10:00', '休憩')]
    expect(kinds([call('a', '20T10:30'), call('b', '20T09:55')], now)).toEqual({})
    expect(kinds([call('a', '20T07:30'), call('b', '20T07:31')], [log('20T06:00', '運行外'), log('20T07:00', '運転')])).toEqual({ a: 'mid' })
    // 停車から始まり、その前が分からない
    expect(kinds([call('a', '20T06:50')], [log('20T06:45', '停車'), log('20T07:00', '運転')])).toEqual({})
    // 運行外しか無い
    expect(kinds([call('a', '20T06:50')], [log('20T06:45', '運行外')])).toEqual({})
  })

  it('★ 旧検知機は始業・終業だけ (運行の途中は付けない)。新しい検知器・印の欄の無い応答には付けない', () => {
    expect(kinds([call('a', '20T06:40', legacy), call('b', '20T10:30', legacy), call('c', '20T17:30', legacy)])).toEqual({ a: 'pre', b: null, c: 'post' })
    expect(kinds([call('a', '20T06:40', { source: 'session' }), call('b', '20T17:30', { tenko_kinds: undefined })])).toEqual({})
  })

  it('★ 始業・終業は運行に 1 つ: 運行に近い方。電話より測定', () => {
    expect(kinds([call('a', '20T05:00'), call('b', '20T06:30'), call('c', '20T17:30'), call('d', '20T18:30')])).toEqual({ a: null, b: 'pre', c: 'post', d: null })
    expect(kinds([call('m', '20T06:00', legacy), call('b', '20T06:30')])).toEqual({ m: 'pre', b: null })
    expect(kinds([call('c', '20T17:30'), call('m', '20T18:30', legacy)])).toEqual({ c: null, m: 'post' })
  })

  it('★ 人が付けた印は変えず、同じ運行の始業・終業を足さない。人の中間より前には中間を足さない。前の自動の印は付け直す', () => {
    const hand = (kind: string) => ({ tenko_kinds: [kind] })
    // 積みの間に人が付けた始業も、その運行の始業
    expect(kinds([call('a', '20T06:30'), call('h', '20T09:30', hand('pre'))])).toEqual({ a: null })
    expect(kinds([call('h', '20T16:00', hand('post')), call('a', '20T17:30')])).toEqual({ a: null })
    expect(kinds([call('h', '20T17:10', hand('post')), call('a', '20T17:30'), call('b', '21T05:30')])).toEqual({ a: null, b: 'pre' })
    expect(kinds([call('a', '20T08:00'), call('h', '20T09:30', hand('mid')), call('b', '20T11:30')])).toEqual({ a: null, b: 'mid' })
    expect(kinds([call('a', '20T17:10', { tenko_kinds: ['mid'], tenko_auto: true }), call('s', '20T18:00', hand('skip'))])).toEqual({ a: 'post' })
  })
})
