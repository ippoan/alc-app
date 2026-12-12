import { beforeEach, describe, expect, it, vi } from 'vitest'

// 指静脈の診断の手順。乗務員・記録はすべて合成値

const posted: unknown[] = []
const detail = vi.fn()
const trailsMock = vi.fn()
const authShotMock = vi.fn()
const sendMock = vi.fn()
const replaceMock = vi.fn()
const prepareMock = vi.fn()
vi.mock('~/utils/api', () => ({
  postVeinShotDetail: (employeeId: unknown, shot: unknown, scope: unknown) => {
    posted.push({ employeeId, shot, scope })
    return detail()
  },
  getVeinEnrollTrails: (...args: unknown[]) => trailsMock(...args),
  // 確かめの撮影は認証ログには送らない: 認証ログの口は呼ばれてはいけない
  postVeinAuthShot: authShotMock,
  postVeinDiagnosisReport: (...args: unknown[]) => sendMock(...args),
  postVeinRecordReplace: (...args: unknown[]) => replaceMock(...args),
  bytesToBase64: (b: Uint8Array) => `b64:${[...b].join(',')}`,
}))
vi.mock('~/utils/vein-module', () => ({
  prepareVeinModuleRecord: (...args: unknown[]) => prepareMock(...args),
}))
vi.mock('~/utils/vein-db', () => ({
  loadVeinModuleEntries: async () => [
    { employeeId: 'emp-a', moduleId: 10, updatedAt: 't', approved: true },
    { employeeId: 'emp-b', moduleId: 11, updatedAt: 't', approved: true },
  ],
}))

const { useVeinDeviceProfile, VEIN_PROFILE_RELEASE_MS, VEIN_PROFILE_NO_APPROVED, VEIN_ENROLL_TRAIL_LIMIT, VEIN_DIAGNOSIS_SHOT_LIMIT, VEIN_DIAGNOSIS_RESULTS_MAX, VEIN_DIAGNOSIS_ERROR_MAX } = await import('~/composables/useVeinDeviceProfile')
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
  sendMock.mockReset().mockResolvedValue({})
  replaceMock.mockReset()
  prepareMock.mockReset().mockResolvedValue(10)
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

