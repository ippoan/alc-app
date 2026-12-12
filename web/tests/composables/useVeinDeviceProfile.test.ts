import { beforeEach, describe, expect, it, vi } from 'vitest'

// 指静脈の診断の手順。乗務員・記録はすべて合成値

const posted: unknown[] = []
const detail = vi.fn()
const trailsMock = vi.fn()
const authShotMock = vi.fn()
vi.mock('~/utils/api', () => ({
  postVeinShotDetail: (employeeId: unknown, shot: unknown, scope: unknown) => {
    posted.push({ employeeId, shot, scope })
    return detail()
  },
  getVeinEnrollTrails: (...args: unknown[]) => trailsMock(...args),
  // 確かめの撮影は保存しない: 認証ログの口は呼ばれてはいけない
  postVeinAuthShot: authShotMock,
}))
vi.mock('~/utils/vein-db', () => ({
  loadVeinModuleEntries: async () => [
    { employeeId: 'emp-a', moduleId: 10, updatedAt: 't', approved: true },
    { employeeId: 'emp-b', moduleId: 11, updatedAt: 't', approved: true },
  ],
}))

const { useVeinDeviceProfile, VEIN_PROFILE_RELEASE_MS, VEIN_PROFILE_NO_APPROVED, VEIN_ENROLL_TRAIL_LIMIT } = await import('~/composables/useVeinDeviceProfile')
const { recordVeinLine } = await import('~/utils/vein-line-log')

const CAPLOG = 'VEIN CAPLOG 0-Gray:155 | [0]-Ir:23,40 Gray:60 | XG_Create:0,973 | 0-Gray:67 | [0]-Ir:60,40 Gray:97 | XG_Create:0,733,126'
const MATCHLOG = 'VEIN MATCHLOG posEnd:9 | 1:N->C:10, 1,70,57,78, 69 | Ident3:219 | 1-NO:3 | PS_Search OK:FV=10(10),FP=10 | USER:10, 1,70,57,78'
const RECORD = new Uint8Array([1, 2, 3])

function entry(index: number, overlap: number | null, pass = false) {
  return { index, scores: [60, 61, 80], coarse: 2, rule: pass ? 'A' : null, verified: pass, pass, shift: overlap === null ? null : { dx: index, dy: -index, overlap, overlap0: 500 } }
}
const TOP10 = { result: 'match', error: null, logic_version: 'v', candidates: [{ rank: 1, employee_id: 'emp-a', is_self: true, scores: [60, 61, 80], coarse: 2, rule: 'A', matched: true }] }

function port(results: Array<{ id: number | null; record: Uint8Array | null } | Error>) {
  const queue = [...results]
  return {
    identifyKeep: vi.fn(async (onAgain?: () => void) => {
      onAgain?.()
      recordVeinLine(CAPLOG)
      recordVeinLine(MATCHLOG)
      const next = queue.shift()!
      if (next instanceof Error) throw next
      return { ...next, score: 69, thresholds: [70, 57, 78], via: 'FV' as const, fvSlot: 10, fpSlot: 10, firmware: '0.1.8+abc' }
    }),
  }
}

beforeEach(() => {
  posted.length = 0
  detail.mockReset()
  authShotMock.mockReset()
  trailsMock.mockReset().mockResolvedValue([])
})

