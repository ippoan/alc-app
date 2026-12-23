import { describe, expect, it } from 'vitest'
import type { DtakoVehicleLog } from '~/types'
import { autoTenkoKinds } from '~/utils/tenko-auto-kinds'
import { everyTenMinutes, fakeCall } from '../helpers/tenko-book'

/** `20T06:00` (日本時間) */
const iso = (at: string) => new Date(`2026-12-${at}:00+09:00`).toISOString()
const log = (at: string, AllState: string) => ({ DataDateTime: iso(at), AllState }) as DtakoVehicleLog
const call = (id: string, at: string, extra: object = {}) => fakeCall(id, iso(at), { tenko_kinds: [], ...extra })
const legacy = { source: 'legacy' as never }
const kinds = (entries: Parameters<typeof autoTenkoKinds>[0], logs = DAY, now = Date.parse(iso('21T06:25'))) => Object.fromEntries(autoTenkoKinds(entries, logs, now).kinds)

/** 前の日から休息 → 7:00 運転 → 積み → 途中の休憩 → 運転 → 17:00 停車 → 休憩 → 20:00 休息 → 次の日 6:00 運転 */
const DAY = everyTenMinutes([
  log('19T20:00', '休息'), log('20T06:50', '停車'), log('20T07:00', '運転'), log('20T09:00', '積み開始'), log('20T09:10', '積み'), log('20T10:00', '積み終了'),
  log('20T10:10', '休憩'), log('20T11:00', '高速道開始'), log('20T12:00', '降し'), log('20T13:00', '運転'), log('20T17:00', '停車'), log('20T17:20', '休憩'),
  log('20T20:00', '休息'), log('21T06:00', '運転'), log('21T06:20', '運転'),
])

