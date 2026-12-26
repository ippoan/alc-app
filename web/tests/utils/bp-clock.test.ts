import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bpTakenAt } from '~/utils/bp-clock'

// 血圧計の時刻 → この PC の時計での測った時刻。時計は合っていない前提
const KEY = 'bp-clock-gaps'
const at = (hms: string) => new Date(`2026-12-26T${hms}+09:00`)
/** 血圧計の時計。PC より 1 時間進んでいる */
const stamp = (hms: string) => Number(`20261226${hms.replaceAll(':', '')}`)

describe('bpTakenAt', () => {
  beforeEach(() => localStorage.removeItem(KEY))
  afterEach(() => vi.restoreAllMocks())

  it('時刻が無い・日付にならないものは null で、覚えも変えない', () => {
    expect(bpTakenAt(undefined, at('10:00:00'))).toBeNull()
    expect(bpTakenAt(0, at('10:00:00'))).toBeNull()
    expect(bpTakenAt(20261399999999, at('10:00:00'))).toBeNull()
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it('★ 時計がずれていても、遅れて届いた値は測った時刻になる', () => {
    expect(bpTakenAt(stamp('11:00:01'), at('10:00:05'))).toEqual(at('10:00:05'))
    // 5 分遅れて届いた
    expect(bpTakenAt(stamp('11:10:01'), at('10:15:05'))).toEqual(at('10:10:05'))
    // その後にすぐ届いた値は、今
    expect(bpTakenAt(stamp('11:20:01'), at('10:20:05'))).toEqual(at('10:20:05'))
  })

  it('最初の 1 件が遅れていても、すぐ届いた回でずれを直す', () => {
    bpTakenAt(stamp('11:00:01'), at('10:05:05'))
    expect(bpTakenAt(stamp('11:20:01'), at('10:20:05'))).toEqual(at('10:20:05'))
    expect(bpTakenAt(stamp('11:30:01'), at('10:35:05'))).toEqual(at('10:30:05'))
  })

  it('★ 血圧計の時計が戻ったら、同じずれが 2 件続いたところで合わせ直す (ずっと断り続けない)', () => {
    bpTakenAt(stamp('11:00:01'), at('10:00:05'))
    bpTakenAt(stamp('11:05:01'), at('10:05:05'))
    // 時計が 1 時間戻った。1 件目は遅れて届いたように見える
    expect(bpTakenAt(stamp('10:10:01'), at('10:10:05'))).toEqual(at('09:10:05'))
    expect(bpTakenAt(stamp('10:12:01'), at('10:12:05'))).toEqual(at('10:12:05'))
    expect(bpTakenAt(stamp('10:14:01'), at('10:14:05'))).toEqual(at('10:14:05'))
  })

  it('秒が 00 なら、その分の終わりまで後ろへ見る。届いた時刻は越えない', () => {
    bpTakenAt(stamp('11:00:01'), at('10:00:01'))
    expect(bpTakenAt(stamp('11:10:00'), at('10:20:00'))).toEqual(at('10:11:00'))
    expect(bpTakenAt(stamp('11:30:00'), at('10:30:20'))).toEqual(at('10:30:20'))
  })

  it('覚えるのは直近の 10 件', () => {
    for (let m = 10; m < 25; m++) bpTakenAt(stamp(`11:${m}:01`), at(`10:${m}:01`))
    expect(JSON.parse(localStorage.getItem(KEY)!)).toHaveLength(10)
  })

  it('覚えが壊れている・読み書きできないときも、この 1 件は判定する', () => {
    localStorage.setItem(KEY, '{')
    expect(bpTakenAt(stamp('11:00:01'), at('10:00:05'))).toEqual(at('10:00:05'))
    localStorage.setItem(KEY, '{"a":1}')
    expect(bpTakenAt(stamp('11:00:01'), at('10:00:05'))).toEqual(at('10:00:05'))
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    expect(bpTakenAt(stamp('11:01:01'), at('10:01:05'))).toEqual(at('10:01:05'))
  })
})
