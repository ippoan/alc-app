// 日報・ETC の印刷の純粋な部品 (Refs ippoan/alc-app#1191): 登録番号の揃え方・表示の期間・宛先の規則・拡張の返事
import { describe, it, expect, afterEach } from 'vitest'
import {
  filterPrintDocs, normalizePrinterAddress, normalizeRegistrationNumber, parseRangeHours, printOutcomeText, printReplyOutcome,
  loadAutoPrinted, rememberAutoPrinted, printDocKey, PRINT_DOCS_AUTO_PRINTED_KEY, AUTO_PRINT_WITHIN_MS,
  PRINT_MESSAGES, toPrinterSides, type PrintDoc,
} from '~/utils/print-docs'

describe('normalizeRegistrationNumber', () => {
  it('空白 (全角も) を落とし、全角英数を半角に、分類番号の前後の区切りを落とす', () => {
    expect(normalizeRegistrationNumber('佐賀 100 あ 6572')).toBe('佐賀100あ6572')
    expect(normalizeRegistrationNumber('佐賀　１００あ６５７２')).toBe('佐賀100あ6572')
    expect(normalizeRegistrationNumber('佐賀・100・あ6572')).toBe('佐賀100あ6572')
    expect(normalizeRegistrationNumber('佐賀-100-あ65-72')).toBe('佐賀100あ6572')
  })
  it('一連番号だけ同じものは別 (完全一致だけ)', () => {
    expect(normalizeRegistrationNumber('長崎100か6572')).not.toBe(normalizeRegistrationNumber('佐賀100あ6572'))
  })
})

describe('parseRangeHours', () => {
  it('選択肢 (1・3・6・12・24・48) はそのまま、無い・読めない値は 1', () => {
    expect([1, 3, 6, 12, 24, 48].map(h => parseRangeHours(String(h)))).toEqual([1, 3, 6, 12, 24, 48])
    expect(parseRangeHours(null)).toBe(1)
    expect(parseRangeHours('5')).toBe(1)
    expect(parseRangeHours('abc')).toBe(1)
    expect(parseRangeHours('72')).toBe(1)
  })
})

describe('filterPrintDocs', () => {
  const doc = (unko_no: string, registration_number: string | null): PrintDoc => ({
    unko_no, read_at: '2026-12-21T10:00:00+09:00', vehicle_cd: '1', vehicle_name: 'x', registration_number, branch_cd: '1', kinds: ['daily'],
  })
  it('揃えた登録番号が一致する行だけ、並びを保って残す', () => {
    const regs = new Set(['佐賀100あ6572'])
    const out = filterPrintDocs([doc('1', '佐賀１００あ６５７２'), doc('2', null), doc('3', '長崎100か1'), doc('4', '佐賀100あ6572')], regs)
    expect(out.map(d => d.unko_no)).toEqual(['1', '4'])
  })
})

describe('normalizePrinterAddress', () => {
  it.each([
    ['192.168.1.20', '192.168.1.20:631'],
    [' 10.0.0.1:631 ', '10.0.0.1:631'],
    ['172.16.0.1', '172.16.0.1:631'],
    ['172.31.255.255', '172.31.255.255:631'],
  ])('%s → %s', (input, want) => {
    expect(normalizePrinterAddress(input)).toBe(want)
  })
  it.each([
    'printer.local', '192.168.1.20:9100', '8.8.8.8', '172.15.0.1', '172.32.0.1', '192.169.0.1',
    '192.168.1', '192.168.1.256', '192.168.01.2', '', '192.168.1.2:',
  ])('%s は不可', (input) => {
    expect(normalizePrinterAddress(input)).toBeNull()
  })
})

