// 旧アルコール検知機の PC の側: 2 つのフォルダの設定と、頼まれたときに返す中身 (Refs ippoan/alc-app#1114)
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { LEGACY_ALC_WAIT_MS } from '~/utils/legacy-alc-request'
import { datFile, datLine, measureLine } from '../helpers/legacy-alc'

const requestExtension = vi.hoisted(() => vi.fn())
vi.mock('~/utils/alc-cam-extension', () => ({ requestExtension }))

const A = 'X:\\sample'
const B = 'Y:\\other'
const file = (...lines: string[]) => ({ folder: 'tdata', date: '20261218', data: lines.length ? datFile(...lines) : '' })
const read = (files: unknown[], skipped: { reason: string }[] = []) => ({ ok: true, files, skipped })
const failed = { ok: false, error: '指定のフォルダにありません' }
/** フォルダごとの拡張の返事 */
function answer(byDir: Record<string, unknown>) {
  requestExtension.mockImplementation(async (m: { dir: string }) => byDir[m.dir])
}
const askedDirs = () => requestExtension.mock.calls.map(c => (c[0] as { dir: string }).dir)

/** module の状態ごと新しくする */
async function load() {
  vi.resetModules()
  return import('~/utils/legacy-alc-source')
}

beforeEach(() => {
  localStorage.clear()
  requestExtension.mockReset()
  answer({ [A]: read([file(datLine())]), [B]: read([file(measureLine())]) })
})

describe('answerLegacyAlcRead', () => {
  it('★ 2 つのフォルダを合わせて 1 つの表にする。生データ・写真名・フォルダの場所は入れない', async () => {
    const { answerLegacyAlcRead, LEGACY_ALC_READ_TIMEOUT_MS } = await load()
    answer({ [A]: read([file(datLine()), file()], [{ reason: '大きすぎます' }]), [B]: read([file(measureLine())]) })
    const reply = await answerLegacyAlcRead([A, B])
    expect(requestExtension.mock.calls).toEqual([A, B].map(dir => [{ type: 'legacy_alc_read', dir }, LEGACY_ALC_READ_TIMEOUT_MS]))
    expect(reply).toEqual({ done: true, ok: true, result: {
      rows: [
        ['2026/12/18 12:00:00', '2001', '', '', '', '0.000', '', '', '', '', '対面'],
        ['2026/12/18 08:05', '1001', '見本太郎', '見本営業所', '業務前', '0.000', 'OK', '08:10', '点呼花子', '安全運転', 'IT点呼'],
      ],
      unreadable: 0, skipped: ['大きすぎます'], failures: [], dropped: 0, read_at: expect.stringMatching(/^\d{4}-.*Z$/),
    } })
    expect(JSON.stringify(reply)).not.toMatch(/sample|other|jpg/)
  })

  it('★ 同時には頼まない (1 つ目の返事を待ってから 2 つ目)。続けても見る側の待ちに収まる', async () => {
    const { answerLegacyAlcRead, LEGACY_ALC_READ_TIMEOUT_MS } = await load()
    let first!: (v: unknown) => void
    requestExtension.mockReturnValueOnce(new Promise((r) => { first = r }))
    const reply = answerLegacyAlcRead([A, B])
    await new Promise(r => setTimeout(r, 0))
    expect(askedDirs()).toEqual([A])
    first(read([]))
    await reply
    expect(askedDirs()).toEqual([A, B])
    expect(LEGACY_ALC_READ_TIMEOUT_MS * 2).toBeLessThan(LEGACY_ALC_WAIT_MS)
  })

  it('★ どちらの形がどちらのフォルダに在ってもよく、片方だけの設定でも読む', async () => {
    const { answerLegacyAlcRead } = await load()
    answer({ [B]: read([file(datLine(), measureLine())]) })
    const reply = await answerLegacyAlcRead(['', B])
    expect(askedDirs()).toEqual([B])
    expect(reply).toMatchObject({ ok: true, result: { rows: [expect.anything(), expect.anything()] } })
  })

  it('★ 片方だけ失敗 → 読めた方の表と、失敗したフォルダの理由を返す', async () => {
    const { answerLegacyAlcRead } = await load()
    answer({ [A]: read([file(datLine())]), [B]: failed })
    expect(await answerLegacyAlcRead([A, B])).toMatchObject({
      ok: true, result: { rows: [expect.anything()], failures: ['2 つ目のフォルダ: 指定のフォルダにありません'] },
    })
    answer({ [A]: null, [B]: failed })
    expect(await answerLegacyAlcRead([A, B])).toEqual({
      done: true, ok: false, reason: '1 つ目のフォルダ: 拡張から応答がありません。少し待ってからやり直してください、2 つ目のフォルダ: 指定のフォルダにありません',
    })
  })

  it.each([
    ['拡張が古い', { ok: false, error: 'unknown' }, '拡張の更新を待ってください'],
    ['理由が無い', { ok: false }, 'フォルダを読めませんでした'],
  ])('%s → 理由', async (_name, reply, reason) => {
    const { answerLegacyAlcRead } = await load()
    answer({ [A]: reply })
    expect(await answerLegacyAlcRead([A, ''])).toEqual({ done: true, ok: false, reason: `1 つ目のフォルダ: ${reason}` })
  })

  /** 対面 70 行/日と IT点呼 10 行/日 × 7 日 (実物の多い日に合わせた量。指示事項は長め) */
  const week = (perDay: number) => Array.from({ length: 7 }, (_, d) => file(
    ...Array.from({ length: perDay }, (_, i) => measureLine({ day: String(46368 + d), time: String((i + 1) / (perDay + 2)), code: String(10000000 + i), photo: `2612${d}-${i}.jpg` })),
    ...Array.from({ length: 10 }, (_, i) => datLine({ 5: `2026/12/${12 + d}`, 6: `08:0${i}:00`, 42: `"${'安全運転・車間距離に注意'.repeat(3)}"` })),
  ))

  it('★ 1 週間 560 行が 1 行も落ちずに recorder の上限 (64KB) に収まる', async () => {
    const { answerLegacyAlcRead } = await load()
    answer({ [A]: read(week(70)) })
    const reply = await answerLegacyAlcRead([A, ''])
    if (!reply.done || !reply.ok) throw new Error('読めるはず')
    expect(reply.result.rows).toHaveLength(560)
    expect(reply.result).toMatchObject({ dropped: 0, unreadable: 0 })
    expect(JSON.stringify({ id: 'x'.repeat(36), payload: reply }).length).toBeLessThan(64 * 1024 * 0.8)
  })

  it('それでも多すぎるときは古い行から落とし、落とした数を返す', async () => {
    const { answerLegacyAlcRead } = await load()
    answer({ [A]: read(week(250), Array.from({ length: 14 }, () => ({ reason: '32KB を超えています' }))), [B]: failed })
    const reply = await answerLegacyAlcRead([A, B])
    if (!reply.done || !reply.ok) throw new Error('読めるはず')
    expect(reply.result.dropped).toBeGreaterThan(0)
    expect(reply.result.rows.length + reply.result.dropped).toBe(1820)
    expect(reply.result.rows[0]![0]).toMatch(/^2026\/12\/18 /)
    expect(JSON.stringify({ id: 'x'.repeat(36), payload: reply }).length).toBeLessThan(64 * 1024)
  })
})