describe('useVeinDeviceProfile — 結果を送信 (Refs ippoan/alc-app-s3#390)', () => {
  const RAW_CAP = CAPLOG.slice('VEIN CAPLOG '.length)
  const RAW_MATCH = MATCHLOG.slice('VEIN MATCHLOG '.length)

  it('★ 撮った記録は shots・profile とは別に持ち、押したときだけ run_id・生の行・サーバーの結果と一緒に送る (氏名は入れない)', async () => {
    detail
      .mockResolvedValueOnce({ matched: true, scores: [60, 61, 80], rule: 'A', coarse: 2, entries: [entry(0, 500)], top10: TOP10 })
      .mockResolvedValueOnce({ matched: false, scores: [40, 41, 50], rule: null, coarse: null, entries: [entry(0, null)], top10: null })
    const m = useVeinDeviceProfile({ port: port([{ id: 10, record: RECORD }, { id: 11, record: new Uint8Array([4, 5]) }, { id: 10, record: null }]), scope: 'bp-station', sleep: async () => {}, appVersion: '9.9.9' })

    await m.run('emp-a', 3)

    // 計測だけでは送らない
    expect(sendMock).not.toHaveBeenCalled()
    // 画面に出す値に撮影は漏れない
    expect(JSON.stringify(m.shots.value)).not.toContain('b64:')
    expect(JSON.stringify(m.profile.value)).not.toContain('b64:')

    await m.send()

    expect(sendMock).toHaveBeenCalledTimes(1)
    const [body, scope] = sendMock.mock.calls[0]!
    expect(scope).toBe('bp-station')
    expect(body.run_id).toMatch(/^[0-9a-f-]{36}$/)
    expect(body.employee_id).toBe('emp-a')
    expect(body.shot_images).toEqual([{ n: 1, shot: 'b64:1,2,3' }, { n: 2, shot: 'b64:4,5' }])
    expect(body.results.app_version).toBe('9.9.9')
    expect(body.results.count).toBe(3)
    const [s1, s2, s3] = body.results.shots
    expect(s1).toMatchObject({
      n: 1, caplog_raw: RAW_CAP, matchlog_raw: RAW_MATCH, module: 'self',
      cap: { recordGray: 60, matchGray: 97 }, matchLog: { studyIndex: 3 },
      moduleJudgment: { id: 10, score: 69 }, error: null,
      server: { matched: true, rule: 'A', scores: [60, 61, 80], coarse: 2, top10: TOP10 },
    })
    expect(s1.server.entries).toHaveLength(1)
    expect(typeof s1.at_ms).toBe('number')
    expect(s2).toMatchObject({ n: 2, module: 'other', server: { matched: false, rule: null, top10: null } })
    // 記録が届かなかった回はサーバーの結果なし・理由あり
    expect(s3).toMatchObject({ n: 3, server: null, error: '撮った記録が届きませんでした (古いファーム)', caplog_raw: RAW_CAP })
    expect(JSON.stringify(body)).not.toMatch(/"name"/)
    expect(m.sentAt.value).toEqual(expect.any(Number))
    expect(m.sendError.value).toBeNull()
    expect(m.sending.value).toBe(false)

    // 同じ回の再送はできる (run_id は同じ)
    await m.send()
    expect(sendMock).toHaveBeenCalledTimes(2)
    expect(sendMock.mock.calls[1]![0].run_id).toBe(body.run_id)
  })

  it('★ 計り直すと run_id が変わり、撮影・送信の状態は空に戻る', async () => {
    detail.mockResolvedValue({ matched: true, scores: null, rule: null })
    const m = useVeinDeviceProfile({ port: port([{ id: 10, record: RECORD }, { id: 10, record: new Uint8Array([9]) }]), sleep: async () => {} })
    await m.run('emp-a', 1)
    await m.send()
    const first = sendMock.mock.calls[0]![0]
    expect(m.sentAt.value).not.toBeNull()

    await m.run('emp-b', 1)
    expect(m.sentAt.value).toBeNull()
    await m.send()
    const second = sendMock.mock.calls[1]![0]
    expect(second.run_id).not.toBe(first.run_id)
    expect(second.employee_id).toBe('emp-b')
    expect(second.shot_images).toEqual([{ n: 1, shot: 'b64:9' }])
    // 版を渡さなければ載せない
    expect(second.results.app_version).toBeUndefined()
  })

  it('撮影は 20 枚まで (それより後の回は結果だけ送る)', async () => {
    detail.mockResolvedValue({ matched: true, scores: null, rule: null })
    const many = Array.from({ length: VEIN_DIAGNOSIS_SHOT_LIMIT + 2 }, () => ({ id: 10, record: RECORD }))
    const m = useVeinDeviceProfile({ port: port(many), sleep: async () => {} })
    await m.run('emp-a', many.length)
    await m.send()
    const body = sendMock.mock.calls[0]![0]
    expect(body.shot_images).toHaveLength(VEIN_DIAGNOSIS_SHOT_LIMIT)
    expect(body.shot_images.at(-1).n).toBe(VEIN_DIAGNOSIS_SHOT_LIMIT)
    expect(body.results.shots).toHaveLength(VEIN_DIAGNOSIS_SHOT_LIMIT + 2)
  })

  const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length

  it('★ 日本語で UTF-8 のバイト数だけ上限を超えるときも、cap / matchLog (読んだ値) を落とす。生の行・entries は残す', async () => {
    // まず小さい本文で、cap / matchLog を落とした後の大きさを測る
    const top10 = (error: string) => ({ ...TOP10, error })
    detail.mockResolvedValue({ matched: true, scores: [60, 61, 80], rule: 'A', coarse: 2, entries: [entry(0, 500)], top10: top10('') })
    const probe = useVeinDeviceProfile({ port: port([{ id: 10, record: RECORD }]), sleep: async () => {} })
    await probe.run('emp-a', 1)
    await probe.send()
    const small = sendMock.mock.calls[0]![0].results
    const slimBytes = bytes({ ...small, shots: small.shots.map(({ cap: _c, matchLog: _m, ...rest }: Record<string, unknown>) => rest) })
    // 落とした後はちょうど収まり、落とす前は超える長さの日本語 (1 文字 3 バイト)
    const k = Math.floor((VEIN_DIAGNOSIS_RESULTS_MAX - slimBytes) / 3)
    detail.mockResolvedValue({ matched: true, scores: [60, 61, 80], rule: 'A', coarse: 2, entries: [entry(0, 500)], top10: top10('あ'.repeat(k)) })
    const m = useVeinDeviceProfile({ port: port([{ id: 10, record: RECORD }]), sleep: async () => {} })
    await m.run('emp-a', 1)
    await m.send()
    const results = sendMock.mock.calls[1]![0].results
    const shot = results.shots[0]
    expect(shot).not.toHaveProperty('cap')
    expect(shot).not.toHaveProperty('matchLog')
    expect(shot.caplog_raw).toBe(RAW_CAP)
    expect(shot.matchlog_raw).toBe(RAW_MATCH)
    expect(shot.server.entries).toHaveLength(1)
    // 文字数では上限の内、バイト数で収まっている
    expect(JSON.stringify(results).length).toBeLessThan(VEIN_DIAGNOSIS_RESULTS_MAX)
    expect(bytes(results)).toBeLessThanOrEqual(VEIN_DIAGNOSIS_RESULTS_MAX)
  })

  it('★ cap / matchLog を落としてもまだ超えるときは entries を落とす (top10・点数・生の行は残す)', async () => {
    const big = Array.from({ length: 800 }, (_, i) => entry(i, 500))
    detail.mockResolvedValue({ matched: true, scores: [60, 61, 80], rule: 'A', coarse: 2, entries: big, top10: TOP10 })
    const m = useVeinDeviceProfile({ port: port([{ id: 10, record: RECORD }, { id: 10, record: null }]), sleep: async () => {} })
    await m.run('emp-a', 2)
    await m.send()
    const results = sendMock.mock.calls[0]![0].results
    const [s1, s2] = results.shots
    expect(s1).not.toHaveProperty('cap')
    expect(s1.server).not.toHaveProperty('entries')
    expect(s1.server).toMatchObject({ matched: true, scores: [60, 61, 80], rule: 'A', coarse: 2, top10: TOP10 })
    expect(s1.caplog_raw).toBe(RAW_CAP)
    expect(s1.matchlog_raw).toBe(RAW_MATCH)
    // 記録が届かなかった回はサーバーの結果なしのまま
    expect(s2.server).toBeNull()
    expect(bytes(results)).toBeLessThanOrEqual(VEIN_DIAGNOSIS_RESULTS_MAX)
  })

  it('entries を落としてもまだ超えるときは、そのまま送る (受け側が断れば送信できなかったと出す)', async () => {
    detail.mockResolvedValue({ matched: true, scores: [60, 61, 80], rule: 'A', coarse: 2, entries: [entry(0, 500)], top10: { ...TOP10, error: 'あ'.repeat(30_000) } })
    const m = useVeinDeviceProfile({ port: port([{ id: 10, record: RECORD }]), sleep: async () => {} })
    await m.run('emp-a', 1)
    sendMock.mockRejectedValueOnce(new Error('HTTP 413'))
    await m.send()
    const results = sendMock.mock.calls[0]![0].results
    expect(results.shots[0].server).not.toHaveProperty('entries')
    expect(bytes(results)).toBeGreaterThan(VEIN_DIAGNOSIS_RESULTS_MAX)
    expect(m.sendError.value).toBe('HTTP 413')
  })

  it('★ 各回の error は先頭 200 文字に切り詰めて送る (画面の値はそのまま)', async () => {
    const long = `HTTP 500 ${'x'.repeat(500)}`
    const m = useVeinDeviceProfile({ port: port([new Error(long)]), sleep: async () => {} })
    await m.run('emp-a', 1)
    await m.send()
    const sent = sendMock.mock.calls[0]![0].results.shots[0].error
    expect(sent).toHaveLength(VEIN_DIAGNOSIS_ERROR_MAX)
    expect(sent).toBe(long.slice(0, VEIN_DIAGNOSIS_ERROR_MAX))
    expect(m.shots.value[0]!.error).toBe(long)
  })

  it('★ 送れなければ理由を持ち、送信中は重ねて送らない。1 回も置いていない・計測中は送らない', async () => {
    const m = useVeinDeviceProfile({ port: port([{ id: 10, record: RECORD }]), sleep: async () => {} })
    await m.send()
    expect(sendMock).not.toHaveBeenCalled()

    detail.mockResolvedValue({ matched: true, scores: null, rule: null })
    await m.run('emp-a', 1)
    let reject!: (e: unknown) => void
    sendMock.mockImplementationOnce(() => new Promise((_, j) => { reject = j }))
    const p = m.send()
    expect(m.sending.value).toBe(true)
    await m.send()
    expect(sendMock).toHaveBeenCalledTimes(1)
    reject(new Error('HTTP 502'))
    await p
    expect(m.sending.value).toBe(false)
    expect(m.sendError.value).toBe('HTTP 502')
    expect(m.sentAt.value).toBeNull()

    // 送り直して成功すれば理由は消える
    await m.send()
    expect(m.sendError.value).toBeNull()
    expect(m.sentAt.value).not.toBeNull()

    // 計測中は送らない
    let release!: () => void
    const slow = { identifyKeep: vi.fn(() => new Promise<{ id: null; record: null }>((r) => { release = () => r({ id: null, record: null }) })) }
    const m2 = useVeinDeviceProfile({ port: slow, sleep: async () => {} })
    const running = m2.run('emp-a', 2)
    await Promise.resolve()
    release()
    await vi.waitFor(() => expect(slow.identifyKeep).toHaveBeenCalledTimes(2))
    expect(m2.shots.value).toHaveLength(1)
    expect(m2.busy.value).toBe(true)
    await m2.send()
    expect(sendMock).toHaveBeenCalledTimes(2)
    release()
    await running
  })

  describe('記録の弱い 1 枚の置き換え (Refs ippoan/alc-app-s3#390)', () => {
    const PROPOSAL = {
      weak_index: 4, weak_stats: { passes: 1, coarse_median: 9 }, pick_shot_n: 9, pick_matches: 5, kept_matches_median: 5,
      before: { passes: 3, total: 10 }, after: { passes: 8, total: 10 },
      per_shot: [{ n: 1, before_pass: false, after_pass: true, before_coarse: 9, after_coarse: 2 }],
    }
    const DONE = { generation_state: 'approved', weak_index: 4, pick_shot_n: 9, before: { passes: 3, total: 10 }, after: { passes: 8, total: 10 } }
    const MODULE_PORT = { isConnected: { value: true }, syncWrite: vi.fn(), syncClear: vi.fn() }

    async function sent(withModule = true) {
      detail.mockResolvedValue({ matched: true, scores: [60, 61, 80], rule: 'A' })
      const m = useVeinDeviceProfile({ port: port([{ id: 10, record: RECORD }]), modulePort: withModule ? MODULE_PORT as never : undefined, scope: 'bp-station', sleep: async () => {} })
      await m.run('emp-a', 1)
      return m
    }

    it('★ 送る前は調べられない。送った後は送った回 (run_id) で dry_run の提案を受ける', async () => {
      const m = await sent()
      await m.checkReplace()
      expect(replaceMock).not.toHaveBeenCalled()
      await m.send()
      const runId = sendMock.mock.calls[0]![0].run_id
      let answer!: (v: unknown) => void
      replaceMock.mockImplementationOnce(() => new Promise((r) => { answer = r }))
      const p = m.checkReplace()
      expect(m.replaceChecking.value).toBe(true)
      // 調べている間は重ねて調べない・(提案がまだ無いので) 置き換えない
      await m.checkReplace()
      await m.replace()
      answer({ proposal: PROPOSAL })
      await p
      expect(replaceMock).toHaveBeenCalledTimes(1)
      expect(replaceMock).toHaveBeenCalledWith({ employee_id: 'emp-a', run_id: runId, dry_run: true }, 'bp-station')
      expect(m.replaceChecking.value).toBe(false)
      expect(m.proposal.value).toEqual(PROPOSAL)
      expect(m.replaceReason.value).toBeNull()
    })

    it('★ 弱い枚と枚ごとの合い方を持つ (提案の有無にかかわらず)。欄が欠けた古い応答・置き換えた後・調べ直しは null', async () => {
      const m = await sent()
      await m.send()
      const entries = [{ index: 0, passes: 8, coarse_median: 3 }, { index: 1, passes: 1, coarse_median: null }]
      replaceMock.mockResolvedValueOnce({ proposal: null, reason: 'no_fitting_shot', weak_index: 1, weak_stats: { passes: 1, coarse_median: null }, entries })
      await m.checkReplace()
      expect(m.replaceWeak.value).toEqual({ index: 1, stats: { passes: 1, coarse_median: null }, entries })
      // weak_index だけ・entries だけでは出さない
      replaceMock.mockResolvedValueOnce({ proposal: null, weak_index: 1, weak_stats: { passes: 1, coarse_median: null } })
      await m.checkReplace()
      expect(m.replaceWeak.value).toBeNull()
      replaceMock.mockResolvedValueOnce({ proposal: null, weak_stats: { passes: 1, coarse_median: null }, entries })
      await m.checkReplace()
      expect(m.replaceWeak.value).toBeNull()
      replaceMock.mockResolvedValueOnce({ proposal: null, weak_index: 0, entries })
      await m.checkReplace()
      expect(m.replaceWeak.value).toBeNull()
      // 提案ありでも持つ。置き換えたら消す
      replaceMock.mockResolvedValueOnce({ proposal: PROPOSAL, weak_index: 0, weak_stats: { passes: 8, coarse_median: 3 }, entries })
        .mockResolvedValueOnce({ ...DONE, generation_state: 'pending' })
      await m.checkReplace()
      expect(m.replaceWeak.value?.index).toBe(0)
      await m.replace()
      expect(m.replaceWeak.value).toBeNull()
    })

    it('★ 提案が無ければ理由を持つ (理由が無い応答は「良くならない」)。調べられなければ理由を出す', async () => {
      const m = await sent()
      await m.send()
      replaceMock.mockResolvedValueOnce({ proposal: null, reason: 'no_fitting_shot' })
      await m.checkReplace()
      expect(m.proposal.value).toBeNull()
      expect(m.replaceReason.value).toBe('no_fitting_shot')
      replaceMock.mockResolvedValueOnce({ proposal: null })
      await m.checkReplace()
      expect(m.replaceReason.value).toBe('no_improvement')
      replaceMock.mockRejectedValueOnce(new Error('HTTP 404'))
      await m.checkReplace()
      expect(m.replaceError.value).toBe('HTTP 404')
      expect(m.replaceReason.value).toBeNull()
      // 提案が無いときは置き換えない
      await m.replace()
      expect(replaceMock).toHaveBeenCalledTimes(3)
    })

    it('★ 置き換え: 承認済みの世代ならこの端末のモジュールに書く', async () => {
      const m = await sent()
      await m.send()
      replaceMock.mockResolvedValueOnce({ proposal: PROPOSAL })
      await m.checkReplace()
      let answer!: (v: unknown) => void
      replaceMock.mockImplementationOnce(() => new Promise((r) => { answer = r }))
      const p = m.replace()
      expect(m.replacing.value).toBe(true)
      // 置き換えている間は重ねて置き換えない・調べない
      await m.replace()
      await m.checkReplace()
      answer(DONE)
      await p
      expect(replaceMock).toHaveBeenCalledTimes(2)
      expect(replaceMock.mock.calls[1]).toEqual([{ employee_id: 'emp-a', run_id: sendMock.mock.calls[0]![0].run_id, dry_run: false }, 'bp-station'])
      expect(prepareMock).toHaveBeenCalledWith(MODULE_PORT, 'emp-a', 'bp-station')
      expect(m.replacing.value).toBe(false)
      expect(m.replaceResult.value).toEqual(DONE)
      expect(m.replaceWritten.value).toBe(true)
      expect(m.replaceWriteError.value).toBeNull()
      expect(m.proposal.value).toBeNull()
    })

    it('★ 置き換え: 承認待ちの世代は書かない。モジュールの口が無い画面も書かない', async () => {
      const m = await sent()
      await m.send()
      replaceMock.mockResolvedValueOnce({ proposal: PROPOSAL }).mockResolvedValueOnce({ ...DONE, generation_state: 'pending' })
      await m.checkReplace()
      await m.replace()
      expect(prepareMock).not.toHaveBeenCalled()
      expect(m.replaceResult.value?.generation_state).toBe('pending')
      expect(m.replaceWritten.value).toBe(false)

      const m2 = await sent(false)
      await m2.send()
      replaceMock.mockResolvedValueOnce({ proposal: PROPOSAL }).mockResolvedValueOnce(DONE)
      await m2.checkReplace()
      await m2.replace()
      expect(prepareMock).not.toHaveBeenCalled()
      expect(m2.replaceWritten.value).toBe(false)
    })

    it('★ 置き換えは済んだがモジュールに書けなかったら、書けなかった理由を別に持つ。置き換えの失敗は replaceError', async () => {
      const m = await sent()
      await m.send()
      replaceMock.mockResolvedValueOnce({ proposal: PROPOSAL }).mockResolvedValueOnce(DONE)
      prepareMock.mockRejectedValueOnce(new Error('書き込みに失敗'))
      await m.checkReplace()
      await m.replace()
      expect(m.replaceResult.value).toEqual(DONE)
      expect(m.replaceError.value).toBeNull()
      expect(m.replaceWriteError.value).toBe('書き込みに失敗')
      expect(m.replaceWritten.value).toBe(false)

      replaceMock.mockResolvedValueOnce({ proposal: PROPOSAL }).mockResolvedValueOnce(DONE)
      prepareMock.mockResolvedValueOnce(null)
      await m.checkReplace()
      await m.replace()
      expect(m.replaceWriteError.value).toBe('サーバーから新しい記録を取れませんでした')

      replaceMock.mockResolvedValueOnce({ proposal: PROPOSAL }).mockRejectedValueOnce(new Error('HTTP 409'))
      await m.checkReplace()
      await m.replace()
      expect(m.replaceError.value).toBe('HTTP 409')
      // 失敗したら提案は残る (押し直せる)
      expect(m.proposal.value).toEqual(PROPOSAL)
    })

    it('★ 計測をやり直すと置き換えの状態は全部空になり、送るまで調べられない', async () => {
      const m = await sent()
      await m.send()
      replaceMock.mockResolvedValueOnce({ proposal: PROPOSAL }).mockResolvedValueOnce(DONE)
      prepareMock.mockRejectedValueOnce(new Error('x'))
      await m.checkReplace()
      await m.replace()
      replaceMock.mockRejectedValueOnce(new Error('HTTP 500'))
      await m.checkReplace()
      expect(m.replaceError.value).toBe('HTTP 500')
      await m.run('emp-a', 1)
      expect(m.proposal.value).toBeNull()
      expect(m.replaceReason.value).toBeNull()
      expect(m.replaceResult.value).toBeNull()
      expect(m.replaceError.value).toBeNull()
      expect(m.replaceWritten.value).toBe(false)
      expect(m.replaceWriteError.value).toBeNull()
      await m.checkReplace()
      expect(replaceMock).toHaveBeenCalledTimes(3)
    })

    it('計測中は (送った回を忘れているので) 調べない・置き換えない', async () => {
      const m = await sent()
      await m.send()
      replaceMock.mockResolvedValueOnce({ proposal: PROPOSAL })
      await m.checkReplace()
      replaceMock.mockClear()
      detail.mockReturnValue(new Promise(() => {}))
      void m.run('emp-a', 1)
      expect(m.busy.value).toBe(true)
      await m.checkReplace()
      await m.replace()
      expect(replaceMock).not.toHaveBeenCalled()
      m.stop()
    })
  })
})
