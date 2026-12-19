// 旧アルコール検知機の記録を読んで送る側 (Refs ippoan/alc-app#1114)
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'

const { getManagerJwt, failure, requestExtension, postLegacyAlcFile } = vi.hoisted(() => ({
  getManagerJwt: vi.fn(),
  failure: { value: null as number | null },
  requestExtension: vi.fn(),
  postLegacyAlcFile: vi.fn(),
}))
mockNuxtImport('useManagerDeviceToken', () => () => ({ getManagerJwt, lastFailureStatus: failure }))
vi.mock('~/utils/alc-cam-extension', () => ({ requestExtension }))
vi.mock('~/utils/api', () => ({ postLegacyAlcFile }))

const DIR = 'X:\\sample'
const file = (date: string, data = 'AA==', folder = 'tdata') => ({ folder, date, data })
const ok = (...files: unknown[]) => ({ ok: true, files, skipped: [] })
const httpError = (status: number) => Object.assign(new Error('x'), { status })

/** module の状態ごと新しくする */
async function load() {
  vi.resetModules()
  return import('~/composables/useLegacyAlcSync')
}
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-19T00:00:00Z'))
  localStorage.clear()
  failure.value = null
  getManagerJwt.mockReset().mockResolvedValue('jwt')
  requestExtension.mockReset().mockResolvedValue(ok(file('20261218')))
  postLegacyAlcFile.mockReset().mockResolvedValue(undefined)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('読んで送る', () => {
  it('★ フォルダが未設定の PC では何もしない (鍵も取りに行かない)', async () => {
    const { useLegacyAlcSync, SYNC_INTERVAL_MS } = await load()
    useLegacyAlcSync().start()
    await tick(SYNC_INTERVAL_MS * 3)
    expect(getManagerJwt).not.toHaveBeenCalled()
    expect(requestExtension).not.toHaveBeenCalled()
  })

  it('★ 席の鍵が取れない PC では読まない', async () => {
    const { useLegacyAlcSync, LEGACY_ALC_DIR_KEY } = await load()
    localStorage.setItem(LEGACY_ALC_DIR_KEY, DIR)
    getManagerJwt.mockResolvedValue(null)
    await useLegacyAlcSync().sync()
    expect(requestExtension).not.toHaveBeenCalled()
    expect(postLegacyAlcFile).not.toHaveBeenCalled()
  })

  it('★ 起動時と 60 秒ごとに読み、変わったファイルだけ送る。start は 2 度呼んでも 1 本', async () => {
    const { useLegacyAlcSync, LEGACY_ALC_DIR_KEY, SYNC_INTERVAL_MS, LEGACY_ALC_READ_TIMEOUT_MS } = await load()
    localStorage.setItem(LEGACY_ALC_DIR_KEY, DIR)
    requestExtension.mockResolvedValue(ok(file('20261218'), file('20261218', 'BB==', 'tdata_old')))
    useLegacyAlcSync().start()
    useLegacyAlcSync().start()
    await tick()
    expect(requestExtension).toHaveBeenCalledTimes(1)
    expect(requestExtension).toHaveBeenCalledWith({ type: 'legacy_alc_read', dir: DIR }, LEGACY_ALC_READ_TIMEOUT_MS)
    expect(postLegacyAlcFile.mock.calls.map(c => c[0])).toEqual([file('20261218'), file('20261218', 'BB==', 'tdata_old')])

    await tick(SYNC_INTERVAL_MS)
    expect(requestExtension).toHaveBeenCalledTimes(2)
    expect(postLegacyAlcFile).toHaveBeenCalledTimes(2)

    requestExtension.mockResolvedValue(ok(file('20261218', 'CC=='), file('20261218', 'BB==', 'tdata_old')))
    await tick(SYNC_INTERVAL_MS)
    expect(postLegacyAlcFile).toHaveBeenCalledTimes(3)
    expect(postLegacyAlcFile).toHaveBeenLastCalledWith(file('20261218', 'CC=='))
  })

  it('前の回が終わっていなければ重ねない', async () => {
    const { useLegacyAlcSync, LEGACY_ALC_DIR_KEY } = await load()
    localStorage.setItem(LEGACY_ALC_DIR_KEY, DIR)
    let reply!: (v: unknown) => void
    requestExtension.mockReturnValue(new Promise((r) => { reply = r }))
    const { sync } = useLegacyAlcSync()
    const first = sync()
    await sync()
    expect(requestExtension).toHaveBeenCalledTimes(1)
    reply(ok())
    await first
    await sync()
    expect(requestExtension).toHaveBeenCalledTimes(2)
  })

  it('★ 送れなかったファイルは次の回に送り直す。1 本だけ断られたら次へ進み、通信の失敗ならその回はやめる', async () => {
    const { useLegacyAlcSync, LEGACY_ALC_DIR_KEY } = await load()
    localStorage.setItem(LEGACY_ALC_DIR_KEY, DIR)
    requestExtension.mockResolvedValue(ok(file('20261217'), file('20261218')))
    const { sync } = useLegacyAlcSync()
    postLegacyAlcFile.mockRejectedValueOnce(httpError(400))
    await sync()
    expect(postLegacyAlcFile.mock.calls.map(c => c[0].date)).toEqual(['20261217', '20261218'])

    postLegacyAlcFile.mockClear().mockRejectedValueOnce(new Error('Failed to fetch'))
    await sync()
    await sync()
    await sync()
    expect(postLegacyAlcFile.mock.calls.map(c => c[0].date)).toEqual(['20261217', '20261217'])
  })

  it('読めなかった回は何も送らない', async () => {
    const { useLegacyAlcSync, LEGACY_ALC_DIR_KEY } = await load()
    localStorage.setItem(LEGACY_ALC_DIR_KEY, DIR)
    requestExtension.mockResolvedValue(null)
    await useLegacyAlcSync().sync()
    expect(postLegacyAlcFile).not.toHaveBeenCalled()
  })

  it.each([
    ['送信が 403', () => postLegacyAlcFile.mockRejectedValue(httpError(403)), () => postLegacyAlcFile.mockResolvedValue(undefined)],
    ['鍵の取得が 401', () => { getManagerJwt.mockResolvedValue(null); failure.value = 401 }, () => { getManagerJwt.mockResolvedValue('jwt'); failure.value = null }],
  ])('★ %s が続いたら 10 分おきに落とし、通れば 60 秒ごとに戻る', async (_name, fail, recover) => {
    const { useLegacyAlcSync, LEGACY_ALC_DIR_KEY, SYNC_INTERVAL_MS, AUTH_RETRY_MS } = await load()
    localStorage.setItem(LEGACY_ALC_DIR_KEY, DIR)
    fail()
    useLegacyAlcSync().start()
    await tick(SYNC_INTERVAL_MS)
    expect(getManagerJwt).toHaveBeenCalledTimes(2)
    await tick(AUTH_RETRY_MS - SYNC_INTERVAL_MS)
    expect(getManagerJwt).toHaveBeenCalledTimes(2)
    await tick(SYNC_INTERVAL_MS)
    expect(getManagerJwt).toHaveBeenCalledTimes(3)
    recover()
    await tick(AUTH_RETRY_MS)
    expect(getManagerJwt).toHaveBeenCalledTimes(4)
    await tick(SYNC_INTERVAL_MS)
    expect(getManagerJwt).toHaveBeenCalledTimes(5)
  })
})

