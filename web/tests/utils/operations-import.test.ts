// 点呼簿の「運行を取り込む」: 頼んで、15 秒ごとに聞き、終わったら集計を返す (Refs ippoan/alc-app#1214)
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { OperationsImportCompStatus } from '~/types'
import {
  OPERATIONS_IMPORT_POLL_MS, OPERATIONS_IMPORT_TIMEOUT_MS, OperationsImportTimeout, finishedImport, importErrorMessage, importOperations,
} from '~/utils/operations-import'

const { startOperationsImport, getOperationsImportStatus } = vi.hoisted(() => ({ startOperationsImport: vi.fn(), getOperationsImportStatus: vi.fn() }))
vi.mock('~/utils/api', () => ({ startOperationsImport, getOperationsImportStatus }))

/** 押した時刻 = 2026-12-21 12:00 JST */
const PRESSED = Date.parse('2026-12-21T03:00:00Z')
const comp = (comp_id: string, extra: Partial<OperationsImportCompStatus> = {}): OperationsImportCompStatus => ({
  comp_id, read_date: '2026-12-21', requested_at: '2026-12-21T03:00:01Z', started_at: '2026-12-21T03:00:05Z', finished_at: '2026-12-21T03:02:00Z',
  listed: 5, skipped: 1, uploaded: 3, failed: 1, ...extra,
})
const never = (comp_id: string): OperationsImportCompStatus => ({
  comp_id, read_date: null, requested_at: null, started_at: null, finished_at: null, listed: null, skipped: null, uploaded: null, failed: null,
})

describe('finishedImport', () => {
  it('★ 頼んだ会社が全部、その読取日で押した後に頼まれ、その後に終わったら集計する (頼んでいない会社は見ない)', () => {
    const results = [comp('a'), comp('b', { finished_at: '2026-12-21T03:05:00Z', uploaded: 2, failed: 0, error: 'x' }), never('c')]
    expect(finishedImport(results, ['a', 'b'], '2026-12-21', PRESSED)).toEqual({
      finishedAt: '2026-12-21T03:05:00.000Z', uploaded: 5, failed: 1, failedComps: 1,
    })
  })

  it('数が null の会社は 0 と数える', () => {
    expect(finishedImport([comp('a', { uploaded: null, failed: null })], ['a'], '2026-12-21', PRESSED)).toMatchObject({ uploaded: 0, failed: 0, failedComps: 0 })
  })

  it.each([
    ['読取日が違う', comp('a', { read_date: '2026-12-20' })],
    ['まだ終わっていない', comp('a', { finished_at: null })],
    ['一度も取り込んでいない', never('a')],
    ['前の取り込みの終わり (頼んだ時刻より前)', comp('a', { finished_at: '2026-12-21T02:59:00Z' })],
    ['押すより 1 分以上前に頼まれた (前回の取り込み)', comp('a', { requested_at: '2026-12-21T02:58:59Z', finished_at: '2026-12-21T02:59:30Z' })],
  ])('★ %s → まだ', (_n, r) => {
    expect(finishedImport([r, comp('b')], ['a', 'b'], '2026-12-21', PRESSED)).toBeNull()
  })

  it('頼んだ会社が結果に居ない → まだ', () => {
    expect(finishedImport([comp('b')], ['a', 'b'], '2026-12-21', PRESSED)).toBeNull()
  })

  it('★ 端末の時計が 1 分まで進んでいても、今回の取り込みとみなす', () => {
    expect(finishedImport([comp('a', { requested_at: '2026-12-21T02:59:00Z', finished_at: '2026-12-21T02:59:30Z' })], ['a'], '2026-12-21', PRESSED))
      .toMatchObject({ finishedAt: '2026-12-21T02:59:30.000Z' })
  })
})

