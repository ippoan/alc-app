// 照合の後の枠の手入れを預かり、静脈のシリアルが空いたときに 1 件ずつ回す (Refs ippoan/alc-app#813)
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'
import type { VeinModulePort } from '~/utils/vein-module'
import { readReloadContext, resetReloadContext } from '~/composables/useKioskScreen'
import { snapshotVeinLines } from '~/utils/vein-line-log'
import {
  enqueueVeinTend,
  pendingVeinTendCount,
  resetVeinTendQueue,
  runVeinTendJob,
  startVeinTendRunner,
  VEIN_TEND_IDLE_MS,
  VEIN_TEND_QUEUE_MAX,
} from '~/utils/vein-tend-queue'

const mod = vi.hoisted(() => ({
  rotateVeinModuleRecord: vi.fn(async (..._args: unknown[]) => false),
  relearnOnHit: vi.fn(async (..._args: unknown[]) => {}),
}))
vi.mock('~/utils/vein-module', () => mod)

const port = { isConnected: ref(true) } as unknown as VeinModulePort
const RECORD = new Uint8Array([1])

/** シリアルの空きの見せかけ */
const serial = { pending: false, idle: VEIN_TEND_IDLE_MS }
const runnerOpts = () => ({ port, hasPendingRequest: () => serial.pending, msSinceActivity: () => serial.idle })

/** 本人の枠 `id` に当たった仕事 */
const hit = (id: number, rotate = false) => ({ employeeId: 'emp-1', match: { id, record: RECORD }, rotate, others: new Set<number>(), scope: 'default' as const })

/** 診断ログのうち手入れの行 (時刻を落とす) */
const tendLines = () => snapshotVeinLines().split('\n').filter(l => l.includes('PC VEIN TEND')).map(l => l.replace(/^.*?PC VEIN TEND/, 'TEND').replace(/waited=\d+/, 'waited'))

