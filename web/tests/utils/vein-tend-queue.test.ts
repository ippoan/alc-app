// 照合の後の枠の手入れを預かり、静脈のシリアルが空いたときに 1 件ずつ回す (Refs ippoan/alc-app#813)
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'
import type { VeinAuthLogItem, VeinModulePort } from '~/utils/vein-module'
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
  VEIN_TEND_RESTORE_MAX_AGE_MS,
} from '~/utils/vein-tend-queue'

const mod = vi.hoisted(() => ({
  rotateVeinModuleRecord: vi.fn(async (..._args: unknown[]) => false),
  relearnOnHit: vi.fn(async (..._args: unknown[]) => {}),
  // 認証ログを覚えから送る (中身は utils/vein-module.test.ts)。返すのは読んだ覚え
  sendVeinStudyAuthShots: vi.fn(async (..._args: unknown[]) => ({ kind: 'ok', study: new Uint8Array([9]) }) as unknown),
}))
vi.mock('~/utils/vein-module', () => mod)

const port = { isConnected: ref(true) } as unknown as VeinModulePort
const RECORD = new Uint8Array([1])

/** シリアルの空きの見せかけ */
const serial = { pending: false, idle: VEIN_TEND_IDLE_MS }
const runnerOpts = () => ({ port, hasPendingRequest: () => serial.pending, msSinceActivity: () => serial.idle })

/** 本人の枠 `id` に当たった仕事 */
const hit = (id: number, rotate = false) => ({ employeeId: 'emp-1', match: { id, record: RECORD }, rotate, others: new Set<number>(), scope: 'default' as const })

/** 覚えの位置 `k` の認証ログの件 */
const log = (k: number, generation = 0): VeinAuthLogItem => ({ studyIndex: k, module: { result: 'IDENTIFIED', slot: 12, hit: 'self', score: null, thresholds: null }, captured_at: 't', firmware: null, generation })

