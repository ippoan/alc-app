import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bpTakenAt as takenAt } from '~/utils/bp-clock'

// 血圧計の時刻 → この PC の時計での測った時刻。時計は合っていない前提
const KEY = 'bp-clock-gaps:omron'
const OTHER_KEY = 'bp-clock-gaps:other'
const bpTakenAt = (s: number | undefined, received: Date, meter = 'omron') => takenAt(s, received, meter)
const at = (hms: string) => new Date(`2026-12-26T${hms}+09:00`)
/** 血圧計の時計。PC より 1 時間進んでいる */
const stamp = (hms: string) => Number(`20261226${hms.replaceAll(':', '')}`)

describe('bpTakenAt', () => {
  beforeEach(() => { localStorage.removeItem(KEY); localStorage.removeItem(OTHER_KEY) })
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

  it('★ 時計が 10 分遅れた別の血圧計と交互に使っても、どちらも今測ったものになる', () => {
    // [種類, 血圧計の時計, 届いた時刻]。omron は PC と同じ、other は 10 分遅れ。測って 19 秒で届く
    const readings = [
      ['omron', '10:20:01', '10:20:20'],
      ['other', '10:15:01', '10:25:20'],
      ['omron', '10:30:01', '10:30:20'],
      ['other', '10:25:01', '10:35:20'],
      ['omron', '10:40:01', '10:40:20'],
    ] as const
    for (const [meter, clock, received] of readings) {
      expect(bpTakenAt(stamp(clock), at(received), meter)).toEqual(at(received))
    }
    // どちらの種類でも、5 分遅れて届いた値は前に測ったものと分かる
    expect(bpTakenAt(stamp('10:45:01'), at('10:50:20'), 'omron')).toEqual(at('10:45:20'))
    expect(bpTakenAt(stamp('10:45:01'), at('11:00:20'), 'other')).toEqual(at('10:55:20'))
  })

  it('★ 溜まった古い記録が続けて届いても、時計が変わったとは取り違えない', () => {
    bpTakenAt(stamp('10:00:01'), at('10:00:05'))
    // 10:10:01 と 10:11:01 に測った 2 件が、10:20 の接続でまとめて届いた
    expect(bpTakenAt(stamp('10:10:01'), at('10:20:05'))).toEqual(at('10:10:05'))
    expect(bpTakenAt(stamp('10:11:01'), at('10:20:06'))).toEqual(at('10:11:05'))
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
    localStorage.setItem(KEY, '[null,5,{"gap":1},{"gap":1,"at":"x"}]')
    expect(bpTakenAt(stamp('11:00:01'), at('10:00:05'))).toEqual(at('10:00:05'))
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    expect(bpTakenAt(stamp('11:01:01'), at('10:01:05'))).toEqual(at('10:01:05'))
  })
})