describe('フォルダの設定', () => {
  it('★ 1 つ目は今までの key のまま (設定済みの PC は設定し直さなくてよい)', async () => {
    const fresh = await load()
    expect(fresh.useLegacyAlcDirs().value).toEqual(['', ''])
    expect(fresh.hasLegacyAlcDir(fresh.useLegacyAlcDirs().value)).toBe(false)
    const { useLegacyAlcDirs, hasLegacyAlcDir } = await load()
    localStorage.setItem('alc-legacy-alc-dir', A)
    expect(useLegacyAlcDirs().value).toEqual([A, ''])
    expect(hasLegacyAlcDir(useLegacyAlcDirs().value)).toBe(true)
    expect(hasLegacyAlcDir(['', B])).toBe(true)
  })

  it('★ 保存するとすぐ変わり、フォルダごとに 1 つずつ読んだ結果を返す。空にした方は消える', async () => {
    const { useLegacyAlcDirs, saveLegacyAlcDirs, LEGACY_ALC_DIR_KEYS } = await load()
    const dirs = useLegacyAlcDirs()
    const saving = saveLegacyAlcDirs([` ${A} `, B])
    expect(dirs.value).toEqual([A, B])
    expect(await saving).toEqual({ message: '保存しました', folders: [
      { label: '1 つ目のフォルダ', ok: true, message: '1 本読めました' }, { label: '2 つ目のフォルダ', ok: true, message: '1 本読めました' },
    ] })
    expect(LEGACY_ALC_DIR_KEYS.map(k => localStorage.getItem(k))).toEqual([A, B])

    requestExtension.mockClear()
    expect((await saveLegacyAlcDirs(['', B])).folders.map(f => f.label)).toEqual(['2 つ目のフォルダ'])
    expect(askedDirs()).toEqual([B])
    expect(LEGACY_ALC_DIR_KEYS.map(k => localStorage.getItem(k))).toEqual([null, B])
  })

  it('★ 両方空で保存すると消え、読みもしない', async () => {
    const { useLegacyAlcDirs, saveLegacyAlcDirs } = await load()
    localStorage.setItem('alc-legacy-alc-dir', A)
    expect(await saveLegacyAlcDirs([' ', ''])).toEqual({ message: '保存しました。ほかの PC からは見られなくなりました', folders: [] })
    expect(useLegacyAlcDirs().value).toEqual(['', ''])
    expect(localStorage.length).toBe(0)
    expect(requestExtension).not.toHaveBeenCalled()
  })

  it.each([
    ['拡張が古い', { ok: false, error: 'unknown' }, '拡張の更新を待ってください'],
    ['ファイルが無い', { ok: true }, '直近 7 日の記録のファイルが見つかりませんでした。フォルダを確かめてください'],
    ['一部だけ読めた', read([file()], [{ reason: '大きすぎます' }]), '1 本読めました。読めなかったファイルが 1 本あります (大きすぎます)'],
    ['全部読めない', read([], [{ reason: '大きすぎます' }]), '読めなかったファイルが 1 本あります (大きすぎます)'],
  ])('★ %s → 保存はして理由を返す', async (_name, reply, message) => {
    const { saveLegacyAlcDirs, useLegacyAlcDirs } = await load()
    answer({ [A]: reply })
    expect((await saveLegacyAlcDirs([A, ''])).folders).toEqual([{ label: '1 つ目のフォルダ', ok: false, message }])
    expect(useLegacyAlcDirs().value).toEqual([A, ''])
  })

  it.each([
    [`"${A}"`, A], [` "${A}" `, A], [`" ${A} "`, A], [A, A], ['""', ''], ['"', '"'],
  ])('★ 前後の "" と空白を外して保存する: %s', async (input, saved) => {
    const { saveLegacyAlcDirs, useLegacyAlcDirs } = await load()
    answer({ [A]: read([]), '"': failed })
    await saveLegacyAlcDirs([input, ''])
    expect(useLegacyAlcDirs().value).toEqual([saved, ''])
  })

  it('★ 片方だけ保存すると、もう片方は保存してあるままで、保存した方だけ読む', async () => {
    const { saveLegacyAlcDir, LEGACY_ALC_DIR_KEYS } = await load()
    localStorage.setItem('alc-legacy-alc-dir', A)
    expect(await saveLegacyAlcDir(1, `"${B}"`)).toEqual({ message: '保存しました', folders: [{ label: '2 つ目のフォルダ', ok: true, message: '1 本読めました' }] })
    expect(askedDirs()).toEqual([B])
    expect(LEGACY_ALC_DIR_KEYS.map(k => localStorage.getItem(k))).toEqual([A, B])
    answer({ 'Z:\\new': read([]) })
    await saveLegacyAlcDir(0, 'Z:\\new')
    expect(LEGACY_ALC_DIR_KEYS.map(k => localStorage.getItem(k))).toEqual(['Z:\\new', B])
  })
})