/** 素の照合で本人の枠 `id` に当たり、覚えの位置 `k` に書いた仕事 (認証ログの件つき) */
const plainHit = (id: number, k: number | null, extra: Partial<ReturnType<typeof hit>> & { authLogOnly?: boolean, pruneStudy?: boolean } = {}) => ({
  ...hit(id),
  match: { id, record: null, studyIndex: k },
  authLogs: k === null ? [] : [log(k)],
  ...extra,
})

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

  describe('認証ログの件の置き換え (Refs ippoan/alc-app#813)', () => {
    /** 預かっている 1 件を回して、送った認証ログの件の覚えの位置を返す */
    async function sentIndexes(): Promise<number[][]> {
      vi.useFakeTimers()
      const stop = startVeinTendRunner(runnerOpts())
      await vi.advanceTimersByTimeAsync(0)
      stop()
      return mod.sendVeinStudyAuthShots.mock.calls.map(c => (c[3] as VeinAuthLogItem[]).map(i => i.studyIndex))
    }
    const authLines = () => snapshotVeinLines().split('\n').filter(l => l.includes('PC VEIN AUTHLOG SKIP OVERWRITTEN')).length

    it('★ 同じ枠の新しい照合が違う位置に書いたら、古い件は引き継ぐ。同じ位置の古い件は上書きされたので捨てる (OVERWRITTEN)', async () => {
      const skipped = authLines()
      enqueueVeinTend(plainHit(12, 3))
      enqueueVeinTend(plainHit(12, 5))
      enqueueVeinTend(plainHit(12, 3))
      expect(pendingVeinTendCount()).toBe(1)
      expect(await sentIndexes()).toEqual([[5, 3]])
      expect(authLines() - skipped).toBe(1)
    })

    it('★ 新しい照合の位置が分からない (KEEP ALL で通った・他人の枠の仕事) なら古い件は全部捨てる', async () => {
      const skipped = authLines()
      enqueueVeinTend(plainHit(12, 3))
      enqueueVeinTend(hit(12))
      enqueueVeinTend(plainHit(13, 4))
      enqueueVeinTend({ employeeId: 'emp-1', match: null, rotate: false, others: new Set([13]) })
      expect(pendingVeinTendCount()).toBe(2)
      expect(await sentIndexes()).toEqual([])
      expect(authLines() - skipped).toBe(2)
    })

    it('★ 新しい方が「認証ログだけ」なら古い方の手入れ (入れ替え・確かめ) を残す。逆なら新しい方の手入れにする', async () => {
      enqueueVeinTend(plainHit(12, 3, { rotate: true }))
      enqueueVeinTend(plainHit(12, 5, { authLogOnly: true }))
      vi.useFakeTimers()
      let stop = startVeinTendRunner(runnerOpts())
      await vi.advanceTimersByTimeAsync(0)
      stop()
      expect(mod.sendVeinStudyAuthShots.mock.calls[0]![3]).toEqual([log(3), log(5)])
      expect(mod.rotateVeinModuleRecord).toHaveBeenCalledTimes(1)
      vi.clearAllMocks()
      enqueueVeinTend(plainHit(13, 3, { authLogOnly: true }))
      enqueueVeinTend(plainHit(13, 5))
      stop = startVeinTendRunner(runnerOpts())
      await vi.advanceTimersByTimeAsync(0)
      stop()
      expect(mod.sendVeinStudyAuthShots.mock.calls[0]![3]).toEqual([log(3), log(5)])
      expect(mod.relearnOnHit).toHaveBeenCalledTimes(1)
    })

    it('★ 同じ枠の 1:N の仕事を置き換えても、どちらかが覚えを消す仕事なら消す (pruneStudy を落とさない)', async () => {
      enqueueVeinTend(plainHit(13, 3, { authLogOnly: true, pruneStudy: true }))
      enqueueVeinTend(plainHit(13, 5, { authLogOnly: true }))
      vi.useFakeTimers()
      const stop = startVeinTendRunner(runnerOpts())
      await vi.advanceTimersByTimeAsync(0)
      stop()
      expect(mod.relearnOnHit).toHaveBeenCalledTimes(1)
    })
  })

  describe('runVeinTendJob', () => {
    it('★ 認証ログの件があれば、覚えを読んで送ってから入れ替える (入れ替えると覚えが 0 になる)。読んだ覚えを入れ替え・確かめに渡す', async () => {
      const order: string[] = []
      const READ = { kind: 'ok', study: new Uint8Array([9]) }
      mod.sendVeinStudyAuthShots.mockImplementationOnce(async () => { order.push('send'); return READ })
      mod.rotateVeinModuleRecord.mockImplementationOnce(async () => { order.push('rotate'); return false })
      mod.relearnOnHit.mockImplementationOnce(async () => { order.push('relearn') })
      const job = plainHit(12, 3, { rotate: true })
      await runVeinTendJob(port, job)
      expect(order).toEqual(['send', 'rotate', 'relearn'])
      expect(mod.sendVeinStudyAuthShots).toHaveBeenCalledWith(port, 12, 'emp-1', [log(3)], 'default')
      expect(mod.rotateVeinModuleRecord).toHaveBeenCalledWith(port, job.match, 'emp-1', 'default', READ)
      expect(mod.relearnOnHit).toHaveBeenCalledWith(port, 12, 'emp-1', 'default', READ)
    })

    it('★ 認証ログだけの仕事は送って終わる (入れ替え・確かめ・他人の枠はしない)。件が無ければ送らない', async () => {
      await runVeinTendJob(port, plainHit(13, 3, { authLogOnly: true, others: new Set([14]) }))
      expect(mod.sendVeinStudyAuthShots).toHaveBeenCalledTimes(1)
      expect(mod.rotateVeinModuleRecord).not.toHaveBeenCalled()
      expect(mod.relearnOnHit).not.toHaveBeenCalled()
      await runVeinTendJob(port, plainHit(12, null))
      expect(mod.sendVeinStudyAuthShots).toHaveBeenCalledTimes(1)
      expect(mod.relearnOnHit).toHaveBeenCalledWith(port, 12, 'emp-1', 'default', undefined)
    })

    it('★ 1:N の仕事で pruneStudy なら、送った後に枠の持ち主の指でない覚えを消す (読んだ覚えを渡す)。認証ログが無くても消す', async () => {
      const READ = { kind: 'ok', study: new Uint8Array([9]) }
      mod.sendVeinStudyAuthShots.mockResolvedValueOnce(READ)
      await runVeinTendJob(port, plainHit(13, 3, { authLogOnly: true, pruneStudy: true, others: new Set([14]) }))
      expect(mod.relearnOnHit.mock.calls).toEqual([[port, 13, 'emp-1', 'default', READ]])
      expect(mod.rotateVeinModuleRecord).not.toHaveBeenCalled()
      vi.clearAllMocks()
      await runVeinTendJob(port, { employeeId: 'emp-9', match: { id: 15, record: null }, rotate: false, others: new Set(), authLogOnly: true, pruneStudy: true })
      expect(mod.sendVeinStudyAuthShots).not.toHaveBeenCalled()
      expect(mod.relearnOnHit.mock.calls).toEqual([[port, 15, 'emp-9', undefined, undefined]])
    })

    it('入れ替えが枠を書き直したら確かめを飛ばし、他人の枠を書き直す (本人の枠と同じ枠は 2 度やらない)', async () => {
      mod.rotateVeinModuleRecord.mockResolvedValueOnce(true)
      await runVeinTendJob(port, { ...hit(12, true), others: new Set([12, 13]) })
      expect(mod.rotateVeinModuleRecord).toHaveBeenCalledWith(port, { id: 12, record: RECORD }, 'emp-1', 'default', undefined)
      expect(mod.relearnOnHit.mock.calls).toEqual([[port, 13, 'emp-1', 'default']])
    })

    it('入れ替えが書き直さなかったら、入れ替えの後に確かめる', async () => {
      await runVeinTendJob(port, hit(12, true))
      expect(mod.rotateVeinModuleRecord).toHaveBeenCalledTimes(1)
      expect(mod.relearnOnHit).toHaveBeenCalledWith(port, 12, 'emp-1', 'default', undefined)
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

  describe('画面を読み込み直しても預かった件を残す (sessionStorage)', () => {
    const KEY = 'alc-vein-tend-queue'
    const stored = () => JSON.parse(sessionStorage.getItem(KEY)!) as { key: string; at: number; job: Record<string, unknown> }[]

    /** module を読み込み直す (画面の読み込み直し)。診断ログも読み込み直した側のものを返す */
    async function reload() {
      vi.resetModules()
      const q = await import('~/utils/vein-tend-queue')
      const { snapshotVeinLines: snap } = await import('~/utils/vein-line-log')
      const lines = () => snap().split('\n').filter(l => l.includes('PC VEIN TEND')).map(l => l.replace(/^.*?PC VEIN TEND/, 'TEND'))
      return { q, lines }
    }

    it('★ 積むと全体を保存する。撮影そのもの (record) は保存せず、others は配列、認証ログの件はそのまま', () => {
      const authLog = log(4, 2)
      enqueueVeinTend({ ...hit(12, true), match: { id: 12, record: RECORD, studyIndex: 4, authLog }, authLogs: [authLog] })
      enqueueVeinTend({ employeeId: 'emp-2', match: null, rotate: false, others: new Set([14, 13]) })
      const s = stored()
      expect(s.map(q => q.key)).toEqual(['12', '13,14'])
      expect(s[0]!.job).toEqual({ employeeId: 'emp-1', match: { id: 12, record: null, studyIndex: 4, authLog }, rotate: true, others: [], authLogs: [authLog], scope: 'default' })
      expect(s[1]!.job).toMatchObject({ match: null, others: [14, 13] })
      expect(typeof s[0]!.at).toBe('number')
      expect(sessionStorage.getItem(KEY)).not.toContain('"record":{')
    })

    it(`★ ${VEIN_TEND_QUEUE_MAX} 件を超えて捨てた後も、保存は残した件と合う`, () => {
      for (let id = 1; id <= VEIN_TEND_QUEUE_MAX + 1; id++) enqueueVeinTend(hit(id))
      expect(stored().map(q => q.key)).toEqual(Array.from({ length: VEIN_TEND_QUEUE_MAX }, (_, i) => String(i + 2)))
    })

    it('★ 取り出した時点 (走らせる前) で保存から消す: 走りかけで読み込み直された 1 件は回さない', async () => {
      vi.useFakeTimers()
      let release!: () => void
      mod.relearnOnHit.mockImplementationOnce(() => new Promise<void>((r) => { release = r }))
      enqueueVeinTend(hit(12))
      enqueueVeinTend(hit(13))
      const stop = startVeinTendRunner(runnerOpts())
      await vi.advanceTimersByTimeAsync(0)
      // 12 が走っている最中: 保存には 13 だけ
      expect(mod.relearnOnHit).toHaveBeenCalledTimes(1)
      expect(stored().map(q => q.key)).toEqual(['13'])
      const { q } = await reload()
      expect(q.pendingVeinTendCount()).toBe(1)
      release()
      stop()
    })

    it('★ 読み戻しで件が戻り、others は Set に直る。回すと record は null のまま本人の枠・他人の枠を手入れする', async () => {
      enqueueVeinTend({ ...hit(12, true), others: new Set([13, 12]) })
      enqueueVeinTend({ employeeId: 'emp-2', match: null, rotate: false, others: new Set([15]) })
      const { q, lines } = await reload()
      expect(q.pendingVeinTendCount()).toBe(2)
      expect(lines()).toContain('TEND RESTORED 2')
      // 読み戻しの後も保存は同じ件を指す (次の取り出しで消える)
      expect(stored().map(x => x.key)).toEqual(['12', '15'])
      vi.useFakeTimers()
      const stop = q.startVeinTendRunner(runnerOpts())
      await vi.advanceTimersByTimeAsync(VEIN_TEND_IDLE_MS * 3)
      stop()
      expect(mod.rotateVeinModuleRecord).toHaveBeenCalledWith(port, { id: 12, record: null }, 'emp-1', 'default', undefined)
      expect(mod.relearnOnHit.mock.calls.map(c => c[1])).toEqual([12, 13, 15])
      expect(q.pendingVeinTendCount()).toBe(0)
      expect(stored()).toEqual([])
    })

    it(`★ 積んでから ${VEIN_TEND_RESTORE_MAX_AGE_MS / 60_000} 分を越えた件は読み戻さず捨てる (EXPIRED)`, async () => {
      enqueueVeinTend(hit(12))
      enqueueVeinTend(hit(13))
      const s = stored()
      s[0]!.at = Date.now() - VEIN_TEND_RESTORE_MAX_AGE_MS - 1
      sessionStorage.setItem(KEY, JSON.stringify(s))
      const { q, lines } = await reload()
      expect(q.pendingVeinTendCount()).toBe(1)
      expect(lines()).toEqual(expect.arrayContaining(['TEND EXPIRED 12', 'TEND RESTORED 1']))
    })

    it('全部が古ければ RESTORED は出さない。保存が無ければ何も出さず空で始める', async () => {
      sessionStorage.setItem(KEY, JSON.stringify([{ key: '12', at: 0, job: { employeeId: 'e', match: null, rotate: false, others: [12] } }]))
      let r = await reload()
      expect(r.q.pendingVeinTendCount()).toBe(0)
      expect(r.lines()).toEqual(['TEND EXPIRED 12'])
      sessionStorage.removeItem(KEY)
      r = await reload()
      expect(r.q.pendingVeinTendCount()).toBe(0)
      expect(r.lines()).toEqual([])
    })

    it('壊れた値は何も読まず黙って空で始める (投げない)', async () => {
      const job = { employeeId: 'e', match: null, rotate: false, others: [12] }
      const bad = [
        '{',
        '{}',
        '[null]',
        JSON.stringify([{ key: 12, at: 1, job }]),
        JSON.stringify([{ key: '12', at: '1', job }]),
        JSON.stringify([{ key: '12', at: 1 }]),
        JSON.stringify([{ key: '12', at: 1, job: { ...job, employeeId: 1 } }]),
        JSON.stringify([{ key: '12', at: 1, job: { ...job, others: {} } }]),
        // 1 件でも壊れていれば全部読まない
        JSON.stringify([{ key: '12', at: Date.now(), job }, null]),
      ]
      for (const v of bad) {
        sessionStorage.setItem(KEY, v)
        const { q, lines } = await reload()
        expect(q.pendingVeinTendCount(), v).toBe(0)
        expect(lines()).toEqual([])
      }
    })

    it('sessionStorage が無い環境 (SSR 等) でも投げず、空で始まり、積んで回せる', async () => {
      vi.stubGlobal('sessionStorage', undefined)
      try {
        expect(typeof sessionStorage).toBe('undefined')
        const { q } = await reload()
        expect(q.pendingVeinTendCount()).toBe(0)
        q.enqueueVeinTend(hit(12))
        expect(q.pendingVeinTendCount()).toBe(1)
        vi.useFakeTimers()
        const stop = q.startVeinTendRunner(runnerOpts())
        await vi.advanceTimersByTimeAsync(0)
        stop()
        expect(q.pendingVeinTendCount()).toBe(0)
      }
      finally {
        vi.unstubAllGlobals()
      }
    })

    it('resetVeinTendQueue は保存も消す', () => {
      enqueueVeinTend(hit(12))
      resetVeinTendQueue()
      expect(sessionStorage.getItem(KEY)).toBeNull()
    })
  })
})
