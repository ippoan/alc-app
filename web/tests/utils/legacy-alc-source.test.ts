// 旧アルコール検知機の PC の側: フォルダの設定と、頼まれたときに返す中身 (Refs ippoan/alc-app#1114)
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { datFile, datLine } from '../helpers/legacy-alc'

const requestExtension = vi.hoisted(() => vi.fn())
vi.mock('~/utils/alc-cam-extension', () => ({ requestExtension }))

const DIR = 'X:\\sample'
const file = (...lines: string[]) => ({ folder: 'tdata', date: '20261218', data: lines.length ? datFile(...lines) : '' })

/** module の状態ごと新しくする */
async function load() {
  vi.resetModules()
  return import('~/utils/legacy-alc-source')
}

beforeEach(() => {
  localStorage.clear()
  requestExtension.mockReset().mockResolvedValue({ ok: true, files: [file(datLine())], skipped: [] })
})

describe('answerLegacyAlcRead', () => {
  it('★ 表の行だけを返す (生データ・フォルダの場所は入れない)。空のファイルは 0 行で、読めない行に数えない', async () => {
    const { answerLegacyAlcRead, LEGACY_ALC_READ_TIMEOUT_MS } = await load()
    requestExtension.mockResolvedValue({ ok: true, files: [file(datLine()), file()], skipped: [{ folder: 'tdata', date: '20261217', reason: '大きすぎます' }] })
    const reply = await answerLegacyAlcRead(DIR)
    expect(requestExtension).toHaveBeenCalledWith({ type: 'legacy_alc_read', dir: DIR }, LEGACY_ALC_READ_TIMEOUT_MS)
    expect(reply).toEqual({ done: true, ok: true, result: {
      rows: [['2026/12/18 08:05', '1001', '見本太郎', '見本営業所', '業務前', '0.000', 'OK', '08:10', '点呼花子', '安全運転']],
      unreadable: 0, skipped: ['大きすぎます'], dropped: 0, read_at: expect.stringMatching(/^\d{4}-.*Z$/),
    } })
    expect(JSON.stringify(reply)).not.toContain('sample')
  })

  it('★ 多すぎるときは古い行から落とし、返事全体が recorder の上限 (64KB) に収まる', async () => {
    const { answerLegacyAlcRead } = await load()
    const lines = Array.from({ length: 1500 }, (_, i) => datLine({ 1: String(i), 6: `${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}` }))
    requestExtension.mockResolvedValue({ ok: true, files: [file(...lines)], skipped: Array.from({ length: 14 }, () => ({ reason: '32KB を超えています' })) })
    const reply = await answerLegacyAlcRead(DIR)
    if (!reply.done || !reply.ok) throw new Error('読めるはず')
    expect(reply.result.dropped).toBeGreaterThan(0)
    expect(reply.result.rows.length + reply.result.dropped).toBe(1500)
    expect(reply.result.rows[0]![1]).toBe('1499')
    expect(JSON.stringify({ id: 'x'.repeat(36), payload: reply }).length).toBeLessThan(64 * 1024)
  })

  it.each([
    ['拡張が無い・応答しない', null, '拡張から応答がありません。少し待ってからやり直してください'],
    ['拡張が古い', { ok: false, error: 'unknown' }, '拡張の更新を待ってください'],
    ['読めない理由', { ok: false, error: 'フォルダがありません' }, 'フォルダがありません'],
    ['理由が無い', { ok: false }, 'フォルダを読めませんでした'],
  ])('%s → 理由', async (_name, reply, reason) => {
    const { answerLegacyAlcRead } = await load()
    requestExtension.mockResolvedValue(reply)
    expect(await answerLegacyAlcRead(DIR)).toEqual({ done: true, ok: false, reason })
  })
})

describe('フォルダの設定', () => {
  it('保存済みのフォルダを読む。未設定は空', async () => {
    expect((await load()).useLegacyAlcDir().value).toBe('')
    const { useLegacyAlcDir, LEGACY_ALC_DIR_KEY } = await load()
    localStorage.setItem(LEGACY_ALC_DIR_KEY, DIR)
    expect(useLegacyAlcDir().value).toBe(DIR)
  })

  it('★ 保存するとすぐ変わり、1 回読んで本数を返す。空で保存すると消え、読みもしない', async () => {
    const { useLegacyAlcDir, saveLegacyAlcDir, LEGACY_ALC_DIR_KEY } = await load()
    const dir = useLegacyAlcDir()
    const saving = saveLegacyAlcDir(`  ${DIR} `)
    expect(dir.value).toBe(DIR)
    expect(await saving).toEqual({ ok: true, message: '保存しました。1 本読めました' })
    expect(localStorage.getItem(LEGACY_ALC_DIR_KEY)).toBe(DIR)

    requestExtension.mockClear()
    expect(await saveLegacyAlcDir(' ')).toEqual({ ok: true, message: '保存しました。ほかの PC からは見られなくなりました' })
    expect(dir.value).toBe('')
    expect(localStorage.getItem(LEGACY_ALC_DIR_KEY)).toBeNull()
    expect(requestExtension).not.toHaveBeenCalled()
  })

  it.each([
    ['拡張が古い', { ok: false, error: 'unknown' }, '拡張の更新を待ってください'],
    ['ファイルが無い', { ok: true }, '直近 7 日の記録のファイルが見つかりませんでした。フォルダを確かめてください'],
    ['一部だけ読めた', { ok: true, files: [file()], skipped: [{ reason: '大きすぎます' }] }, '1 本読めました。読めなかったファイルが 1 本あります (大きすぎます)'],
    ['全部読めない', { ok: true, files: [], skipped: [{ reason: '大きすぎます' }] }, '読めなかったファイルが 1 本あります (大きすぎます)'],
  ])('★ %s → 保存はして理由を返す', async (_name, reply, message) => {
    const { saveLegacyAlcDir, useLegacyAlcDir } = await load()
    requestExtension.mockResolvedValue(reply)
    expect(await saveLegacyAlcDir(DIR)).toEqual({ ok: false, message: `保存しました。${message}` })
    expect(useLegacyAlcDir().value).toBe(DIR)
  })
})