describe('フォルダの設定', () => {
  it('★ 保存すると 1 回読んで本数を返し、すぐ送る。前に送った覚えは捨てる', async () => {
    const { useLegacyAlcSync, loadLegacyAlcDir } = await load()
    const { saveDir } = useLegacyAlcSync()
    expect(loadLegacyAlcDir()).toBe('')
    expect(await saveDir(`  ${DIR} `)).toEqual({ ok: true, message: '保存しました。1 本読めました' })
    expect(loadLegacyAlcDir()).toBe(DIR)
    await tick()
    expect(postLegacyAlcFile).toHaveBeenCalledTimes(1)
    await saveDir(DIR)
    await tick()
    expect(postLegacyAlcFile).toHaveBeenCalledTimes(2)
  })

  it('★ 空で保存すると設定を消し、送信を止める', async () => {
    const { useLegacyAlcSync, LEGACY_ALC_DIR_KEY, SYNC_INTERVAL_MS } = await load()
    localStorage.setItem(LEGACY_ALC_DIR_KEY, DIR)
    const { start, saveDir } = useLegacyAlcSync()
    start()
    await tick()
    requestExtension.mockClear()
    expect(await saveDir(' ')).toEqual({ ok: true, message: '保存しました。この PC からの送信を止めました' })
    await tick(SYNC_INTERVAL_MS * 2)
    expect(localStorage.getItem(LEGACY_ALC_DIR_KEY)).toBeNull()
    expect(requestExtension).not.toHaveBeenCalled()
  })

  it('★ 送っている途中でフォルダを変えたら、前のフォルダの残りは送らない', async () => {
    const { useLegacyAlcSync, LEGACY_ALC_DIR_KEY } = await load()
    localStorage.setItem(LEGACY_ALC_DIR_KEY, DIR)
    requestExtension.mockResolvedValue(ok(file('20261217'), file('20261218')))
    let posted!: () => void
    postLegacyAlcFile.mockReturnValueOnce(new Promise<void>((r) => { posted = r }))
    const { sync, saveDir } = useLegacyAlcSync()
    const first = sync()
    await tick()
    await saveDir('')
    posted()
    await first
    expect(postLegacyAlcFile).toHaveBeenCalledTimes(1)
    // 前の世代で送れた分は「送信済み」にしない
    await saveDir(DIR)
    await tick()
    expect(postLegacyAlcFile.mock.calls.map(c => c[0].date)).toEqual(['20261217', '20261217', '20261218'])
  })

  it.each([
    ['拡張が無い・応答しない', null, false, 'この PC の拡張から応答がありません。少し待ってからもう一度保存してください'],
    ['拡張が古い', { ok: false, error: 'unknown' }, false, '拡張の更新を待ってください'],
    ['読めない理由', { ok: false, error: 'フォルダがありません' }, false, 'フォルダがありません'],
    ['理由が無い', { ok: false }, false, 'フォルダを読めませんでした'],
    ['ファイルが無い', { ok: true }, false, '直近 7 日の記録のファイルが見つかりませんでした。フォルダを確かめてください'],
    ['一部だけ読めた', { ok: true, files: [file('20261218')], skipped: [{ reason: '大きすぎます' }, { reason: '大きすぎます' }] }, false, '1 本読めました。読めなかったファイルが 2 本あります (大きすぎます)'],
    ['全部読めない', { ok: true, files: [], skipped: [{ reason: '大きすぎます' }] }, false, '読めなかったファイルが 1 本あります (大きすぎます)'],
  ])('★ %s → 理由を返す', async (_name, reply, isOk, message) => {
    const { useLegacyAlcSync } = await load()
    requestExtension.mockResolvedValue(reply)
    expect(await useLegacyAlcSync().saveDir(DIR)).toEqual({ ok: isOk, message: `保存しました。${message}` })
  })
})