describe('printReplyOutcome / printOutcomeText', () => {
  const P = '192.168.1.20:631'
  it('ok は「印刷を送りました」に宛先を添える', () => {
    expect(printReplyOutcome({ ok: true })).toEqual({ ok: true })
    expect(printOutcomeText(P, { ok: true })).toBe(`${PRINT_MESSAGES.sent} (${P})`)
  })
  it('★ 拡張が送った形式 (format) を宛先の後に添える。空・文字列でない format は無いのと同じ', () => {
    expect(printReplyOutcome({ ok: true, format: 'application/pdf' })).toEqual({ ok: true, format: 'application/pdf' })
    expect(printReplyOutcome({ ok: true, format: '' })).toEqual({ ok: true })
    expect(printReplyOutcome({ ok: true, format: 3 })).toEqual({ ok: true })
    expect(printOutcomeText(P, { ok: true, format: 'application/pdf' })).toBe(`${PRINT_MESSAGES.sent} (${P}・形式: application/pdf)`)
    expect(printOutcomeText(P, printReplyOutcome({ ok: true, format: 'application/octet-stream (自動判別)' })))
      .toBe(`${PRINT_MESSAGES.sent} (${P}・形式: application/octet-stream (自動判別))`)
    expect(printOutcomeText(null, { ok: true, format: 'application/pdf' })).toBe(`${PRINT_MESSAGES.sent} (形式: application/pdf)`)
    // 失敗の文の形式は host が error の末尾に付けるので、そのまま出る
    expect(printOutcomeText(P, printReplyOutcome({ ok: false, error: 'client-error-document-format-not-supported (形式: application/pdf)' })))
      .toBe(`失敗 (プリンター ${P}): client-error-document-format-not-supported (形式: application/pdf)`)
  })
  it('形が違う・unknown (古い拡張) は段を拡張にして更新の案内', () => {
    expect(printReplyOutcome(null)).toEqual({ ok: false, stage: 'extension', reason: `${PRINT_MESSAGES.extensionOld} (bad reply)` })
    expect(printReplyOutcome('x')).toEqual({ ok: false, stage: 'extension', reason: `${PRINT_MESSAGES.extensionOld} (bad reply)` })
    expect(printReplyOutcome({ ok: false, error: 'unknown' })).toEqual({ ok: false, stage: 'extension', reason: `${PRINT_MESSAGES.extensionOld} (unknown)` })
  })
  it('★ ほかの error は段をプリンターにし、生の文言をそのまま (言い換えのある語は言い換え + 生の語)', () => {
    expect(printOutcomeText(P, printReplyOutcome({ ok: false, error: 'プリンター (192.168.1.20) に繋がりません: Connection refused' })))
      .toBe('失敗 (プリンター 192.168.1.20:631): プリンター (192.168.1.20) に繋がりません: Connection refused')
    expect(printReplyOutcome({ ok: false })).toEqual({ ok: false, stage: 'printer', reason: '理由が分かりません' })
    expect(printReplyOutcome({ ok: false, error: 'invalid_printer' })).toMatchObject({
      reason: 'この端末のプリンターの IP アドレスが正しくありません。管理者に連絡してください (invalid_printer)',
    })
    expect(printReplyOutcome({ ok: false, error: 'invalid_pdf' })).toMatchObject({ reason: '印刷する書類を読めませんでした (invalid_pdf)' })
    expect(printReplyOutcome({ ok: false, error: 'origin' })).toMatchObject({ reason: 'この画面からは印刷できません (origin)' })
  })
  it('宛先が分からない段 (設定・拠点の画面) は宛先を付けない', () => {
    expect(printOutcomeText(null, { ok: false, stage: 'setting', reason: 'x' })).toBe('失敗 (プリンターの設定): x')
    expect(printOutcomeText(null, { ok: false, stage: 'screen', reason: '拠点の端末の画面が開いていません' })).toBe('失敗 (拠点の画面): 拠点の端末の画面が開いていません')
    expect(printOutcomeText(null, { ok: true })).toBe(PRINT_MESSAGES.sent)
  })
  it('段の名前: PDF の取得・拡張', () => {
    expect(printOutcomeText(P, { ok: false, stage: 'pdf', reason: 'API エラー (404): not_found' })).toBe(`失敗 (PDF の取得 ${P}): API エラー (404): not_found`)
    expect(printOutcomeText(P, { ok: false, stage: 'extension', reason: 'x' })).toBe(`失敗 (拡張 ${P}): x`)
  })
})

describe('toPrinterSides', () => {
  it('3 値はそのまま、無い・知らない値は片面', () => {
    for (const v of ['one-sided', 'two-sided-long-edge', 'two-sided-short-edge']) expect(toPrinterSides(v)).toBe(v)
    for (const v of [undefined, null, 'two-sided', true]) expect(toPrinterSides(v)).toBe('one-sided')
  })
})

describe('自動印刷の覚え', () => {
  const DAY = 24 * 60 * 60_000
  afterEach(() => localStorage.clear())
  it('鍵は <unko_no>/<kind>、自動で刷るのは読取から 1 時間以内', () => {
    expect(printDocKey('12', 'etc')).toBe('12/etc')
    expect(AUTO_PRINT_WITHIN_MS).toBe(60 * 60_000)
  })
  it('★ 覚えて読む。2 日より古い覚え・数でない値は捨てる', () => {
    const now = 10 * DAY
    localStorage.setItem(PRINT_DOCS_AUTO_PRINTED_KEY, JSON.stringify({ old: now - 2 * DAY, keep: now - DAY, bad: 'x' }))
    rememberAutoPrinted('1/daily', now)
    expect(loadAutoPrinted(now)).toEqual({ 'keep': now - DAY, '1/daily': now })
    expect(JSON.parse(localStorage.getItem(PRINT_DOCS_AUTO_PRINTED_KEY)!)).toEqual({ 'keep': now - DAY, '1/daily': now })
  })
  it('無い・壊れた・形の違う値は空', () => {
    expect(loadAutoPrinted()).toEqual({})
    localStorage.setItem(PRINT_DOCS_AUTO_PRINTED_KEY, '{')
    expect(loadAutoPrinted()).toEqual({})
    localStorage.setItem(PRINT_DOCS_AUTO_PRINTED_KEY, 'null')
    expect(loadAutoPrinted()).toEqual({})
    localStorage.setItem(PRINT_DOCS_AUTO_PRINTED_KEY, '5')
    expect(loadAutoPrinted()).toEqual({})
  })
})