describe('useVeinDeviceProfile', () => {
  it('★ 回数分だけ撮って verify-shot の詳細を受け、1 回ずつ並べる (認証ログには送らない)', async () => {
    detail
      .mockResolvedValueOnce({ matched: true, scores: [60, 61, 80], rule: 'A', coarse: 2, entries: [entry(0, 500), entry(1, 700, true), entry(2, null)], top10: TOP10, logic_version: 'v' })
      .mockResolvedValueOnce({ matched: false, scores: [40, 41, 50], rule: null, coarse: null, entries: [entry(0, null)], top10: null })
      .mockResolvedValueOnce({ matched: true, scores: [58, 59, 76], rule: 'C' })
    const p = port([{ id: 10, record: RECORD }, { id: null, record: RECORD }, { id: 11, record: RECORD }])
    const sleeps: number[] = []
    const m = useVeinDeviceProfile({ port: p, scope: 'bp-station', sleep: async (ms) => { sleeps.push(ms) } })

    await m.run('emp-a', 3)

    expect(p.identifyKeep).toHaveBeenCalledTimes(3)
    expect(authShotMock).not.toHaveBeenCalled()
    // 1 回ごとに間を置く (最後の回の後は置かない)
    expect(sleeps).toEqual([VEIN_PROFILE_RELEASE_MS, VEIN_PROFILE_RELEASE_MS])
    expect(posted[0]).toEqual({ employeeId: 'emp-a', shot: RECORD, scope: 'bp-station' })
    expect(m.shots.value.map(s => s.module)).toEqual(['self', 'none', 'other'])
    expect(m.shots.value.map(s => s.server)).toEqual(['match', 'nomatch', 'match'])
    // 位置のずれは本人の記録のうちいちばん重なった枚
    expect(m.shots.value[0]).toMatchObject({ n: 1, scores: [60, 61, 80], rule: 'A', coarse: 2, dx: 1, dy: -1, overlap: 700, cap: { recordGray: 60, matchGray: 97 }, error: null, top10: TOP10 })
    expect(m.shots.value[0]!.entries).toHaveLength(3)
    expect(m.shots.value[0]!.moduleJudgment).toEqual({ id: 10, score: 69, thresholds: [70, 57, 78], via: 'FV', fvSlot: 10, fpSlot: 10 })
    expect(m.shots.value[0]!.matchLog).toMatchObject({ rows: [{ mode: '1:N', rule: 'C', id: 10, score: 69 }], studyIndex: 3 })
    expect(m.shots.value[1]).toMatchObject({ dx: null, coarse: null, top10: null, error: null })
    // 古いサーバー (詳細が無い) は空のまま・承認待ちとは言わない
    expect(m.shots.value[2]).toMatchObject({ entries: [], top10: null, coarse: null, error: null })
    expect(m.profile.value).toMatchObject({ shots: 3, moduleSelf: 1, serverMatch: 2, dx: { n: 1, mean: 1 } })
    expect(m.busy.value).toBe(false)
    expect(m.guide.value).toBeNull()
    // 計り終えたら登録の失敗を読み直す
    expect(trailsMock).toHaveBeenCalledWith('emp-a', VEIN_ENROLL_TRAIL_LIMIT, 'bp-station')
  })

  it('記録が届かない・サーバーの失敗・読み取りの失敗は、その回のメモにして続ける', async () => {
    detail.mockRejectedValueOnce(new Error('HTTP 500'))
    const p = port([{ id: 10, record: null }, { id: 10, record: RECORD }, new Error('TIMEOUT')])
    const m = useVeinDeviceProfile({ port: p, sleep: async () => {} })

    await m.run('emp-a', 3)

    expect(m.shots.value.map(s => s.error)).toEqual(['撮った記録が届きませんでした (古いファーム)', 'HTTP 500', 'TIMEOUT'])
    // 記録が無い回は送らない
    expect(posted).toHaveLength(1)
    expect(m.shots.value[0]!.module).toBe('self')
    expect(m.shots.value[0]!.cap?.matchGray).toBe(97)
    expect(m.shots.value[2]!.moduleJudgment).toBeUndefined()
  })

  it('本人の記録の枚が 1 つも無い回は、承認済みの記録が無いと出す', async () => {
    detail.mockResolvedValueOnce({ matched: false, scores: null, rule: null, coarse: null, entries: [], top10: TOP10 })
    const m = useVeinDeviceProfile({ port: port([{ id: 10, record: RECORD }]), sleep: async () => {} })
    await m.run('emp-a', 1)
    expect(m.shots.value[0]!.error).toBe(VEIN_PROFILE_NO_APPROVED)
    expect(m.shots.value[0]!.server).toBe('nomatch')
  })

  it('モジュールの応答に点数が無い古いファームでも、無い項目は null で並べる', async () => {
    detail.mockResolvedValueOnce({ matched: true, scores: null, rule: null })
    const p = { identifyKeep: vi.fn(async () => ({ id: 10, record: RECORD })) }
    const m = useVeinDeviceProfile({ port: p, sleep: async () => {} })
    await m.run('emp-a', 1)
    expect(m.shots.value[0]!.moduleJudgment).toEqual({ id: 10, score: null, thresholds: null, via: null, fvSlot: null, fpSlot: null })
  })

  it('止めると、今の回が終わったところで終わる', async () => {
    detail.mockResolvedValue({ matched: true, scores: [60, 60, 80], rule: 'A' })
    const p = port([{ id: 10, record: RECORD }, { id: 10, record: RECORD }, { id: 10, record: RECORD }])
    const m = useVeinDeviceProfile({ port: p, sleep: async () => { m.stop() } })

    await m.run('emp-a', 3)

    expect(m.shots.value).toHaveLength(1)
    expect(p.identifyKeep).toHaveBeenCalledTimes(1)
  })

  it('実行中にもう一度呼んでも重ねて走らない', async () => {
    let release!: () => void
    const p = { identifyKeep: vi.fn(() => new Promise<{ id: null; record: null }>((r) => { release = () => r({ id: null, record: null }) })) }
    const m = useVeinDeviceProfile({ port: p, sleep: async () => {} })
    const first = m.run('emp-a', 1)
    await Promise.resolve()
    expect(m.busy.value).toBe(true)
    expect(m.guide.value).toBe('place')
    await m.run('emp-a', 1)
    expect(p.identifyKeep).toHaveBeenCalledTimes(1)
    release()
    await first
    expect(m.busy.value).toBe(false)
  })
})

