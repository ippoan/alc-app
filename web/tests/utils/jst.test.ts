import { describe, it, expect } from 'vitest'

import { jstDateEndIso, jstDateStartIso, jstMonthDay, jstTodayDate, jstTodayStartIso, shiftJstDate } from '~/utils/jst'

// サーバ側 (rust-alc-api の list_today_punches) と同じ境界であることを固定する。
// ずれると「今日の打刻」がクライアントとサーバで食い違う
// (Refs ippoan/alc-app-s3#134)
describe('jstTodayStartIso', () => {
  it('JST の日付が UTC より進んでいる時間帯 (JST 00:30)', () => {
    // 2026-09-04T15:30Z = JST 09-05 00:30 → JST 09-05 の 0 時
    expect(jstTodayStartIso(new Date('2026-09-04T15:30:00Z')))
      .toBe('2026-09-04T15:00:00.000Z')
  })

  it('同じ UTC 日でも JST では前日 (JST 23:30)', () => {
    // 2026-09-04T14:30Z = JST 09-04 23:30 → JST 09-04 の 0 時
    expect(jstTodayStartIso(new Date('2026-09-04T14:30:00Z')))
      .toBe('2026-09-03T15:00:00.000Z')
  })

  it('ちょうど JST 0 時', () => {
    expect(jstTodayStartIso(new Date('2026-09-04T15:00:00Z')))
      .toBe('2026-09-04T15:00:00.000Z')
  })

  it('JST 昼', () => {
    // 2026-09-05T03:00Z = JST 09-05 12:00
    expect(jstTodayStartIso(new Date('2026-09-05T03:00:00Z')))
      .toBe('2026-09-04T15:00:00.000Z')
  })
})

describe('jstTodayDate', () => {
  it('JST では翌日に入っている時間帯 (UTC 15:30 = JST 00:30)', () => {
    // toISOString().slice(0, 10) だと 2026-09-04 になってしまう時刻
    expect(jstTodayDate(new Date('2026-09-04T15:30:00Z'))).toBe('2026-09-05')
  })

  it('同じ UTC 日で JST も同じ日 (UTC 03:00 = JST 12:00)', () => {
    expect(jstTodayDate(new Date('2026-09-05T03:00:00Z'))).toBe('2026-09-05')
  })

  it('ちょうど JST 0 時', () => {
    expect(jstTodayDate(new Date('2026-09-04T15:00:00Z'))).toBe('2026-09-05')
  })

  it('JST 23:59', () => {
    expect(jstTodayDate(new Date('2026-09-05T14:59:00Z'))).toBe('2026-09-05')
  })
})

describe('jstDateStartIso / jstDateEndIso / shiftJstDate / jstMonthDay', () => {
  it('暦日の JST 0 時と、その日の終わり (翌日 0 時の 1 ミリ秒前)', () => {
    expect(jstDateStartIso('2026-12-16')).toBe('2026-12-15T15:00:00.000Z')
    expect(jstDateEndIso('2026-12-16')).toBe('2026-12-16T14:59:59.999Z')
  })

  it('日をずらす (月・年をまたぐ)', () => {
    expect(shiftJstDate('2026-12-16', -1)).toBe('2026-12-15')
    expect(shiftJstDate('2026-03-01', -1)).toBe('2026-02-28')
    expect(shiftJstDate('2026-12-31', 1)).toBe('2027-01-01')
  })

  it('M/D で返す (先頭の 0 を落とす)', () => {
    expect(jstMonthDay('2026-01-05')).toBe('1/5')
    expect(jstMonthDay('2026-12-16')).toBe('12/16')
  })
})