describe('importErrorMessage', () => {
  const httpError = (status: number) => Object.assign(new Error('API エラー'), { status })
  it.each([
    [400, '取り込めない日付です。今日までの日付を選んでください'],
    [401, '運行を取り込めるのは運行管理者か管理者だけです。ログインし直してください'],
    [403, '運行を取り込めるのは運行管理者か管理者だけです。ログインし直してください'],
    [404, 'この会社はデジタコの運行を取り込む設定がありません'],
    [502, '運行を取り込めませんでした: API エラー'],
  ])('%i → %s', (s, text) => {
    expect(importErrorMessage(httpError(s))).toBe(text)
  })
  it('Error でないもの', () => {
    expect(importErrorMessage('だめ')).toBe('運行を取り込めませんでした: だめ')
    expect(importErrorMessage(undefined)).toBe('運行を取り込めませんでした: undefined')
  })
})

describe('importOperations', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: PRESSED })
    startOperationsImport.mockReset().mockResolvedValue({ queued: ['a'] })
    getOperationsImportStatus.mockReset().mockResolvedValue({ results: [never('a')] })
  })
  afterEach(() => vi.useRealTimers())

  it('★ 読取日で頼み、15 秒ごとに聞き、終わったら集計を返す', async () => {
    getOperationsImportStatus
      .mockResolvedValueOnce({ results: [never('a')] })
      .mockResolvedValueOnce({ results: [comp('a', { finished_at: null })] })
      .mockResolvedValueOnce({ results: [comp('a')] })
    const p = importOperations('2026-12-21', () => false)
    await vi.advanceTimersByTimeAsync(0)
    expect(startOperationsImport.mock.calls).toEqual([['2026-12-21']])
    expect(getOperationsImportStatus).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(OPERATIONS_IMPORT_POLL_MS - 1)
    expect(getOperationsImportStatus).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(getOperationsImportStatus).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(OPERATIONS_IMPORT_POLL_MS * 2)
    expect(await p).toEqual({ finishedAt: '2026-12-21T03:02:00.000Z', uploaded: 3, failed: 1, failedComps: 0 })
    expect(getOperationsImportStatus).toHaveBeenCalledTimes(3)
  })

  it('★ 15 分で打ち切る (60 回聞いて終わらなければ投げる)', async () => {
    const p = expect(importOperations('2026-12-21', () => false)).rejects.toBeInstanceOf(OperationsImportTimeout)
    await vi.advanceTimersByTimeAsync(OPERATIONS_IMPORT_TIMEOUT_MS)
    await p
    expect(getOperationsImportStatus).toHaveBeenCalledTimes(60)
    expect(new OperationsImportTimeout().message).toBe('15 分たっても取り込みが終わりませんでした。しばらくしてから「照合」で読み直してください')
  })

  it('★ 画面を離れたら聞くのをやめて null', async () => {
    let left = false
    const p = importOperations('2026-12-21', () => left)
    await vi.advanceTimersByTimeAsync(OPERATIONS_IMPORT_POLL_MS)
    left = true
    await vi.advanceTimersByTimeAsync(OPERATIONS_IMPORT_POLL_MS * 3)
    expect(await p).toBeNull()
    expect(getOperationsImportStatus).toHaveBeenCalledTimes(1)
  })

  it('頼んだ会社が 0 なら待たずに 0 件', async () => {
    startOperationsImport.mockResolvedValue({ queued: [] })
    expect(await importOperations('2026-12-21', () => false)).toEqual({ finishedAt: '2026-12-21T03:00:00.000Z', uploaded: 0, failed: 0, failedComps: 0 })
    expect(getOperationsImportStatus).not.toHaveBeenCalled()
  })

  it('頼めない・進み具合を読めないときはそのまま投げる', async () => {
    const e = Object.assign(new Error('x'), { status: 404 })
    startOperationsImport.mockRejectedValueOnce(e)
    await expect(importOperations('2026-12-21', () => false)).rejects.toBe(e)
    const e2 = new Error('net')
    getOperationsImportStatus.mockRejectedValueOnce(e2)
    const p = expect(importOperations('2026-12-21', () => false)).rejects.toBe(e2)
    await vi.advanceTimersByTimeAsync(OPERATIONS_IMPORT_POLL_MS)
    await p
  })
})