describe('autoTenkoKinds', () => {
  it('★ 休息から運転の前は始業、運転・積み・降しと途中の停車・休憩は中間、運行の後は休息に入る前も後も終業', () => {
    expect(kinds([call('a', '20T06:30')])).toEqual({ a: 'pre' })
    expect(kinds([call('a', '20T06:55')])).toEqual({ a: 'pre' })
    expect(kinds([call('a', '20T08:00'), call('b', '20T09:30'), call('c', '20T10:30'), call('d', '20T11:30'), call('e', '20T12:30')])).toEqual({ a: 'mid', b: 'mid', c: 'mid', d: 'mid', e: 'mid' })
    // 動態は 10 分おきなので、終わる 10 分前からは終業
    for (const at of ['20T16:50', '20T17:10', '20T19:00', '20T20:30']) expect(kinds([call('a', at)])).toEqual({ a: 'post' })
    expect(kinds([call('a', '20T16:49')])).toEqual({ a: 'mid' })
  })

  it('★ 決められない物は入れない: 運行の端から 4 時間より離れた・運行が終わったかまだ分からない・古い動態で運転中', () => {
    expect(kinds([call('a', '20T22:30'), call('b', '20T01:00'), call('c', '19T19:00')])).toEqual({})
    const now = everyTenMinutes([log('20T07:00', '運転'), log('20T10:00', '休憩')])
    expect(kinds([call('a', '20T10:30'), call('b', '20T09:55')], now, Date.parse(iso('20T10:40')))).toEqual({})
    expect(kinds([call('a', '20T07:30'), call('b', '20T07:31')], [log('20T06:00', '運行外'), log('20T07:00', '運転')], Date.parse(iso('20T07:35')))).toEqual({ a: 'mid' })
    // 運行が無い
    expect(kinds([call('a', '20T06:50')], [log('20T06:45', '運行外')])).toEqual({})
    expect(kinds([call('a', '20T06:50')], [])).toEqual({})
  })

  it('★ 動態は運行の間だけ入る: 最初の記録より前と、2 時間より長く途切れた間は運行外とみなす', () => {
    const start = [log('20T06:40', '停車'), log('20T06:50', '運転'), log('20T07:00', '降し')]
    const run = [...start, ...Array.from({ length: 12 }, (_, i) => log(`20T${String(7 + Math.floor((i + 1) / 6)).padStart(2, '0')}:${(i + 1) % 6}0`, '降し'))]
    // 旧検知機で測ってからエンジンを掛け、戻ってエンジンを切ってから測る
    expect(kinds([call('a', '20T06:19', legacy), call('b', '20T09:15', legacy)], run)).toEqual({ a: 'pre', b: 'post' })
    // 途切れた後は次の運行
    expect(kinds([call('a', '20T13:30', legacy)], [...run, log('20T14:00', '運転'), log('20T14:10', '運転')])).toEqual({ a: 'pre' })
    expect(kinds([call('a', '20T06:45')], start)).toEqual({ a: 'pre' })
  })

  it('★ 旧検知機は始業・終業だけ (運行の途中は付けない)。新しい検知器・印の欄の無い応答には付けない', () => {
    expect(kinds([call('a', '20T06:40', legacy), call('b', '20T10:30', legacy), call('c', '20T17:30', legacy)])).toEqual({ a: 'pre', b: null, c: 'post' })
    expect(kinds([call('a', '20T06:40', { source: 'session' }), call('b', '20T17:30', { tenko_kinds: undefined })])).toEqual({})
  })

  it('★ 始業・終業は運行に 1 つ: 運行に近い方。電話より測定', () => {
    expect(kinds([call('a', '20T05:00'), call('b', '20T06:30'), call('c', '20T17:30'), call('d', '20T18:30')])).toEqual({ a: null, b: 'pre', c: 'post', d: null })
    expect(kinds([call('b', '20T05:50'), call('m', '20T06:00', legacy)])).toEqual({ b: null, m: 'pre' })
    expect(kinds([call('c', '20T17:30'), call('m', '20T18:30', legacy)])).toEqual({ c: null, m: 'post' })
  })

  it('★ 検知器で始業を取った後、運転の前の電話は中間。手で付けた始業の測定でも同じ。人の中間より前には足さない', () => {
    const hand = (kind: string, extra: object = {}) => ({ tenko_kinds: [kind], ...extra })
    expect(kinds([call('m', '20T06:15', legacy), call('p', '20T06:34')])).toEqual({ m: 'pre', p: 'mid' })
    expect(kinds([call('m', '20T06:15', hand('pre', legacy)), call('p', '20T06:34')])).toEqual({ p: 'mid' })
    expect(kinds([call('m', '20T06:15', hand('pre')), call('p', '20T06:34')])).toEqual({ p: null })
    expect(kinds([call('m', '20T06:15', legacy), call('p', '20T06:34'), call('h', '20T08:00', hand('mid'))])).toEqual({ m: 'pre', p: null })
    expect(autoTenkoKinds([call('m', '20T06:15', legacy), call('p', '20T06:34')], DAY).reasons.size).toBe(0)
  })

  it('★ 2 マンは 2 人とも始業・終業を付ける。人が付けた印も、その人の分だけに効く', () => {
    const by = (employee_id: string, extra: object = {}) => ({ ...legacy, employee_id, ...extra })
    expect(kinds([call('a', '20T06:01', by('e1')), call('b', '20T06:06', by('e2')), call('c', '20T17:10', by('e1')), call('d', '20T17:15', by('e2'))])).toEqual({ a: 'pre', b: 'pre', c: 'post', d: 'post' })
    expect(kinds([call('a', '20T06:01', by('e1', { tenko_kinds: ['pre'] })), call('b', '20T06:06', by('e2')), call('x', '20T06:30', { employee_id: 'e1' })])).toEqual({ b: 'pre', x: 'mid' })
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

  it('★ 付けなかった物の理由を返す。付けた物・人の印・新しい検知器には無い', () => {
    const why = (entries: Parameters<typeof autoTenkoKinds>[0], logs = DAY, now = Date.parse(iso('21T06:25'))) => Object.fromEntries(autoTenkoKinds(entries, logs, now).reasons)
    expect(why([call('a', '20T06:00'), call('b', '20T06:30'), call('m', '20T10:30', legacy), call('far', '20T22:30'), call('s', '20T22:30', { source: 'session' })])).toEqual({
      a: '同じ運行の始業は、別の電話・測定に付けました', m: '運行の途中の測定です', far: '運行の前後 4 時間より離れています',
    })
    expect(why([call('h', '20T17:10', { tenko_kinds: ['post'] }), call('a', '20T17:30'), call('c', '20T08:00'), call('n', '20T09:30', { tenko_kinds: ['mid'] })])).toEqual({
      a: '同じ運行に、手で付けた終業があります', c: 'この後に、手で付けた中間があります',
    })
    expect(why([call('a', '20T07:31')], [log('20T07:00', '運転')], Date.parse(iso('20T07:35')))).toEqual({ a: 'その後の車の動きが、まだ届いていません' })
    expect(why([call('a', '20T07:31')], [])).toEqual({ a: '前後の日に、この車の運行がありません' })
  })
})