describe('pickLegacyAlcDir (フォルダを選ぶ窓)', () => {
  it('★ 今の欄の場所を渡して 5 分より長く待ち、選んだ場所を返す。保存はしない', async () => {
    const { pickLegacyAlcDir, LEGACY_ALC_PICK_TIMEOUT_MS } = await load()
    requestExtension.mockResolvedValue({ ok: true, dir: B })
    expect(await pickLegacyAlcDir(`"${A}"`)).toEqual({ ok: true, dir: B })
    expect(requestExtension.mock.calls).toEqual([[{ type: 'legacy_alc_pick', dir: A }, LEGACY_ALC_PICK_TIMEOUT_MS]])
    expect(LEGACY_ALC_PICK_TIMEOUT_MS).toBeGreaterThan(5 * 60_000)
    expect(localStorage.length).toBe(0)
  })

  it.each([
    ['取り消し', { ok: true, dir: null }, { ok: true, dir: null }],
    ['空の返事', { ok: true, dir: '' }, { ok: true, dir: null }],
    ['古い拡張', { ok: false, error: 'unknown' }, { ok: false, error: '拡張の更新を待ってください。場所を入力して保存することもできます' }],
    ['返事が無い', null, { ok: false, error: '拡張から応答がありません。少し待ってからやり直してください' }],
    ['理由つきの失敗', { ok: false, error: '窓を開けません' }, { ok: false, error: '窓を開けません' }],
    ['理由の無い失敗', { ok: false }, { ok: false, error: 'フォルダを選べませんでした' }],
  ])('★ %s', async (_name, reply, result) => {
    const { pickLegacyAlcDir } = await load()
    requestExtension.mockResolvedValue(reply)
    expect(await pickLegacyAlcDir('')).toEqual(result)
  })
})
