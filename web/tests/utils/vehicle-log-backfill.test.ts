// 点呼簿の「動態を取り直す」: 頼んで、15 秒ごとに聞き、終わったら会社ごとの状態を返し、出す 1 行を決める (Refs ippoan/alc-app#1214)
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { VehicleLogBackfillCompStatus } from '~/types'
import {
  VEHICLE_LOG_BACKFILL_POLL_MS, VEHICLE_LOG_BACKFILL_TIMEOUT_MS, VehicleLogBackfillTimeout, backfillErrorMessage, backfillNote, backfillVehicleLog, finishedBackfill,
} from '~/utils/vehicle-log-backfill'

const { startVehicleLogBackfill, getVehicleLogBackfillStatus } = vi.hoisted(() => ({ startVehicleLogBackfill: vi.fn(), getVehicleLogBackfillStatus: vi.fn() }))
vi.mock('~/utils/api', () => ({ startVehicleLogBackfill, getVehicleLogBackfillStatus }))

/** 押した時刻 = 2026-12-21 12:00 JST */
const PRESSED = Date.parse('2026-12-21T03:00:00Z')
const comp = (comp_id: string, extra: Partial<VehicleLogBackfillCompStatus> = {}): VehicleLogBackfillCompStatus => ({
  comp_id, read_date: '2026-12-21', vehicle_no: '372', requested_at: '2026-12-21T03:00:01Z', started_at: '2026-12-21T03:00:05Z', finished_at: '2026-12-21T03:01:00Z',
  vehicle_cd: '372', vehicle_name: '長崎100か372', points: 140, sent: 3, ...extra,
})
const never = (comp_id: string): VehicleLogBackfillCompStatus => ({
  comp_id, read_date: null, vehicle_no: null, requested_at: null, started_at: null, finished_at: null, vehicle_cd: null, vehicle_name: null, points: null, sent: null,
})

describe('finishedBackfill', () => {
  it('★ 頼んだ会社が全部、その日・その車番で押した後に頼まれ、その後に終わったら、その会社の状態を返す (頼んでいない会社は見ない)', () => {
    const a = comp('a')
    const b = comp('b', { error: 'vehicle_not_found', vehicle_cd: null, vehicle_name: null, points: null })
    expect(finishedBackfill([a, b, never('c')], ['a', 'b'], '2026-12-21', '372', PRESSED)).toEqual([a, b])
  })

  it.each([
    ['車番が違う (別の車の取り直し)', comp('a', { vehicle_no: '56' })],
    ['日が違う', comp('a', { read_date: '2026-12-20' })],
    ['まだ終わっていない', comp('a', { finished_at: null })],
    ['一度も取り直していない', never('a')],
    ['押すより 1 分以上前に頼まれた (前回)', comp('a', { requested_at: '2026-12-21T02:58:59Z', finished_at: '2026-12-21T02:59:30Z' })],
  ])('★ %s → まだ', (_n, r) => {
    expect(finishedBackfill([r, comp('b')], ['a', 'b'], '2026-12-21', '372', PRESSED)).toBeNull()
  })

  it('頼んだ会社が結果に居ない → まだ', () => {
    expect(finishedBackfill([comp('b')], ['a', 'b'], '2026-12-21', '372', PRESSED)).toBeNull()
  })
})

describe('backfillNote', () => {
  const notFound = (id: string) => comp(id, { error: 'vehicle_not_found', vehicle_cd: null, vehicle_name: null, points: null })

  it('★ 取り直せた会社の車名と点の数。見つからない会社は見ない。読み直す車の CD を返す', () => {
    expect(backfillNote([notFound('a'), comp('b', { vehicle_cd: '13181', vehicle_name: '長崎100か3181', points: 12 })], '3181'))
      .toEqual({ text: '長崎100か3181 の動態を 12 点 取り直しました', tone: 'ok', vehicleCd: '13181' })
  })

  it('車名が無ければ CD、それも無ければ送った車番。点が null なら 0', () => {
    expect(backfillNote([comp('a', { vehicle_name: null, points: null })], '372').text).toBe('372 の動態を 0 点 取り直しました')
    expect(backfillNote([comp('a', { vehicle_name: '', vehicle_cd: '10372' })], '372').text).toBe('10372 の動態を 140 点 取り直しました')
    expect(backfillNote([comp('a', { vehicle_name: null, vehicle_cd: null })], '372')).toEqual({ text: '372 の動態を 140 点 取り直しました', tone: 'ok', vehicleCd: null })
  })

  it('★ 全部の会社で見つからない (頼んだ会社が 0 も) → 「この車番の車が見つかりません」', () => {
    expect(backfillNote([notFound('a'), notFound('b')], '372')).toEqual({ text: 'この車番の車が見つかりません', tone: 'warn', vehicleCd: null })
    expect(backfillNote([], '372')).toEqual({ text: 'この車番の車が見つかりません', tone: 'warn', vehicleCd: null })
  })

  it('★ 2 台以上当たった → 候補の車名を出す', () => {
    expect(backfillNote([notFound('a'), comp('b', { error: 'vehicle_ambiguous: 候補 長崎100か372, 福岡100か372' })], '372'))
      .toEqual({ text: 'この車番の車が 2 台以上あるので取り直せませんでした (候補 長崎100か372, 福岡100か372)', tone: 'error', vehicleCd: null })
    expect(backfillNote([comp('b', { error: 'vehicle_ambiguous' })], '372').text).toBe('この車番の車が 2 台以上あるので取り直せませんでした')
  })

  it('その他の失敗は 1 行で。取り直せた会社があれば並べて注意の色', () => {
    expect(backfillNote([comp('a', { error: 'login failed' })], '372')).toEqual({ text: '動態を取り直せませんでした: login failed', tone: 'error', vehicleCd: null })
    expect(backfillNote([comp('a'), comp('b', { error: 'timeout' })], '372'))
      .toEqual({ text: '長崎100か372 の動態を 140 点 取り直しました。動態を取り直せませんでした: timeout', tone: 'warn', vehicleCd: '372' })
  })
})

