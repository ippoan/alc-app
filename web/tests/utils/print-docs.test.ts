// 日報・ETC の印刷の純粋な部品 (Refs ippoan/alc-app#1191): 登録番号の揃え方・営業所の車両・宛先の規則・拡張の返事
import { describe, it, expect } from 'vitest'
import type { TenkoOfficesResponse } from '~/types'
import {
  filterPrintDocs, normalizePrinterAddress, normalizeRegistrationNumber, officeRegistrationNumbers, printReplyMessage,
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

const OFFICES: TenkoOfficesResponse = {
  offices: [
    { id: 'o1', name: 'A', company_id: null, company_name: null, address: null, manager_ids: [], vehicle_ids: ['v1'], device_ids: ['alarm:me'], carins_bases: [] },
    { id: 'o2', name: 'B', company_id: null, company_name: null, address: null, manager_ids: [], vehicle_ids: ['v3'], device_ids: ['alarm:other'], carins_bases: [] },
  ],
  vehicles: [
    { id: 'v1', registration_number: '佐賀 100 あ 6572', display_name: null, office_id: null },
    { id: 'v2', registration_number: '佐賀100い1', display_name: null, office_id: 'o1' },
    { id: 'v3', registration_number: '長崎100か1', display_name: null, office_id: 'o2' },
    { id: 'v4', registration_number: '  ', display_name: null, office_id: 'o1' },
  ],
  carins_bases: [],
}

describe('officeRegistrationNumbers', () => {
  it('端末の営業所の、手で選んだ車両と office_id が営業所の車両 (空の番号は除く)', () => {
    expect([...officeRegistrationNumbers(OFFICES, 'alarm:me')]).toEqual(['佐賀100あ6572', '佐賀100い1'])
  })
  it('どの営業所にも所属していない端末は空', () => {
    expect(officeRegistrationNumbers(OFFICES, 'alarm:none').size).toBe(0)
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

describe('printReplyMessage', () => {
  it('ok は「印刷を送りました」', () => {
    expect(printReplyMessage({ ok: true })).toEqual({ ok: true, message: PRINT_MESSAGES.sent })
  })
  it('返事が無い・形が違う・unknown (古い拡張) は更新の案内', () => {
    for (const r of [null, 'x', { ok: false, error: 'unknown' }]) {
      expect(printReplyMessage(r)).toEqual({ ok: false, message: PRINT_MESSAGES.extensionOld })
    }
  })
  it('失敗は理由を添える (理由が無ければ分からない旨)', () => {
    expect(printReplyMessage({ ok: false, error: 'プリンターに接続できません' }).message).toBe('印刷できませんでした: プリンターに接続できません')
    expect(printReplyMessage({ ok: false }).message).toBe('印刷できませんでした: 理由が分かりません')
    expect(printReplyMessage({ ok: false, error: 'invalid_printer' }).message)
      .toBe('印刷できませんでした: この端末のプリンターの IP アドレスが正しくありません。管理者に連絡してください')
    expect(printReplyMessage({ ok: false, error: 'invalid_pdf' }).message).toBe('印刷できませんでした: 印刷する書類を読めませんでした')
    expect(printReplyMessage({ ok: false, error: 'origin' }).message).toBe('印刷できませんでした: この画面からは印刷できません')
  })
})

describe('toPrinterSides', () => {
  it('3 値はそのまま、無い・知らない値は片面', () => {
    for (const v of ['one-sided', 'two-sided-long-edge', 'two-sided-short-edge']) expect(toPrinterSides(v)).toBe(v)
    for (const v of [undefined, null, 'two-sided', true]) expect(toPrinterSides(v)).toBe('one-sided')
  })
})