describe('useVeinDeviceProfile — 手順の外の失敗と既定の間', () => {
  it('間を置く途中で投げられた失敗は error に出す (Error でないものも文字にする)', async () => {
    detail.mockResolvedValue({ matched: true, scores: null, rule: null })
    const m = useVeinDeviceProfile({ port: port([{ id: 10, record: RECORD }]), sleep: async () => { throw new Error('sleep') } })
    await m.run('emp-a', 2)
    expect(m.error.value).toBe('sleep')
    const m2 = useVeinDeviceProfile({ port: port([{ id: 10, record: RECORD }]), sleep: async () => { throw 'boom' } })
    await m2.run('emp-a', 2)
    expect(m2.error.value).toBe('boom')
    expect(m2.busy.value).toBe(false)
  })

  it('sleep を渡さなければ実時間で VEIN_PROFILE_RELEASE_MS 待つ', async () => {
    vi.useFakeTimers()
    try {
      detail.mockResolvedValue({ matched: true, scores: null, rule: null })
      const m = useVeinDeviceProfile({ port: port([{ id: 10, record: RECORD }, { id: 10, record: RECORD }]) })
      const done = m.run('emp-a', 2)
      await vi.advanceTimersByTimeAsync(VEIN_PROFILE_RELEASE_MS)
      await done
      expect(m.shots.value).toHaveLength(2)
    }
    finally {
      vi.useRealTimers()
    }
  })
})

describe('useVeinDeviceProfile — 登録の失敗の履歴', () => {
  const report = { run_id: 'r1', created_at_ms: 1, device_id: null, reason: 'not_enough', shots: 5, kept: 2, line: null, outcome: null, shot_results: [], near: [], has_shot_images: true }

  it('★ 選んだ人の失敗を読み、読めなければ理由を持つ (画面は止めない)', async () => {
    const m = useVeinDeviceProfile({ port: port([]), scope: 'manager-device' })
    trailsMock.mockResolvedValueOnce([report])
    await m.loadTrails('emp-a')
    expect(trailsMock).toHaveBeenCalledWith('emp-a', VEIN_ENROLL_TRAIL_LIMIT, 'manager-device')
    expect(m.trails.value).toEqual([report])
    expect(m.trailsError.value).toBeNull()
    expect(m.trailsLoading.value).toBe(false)

    trailsMock.mockRejectedValueOnce(new Error('HTTP 404'))
    await m.loadTrails('emp-a')
    expect(m.trails.value).toEqual([])
    expect(m.trailsError.value).toBe('HTTP 404')
  })

  it('選んでいなければ読まない。読んでいる間に選び直したら古い方の結果は捨てる', async () => {
    const m = useVeinDeviceProfile({ port: port([]) })
    await m.loadTrails('')
    expect(trailsMock).not.toHaveBeenCalled()

    let resolveOld!: (v: unknown) => void
    trailsMock.mockImplementationOnce(() => new Promise((r) => { resolveOld = r }))
    const old = m.loadTrails('emp-a')
    trailsMock.mockResolvedValueOnce([])
    await m.loadTrails('emp-b')
    resolveOld([report])
    await old
    expect(m.trails.value).toEqual([])
    expect(m.trailsLoading.value).toBe(false)

    let rejectOld!: (e: unknown) => void
    trailsMock.mockImplementationOnce(() => new Promise((_, j) => { rejectOld = j }))
    const old2 = m.loadTrails('emp-a')
    trailsMock.mockResolvedValueOnce([])
    await m.loadTrails('emp-b')
    rejectOld(new Error('late'))
    await old2
    expect(m.trailsError.value).toBeNull()
  })
})