describe('vein-tend-queue', () => {
  let before: number
  beforeEach(() => {
    vi.clearAllMocks()
    resetVeinTendQueue()
    resetReloadContext()
    serial.pending = false
    serial.idle = VEIN_TEND_IDLE_MS
    before = tendLines().length
  })
  afterEach(() => { vi.useRealTimers() })
  const newLines = () => tendLines().slice(before)

  describe('enqueueVeinTend', () => {
    it('手入れするものが無ければ預けない', () => {
      enqueueVeinTend({ employeeId: 'emp-1', match: null, rotate: false, others: new Set() })
      expect(pendingVeinTendCount()).toBe(0)
      expect(newLines()).toEqual([])
    })

    it('★ 同じ枠の仕事は新しい方で置き換える。他人の枠だけの仕事は枠の並びで見分ける', () => {
      enqueueVeinTend(hit(12))
      enqueueVeinTend({ employeeId: 'emp-1', match: null, rotate: false, others: new Set([14, 13]) })
      enqueueVeinTend(hit(12, true))
      enqueueVeinTend({ employeeId: 'emp-2', match: null, rotate: false, others: new Set([13, 14]) })
      expect(pendingVeinTendCount()).toBe(2)
      expect(newLines()).toEqual(['TEND QUEUED 12', 'TEND QUEUED 13,14', 'TEND QUEUED 12', 'TEND QUEUED 13,14'])
    })

    it(`★ ${VEIN_TEND_QUEUE_MAX} 件を超えたら古い方を捨てて残す`, () => {
      for (let id = 1; id <= VEIN_TEND_QUEUE_MAX + 1; id++) enqueueVeinTend(hit(id))
      expect(pendingVeinTendCount()).toBe(VEIN_TEND_QUEUE_MAX)
      expect(newLines()).toContain('TEND DROPPED 1')
    })
  })

  describe('runVeinTendJob', () => {
    it('入れ替えが枠を書き直したら確かめを飛ばし、他人の枠を書き直す (本人の枠と同じ枠は 2 度やらない)', async () => {
      mod.rotateVeinModuleRecord.mockResolvedValueOnce(true)
      await runVeinTendJob(port, { ...hit(12, true), others: new Set([12, 13]) })
      expect(mod.rotateVeinModuleRecord).toHaveBeenCalledWith(port, { id: 12, record: RECORD }, 'emp-1', 'default')
      expect(mod.relearnOnHit.mock.calls).toEqual([[port, 13, 'emp-1', 'default']])
    })

    it('入れ替えが書き直さなかったら、入れ替えの後に確かめる', async () => {
      await runVeinTendJob(port, hit(12, true))
      expect(mod.rotateVeinModuleRecord).toHaveBeenCalledTimes(1)
      expect(mod.relearnOnHit).toHaveBeenCalledWith(port, 12, 'emp-1', 'default')
    })

    it('入れ替えない設定なら確かめだけ。本人の枠に当たらなかった回は他人の枠だけ', async () => {
      await runVeinTendJob(port, hit(12))
      await runVeinTendJob(port, { employeeId: 'emp-1', match: null, rotate: false, others: new Set([14]) })
      expect(mod.rotateVeinModuleRecord).not.toHaveBeenCalled()
      expect(mod.relearnOnHit.mock.calls.map(c => c[1])).toEqual([12, 14])
    })
  })

  describe('startVeinTendRunner', () => {
    beforeEach(() => { vi.useFakeTimers() })

    it('★ 照合の直後 (最後の活動から 10 秒たっていない) は待ち、空いたら 1 件ずつ回す。走っている間だけ載せ替えを止める', async () => {
      serial.idle = 0
      let finish: () => void = () => {}
      mod.relearnOnHit.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve }))
      const stop = startVeinTendRunner(runnerOpts())
      enqueueVeinTend(hit(12))
      enqueueVeinTend(hit(13))
      // 預けている間は載せ替えを止めない
      expect(readReloadContext().blocked).toBe(0)
      await vi.advanceTimersByTimeAsync(VEIN_TEND_IDLE_MS - 1)
      expect(mod.relearnOnHit).not.toHaveBeenCalled()
      serial.idle = VEIN_TEND_IDLE_MS
      await vi.advanceTimersByTimeAsync(1)
      expect(mod.relearnOnHit.mock.calls.map(c => c[1])).toEqual([12])
      expect(readReloadContext().blocked).toBe(1)
      expect(newLines()).toContain('TEND RUN 12 waited')
      // 走り終えたら載せ替えの止めを解き、次の 1 件はまた空きを待つ (手入れ自身の活動の後)
      serial.idle = 0
      finish()
      await vi.advanceTimersByTimeAsync(0)
      expect(readReloadContext().blocked).toBe(0)
      expect(pendingVeinTendCount()).toBe(1)
      serial.idle = VEIN_TEND_IDLE_MS
      await vi.advanceTimersByTimeAsync(VEIN_TEND_IDLE_MS)
      expect(mod.relearnOnHit.mock.calls.map(c => c[1])).toEqual([12, 13])
      expect(pendingVeinTendCount()).toBe(0)
      stop()
    })

    it('★ 応答待ちの要求があれば (画面共有中でも) 回さずに待ち直す', async () => {
      serial.pending = true
      const stop = startVeinTendRunner(runnerOpts())
      enqueueVeinTend(hit(12))
      await vi.advanceTimersByTimeAsync(VEIN_TEND_IDLE_MS * 3)
      expect(mod.relearnOnHit).not.toHaveBeenCalled()
      serial.pending = false
      await vi.advanceTimersByTimeAsync(VEIN_TEND_IDLE_MS)
      expect(mod.relearnOnHit).toHaveBeenCalledTimes(1)
      stop()
    })

    it('始める前に預かっていた仕事も回す。手入れの失敗は警告だけで、次へ進む', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      mod.relearnOnHit.mockRejectedValueOnce(new Error('boom'))
      enqueueVeinTend(hit(12))
      enqueueVeinTend(hit(13))
      const stop = startVeinTendRunner(runnerOpts())
      await vi.advanceTimersByTimeAsync(0)
      expect(warn).toHaveBeenCalledWith('[vein] 照合の後の枠の手入れに失敗しました:', expect.any(Error))
      await vi.advanceTimersByTimeAsync(1)
      expect(mod.relearnOnHit.mock.calls.map(c => c[1])).toEqual([12, 13])
      warn.mockRestore()
      stop()
    })

    it('止めたら回さない (待ちの時計も外す)。止めた後に預けても起きない', async () => {
      serial.idle = 0
      const stop = startVeinTendRunner(runnerOpts())
      enqueueVeinTend(hit(12))
      stop()
      serial.idle = VEIN_TEND_IDLE_MS
      await vi.advanceTimersByTimeAsync(VEIN_TEND_IDLE_MS * 2)
      enqueueVeinTend(hit(13))
      await vi.advanceTimersByTimeAsync(VEIN_TEND_IDLE_MS * 2)
      expect(mod.relearnOnHit).not.toHaveBeenCalled()
      expect(pendingVeinTendCount()).toBe(2)
      // 待ちの無いときに止めても害は無い
      resetVeinTendQueue()
      startVeinTendRunner(runnerOpts())()
    })

    it('回し手が 2 つあっても 1 件は 1 回だけ (先に取られたら何もしない)', async () => {
      const stopA = startVeinTendRunner(runnerOpts())
      const stopB = startVeinTendRunner(runnerOpts())
      enqueueVeinTend(hit(12))
      await vi.advanceTimersByTimeAsync(0)
      expect(mod.relearnOnHit).toHaveBeenCalledTimes(1)
      stopA()
      stopB()
    })
  })
})
