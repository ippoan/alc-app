import { describe, it, expect } from 'vitest'
import { nthCallsOfDay } from '~/utils/phone-call-nth'
import type { PhoneCall } from '~/types'

let id = 0
/** 日本時間で書いた着信 (番号は架空) */
const call = (time: string, extra: Partial<PhoneCall> = {}): PhoneCall => ({
  id: `c${id++}`, source: 'auto', phone_mac: '02:00:00:00:00:0a', caller_number: '0300000000', caller_name: null, memo: null,
  started_at: new Date(`2026-12-${time}+09:00`).toISOString(), answered_at: null, ended_at: null, dev: false,
  employee_id: null, employee_name: null, employee_code: null, ...extra,
})
/** 一覧と同じ新しい順で渡し、渡した順 (古い順) に `何回目` か `新 何回目` を並べる */
const nth = (calls: PhoneCall[], limit = 200) => {
  const result = nthCallsOfDay([...calls].reverse(), limit)
  return calls.map((c) => {
    const r = result.get(c.id)
    return r?.latest ? `新 ${r.n}` : r?.n
  })
}

describe('nthCallsOfDay', () => {
  it('★ 同じ番号の着信を、古い順に 1 から数える。番号が違えば別に数える', () => {
    const other = { caller_number: '0300000001' }
    expect(nth([call('20T09:00:00'), call('20T10:00:00', other), call('20T11:00:00'), call('20T12:00:00'), call('20T13:00:00', other)])).toEqual([1, 1, 2, '新 3', '新 2'])
  })

  it('★ その日に 1 件だけなら 1。次の着信が入ると、前の「新」は数字に戻る', () => {
    const calls = [call('20T09:00:00'), call('20T10:00:00'), call('20T11:00:00')]
    expect([1, 2, 3].map(n => nth(calls.slice(0, n)))).toEqual([[1], [1, '新 2'], [1, 2, '新 3']])
  })

  it('★ 日本時間の 0 時で 1 に戻る', () => {
    expect(nth([call('19T08:59:59'), call('19T23:59:59'), call('20T00:00:00'), call('20T09:00:00')])).toEqual([1, '新 2', 1, '新 2'])
  })

  it('★ 別の携帯にかけても、手入力 (ハイフン入り) でも同じ人として数える', () => {
    expect(nth([
      call('20T09:00:00'), call('20T10:00:00', { phone_mac: '02:00:00:00:00:0b' }), call('20T11:00:00', { source: 'manual', phone_mac: null, caller_number: '03-0000-0000' }),
    ])).toEqual([1, 2, '新 3'])
  })

  it('★ 社員が決まっていれば番号が違っても社員で数え、社員でない番号とは混ぜない', () => {
    const employee = { employee_id: 'e1' }
    expect(nth([
      call('20T09:00:00', employee), call('20T10:00:00', { ...employee, caller_number: '0300000001' }), call('20T11:00:00'), call('20T12:00:00', { employee_id: 'e2' }),
      call('20T13:00:00', employee),
    ])).toEqual([1, 2, 1, 1, '新 3'])
  })

  it('番号の無い着信には付けず、数にも入れない', () => {
    expect(nth([call('20T09:00:00'), call('20T10:00:00', { caller_number: null }), call('20T11:00:00')])).toEqual([1, undefined, '新 2'])
  })

  it('★ 上限いっぱいのときは、途中で切れている一番古い日にだけ付けない', () => {
    const calls = [call('18T10:00:00'), call('18T11:00:00', { caller_number: null }), call('19T09:00:00'), call('19T10:00:00')]
    expect(nth(calls, 5)).toEqual([1, undefined, 1, '新 2'])
    expect(nth(calls, 4)).toEqual([undefined, undefined, 1, '新 2'])
    expect(nth([], 0)).toEqual([])
  })

  it('同じ時刻なら、一覧で下に在る方を先に数える。並びが時刻の順でなくても合う', () => {
    expect(nth([call('20T09:00:00'), call('20T09:00:00')])).toEqual([1, '新 2'])
    expect(nth([call('20T12:00:00'), call('20T09:00:00')])).toEqual(['新 2', 1])
  })
})