describe('backfillErrorMessage', () => {
  const httpError = (status: number) => Object.assign(new Error('API エラー'), { status })
  it.each([
    [400, '取り直せない日付か車番です'],
    [401, '動態を取り直せるのは運行管理者か管理者だけです。ログインし直してください'],
    [403, '動態を取り直せるのは運行管理者か管理者だけです。ログインし直してください'],
    [404, 'この会社はデジタコの動態を取り直す設定がありません'],
    [502, '動態を取り直せませんでした: API エラー'],
  ])('%i → %s', (s, text) => {
    expect(backfillErrorMessage(httpError(s))).toBe(text)
  })
  it('Error でないもの', () => {
    expect(backfillErrorMessage('だめ')).toBe('動態を取り直せませんでした: だめ')
    expect(backfillErrorMessage(undefined)).toBe('動態を取り直せませんでした: undefined')
  })
})

describe('backfillVehicleLog', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: PRESSED })
    startVehicleLogBackfill.mockReset().mockResolvedValue({ queued: ['a'] })
    getVehicleLogBackfillStatus.mockReset().mockResolvedValue({ results: [never('a')] })
  })
  afterEach(() => vi.useRealTimers())

  it('★ 日と車番で頼み、15 秒ごとに聞き、終わったら会社ごとの状態を返す', async () => {
    getVehicleLogBackfillStatus
      .mockResolvedValueOnce({ results: [never('a')] })
      .mockResolvedValueOnce({ results: [comp('a', { finished_at: null })] })
      .mockResolvedValueOnce({ results: [comp('a')] })
    const p = backfillVehicleLog('2026-12-21', '372', () => false)
    await vi.advanceTimersByTimeAsync(0)
    expect(startVehicleLogBackfill.mock.calls).toEqual([['2026-12-21', '372']])
    expect(getVehicleLogBackfillStatus).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(VEHICLE_LOG_BACKFILL_POLL_MS)
    expect(getVehicleLogBackfillStatus).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(VEHICLE_LOG_BACKFILL_POLL_MS * 2)
    expect(await p).toEqual([comp('a')])
    expect(getVehicleLogBackfillStatus).toHaveBeenCalledTimes(3)
  })

  it('★ 10 分で打ち切る (40 回聞いて終わらなければ投げる)', async () => {
    const p = expect(backfillVehicleLog('2026-12-21', '372', () => false)).rejects.toBeInstanceOf(VehicleLogBackfillTimeout)
    await vi.advanceTimersByTimeAsync(VEHICLE_LOG_BACKFILL_TIMEOUT_MS)
    await p
    expect(getVehicleLogBackfillStatus).toHaveBeenCalledTimes(40)
    expect(new VehicleLogBackfillTimeout().message).toBe('10 分たっても取り直しが終わりませんでした。しばらくしてから「照合」で読み直してください')
  })

  it('画面を離れたら聞くのをやめて null', async () => {
    let left = false
    const p = backfillVehicleLog('2026-12-21', '372', () => left)
    await vi.advanceTimersByTimeAsync(VEHICLE_LOG_BACKFILL_POLL_MS)
    left = true
    await vi.advanceTimersByTimeAsync(VEHICLE_LOG_BACKFILL_POLL_MS * 3)
    expect(await p).toBeNull()
    expect(getVehicleLogBackfillStatus).toHaveBeenCalledTimes(1)
  })

  it('頼んだ会社が 0 なら待たずに空', async () => {
    startVehicleLogBackfill.mockResolvedValue({ queued: [] })
    expect(await backfillVehicleLog('2026-12-21', '372', () => false)).toEqual([])
    expect(getVehicleLogBackfillStatus).not.toHaveBeenCalled()
  })

  it('頼めないときはそのまま投げる', async () => {
    const e = Object.assign(new Error('x'), { status: 404 })
    startVehicleLogBackfill.mockRejectedValueOnce(e)
    await expect(backfillVehicleLog('2026-12-21', '372', () => false)).rejects.toBe(e)
  })
})
