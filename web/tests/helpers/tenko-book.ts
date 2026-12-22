import { strToU8, zipSync } from 'fflate'
import type { PhoneCall } from '~/types'

/**
 * 架空の点呼記録簿を組む。`rows` は 12 行目から (A 列・B 列・C 列)。A 列が数なら数のセルにする。
 * `choices` なら各行に選択肢の欄 (対面①電話② = 「1 ・ 2」、アルコール = 「有・無」) を置く。
 * `root` は worksheet の属性、`head` は sheetData の前、`tail` は後ろ、`rowAttrs` は行の属性、`aa` は各行の AA 列 (様式の右の注意書き)
 */
export interface FakeSheet {
  name: string, a3?: string, rows?: [string | number, string?, string?][], selected?: boolean, path?: string
  choices?: boolean, root?: string, head?: string, tail?: string, rowAttrs?: string, aa?: string
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/\n/g, '&#10;')

export function fakeBook(sheets: FakeSheet[], extra: Record<string, string> = {}): Uint8Array {
  const strings = ['架空運輸 点呼記録簿']
  const cell = (ref: string, v: string | number = '') => {
    if (v === '') return `<c r="${ref}" s="3"/>`
    return typeof v === 'number' ? `<c r="${ref}" s="3"><v>${v}</v></c>` : `<c r="${ref}" s="3" t="s"><v>${strings.push(v) - 1}</v></c>`
  }
  const path = (s: FakeSheet, i: number) => s.path ?? `worksheets/sheet${i + 1}.xml`
  const files: Record<string, string> = {}
  sheets.forEach((s, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = `<worksheet${s.root ?? ''}>${s.head ?? ''}<sheetViews><sheetView${s.selected ? ' tabSelected="1"' : ''} workbookViewId="0"/></sheetViews><sheetData>`
      + `<row r="1"><c r="A1" t="s"><v>0</v></c></row><row r="3"><c r="A3"><v>${s.a3 ?? 46357}</v></c></row><row r="11">${cell('A11', 999)}</row>`
      + (s.rows ?? []).map(([a, b, c], n) => {
        const r = 12 + n
        const choice = (cols: string, text: string) => s.choices ? [...cols].map(col => cell(`${col}${r}`, text)).join('') : ''
        return `<row r="${r}"${s.rowAttrs ?? ''}>${cell(`A${r}`, a)}${cell(`B${r}`, b)}${cell(`C${r}`, c)}<c r="D${r}" s="15"/>${choice('F', '1 ・ 2')}${choice('IJ', '有・無')}`
          + `<c r="M${r}" s="16"/>${choice('OP', '有・無')}<c r="S${r}" s="17"/>${choice('U', '1 ・ 2')}${choice('VW', '有・無')}${s.aa ? cell(`AA${r}`, s.aa) : ''}</row>`
      }).join('')
      + `</sheetData>${s.tail ?? ''}</worksheet>`
  })
  return zipSync(Object.fromEntries(Object.entries({
    'xl/workbook.xml': '<workbook><bookViews><workbookView firstSheet="0" activeTab="0"/></bookViews><sheets>'
      + sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') + '</sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships>'
      + sheets.map((s, i) => `<Relationship Id="rId${i + 1}" Target="${path(s, i)}"/>`).join('') + '</Relationships>',
    'xl/sharedStrings.xml': `<sst>${strings.map(s => `<si><t>${esc(s)}</t></si>`).join('')}</sst>`,
    'xl/styles.xml': '<styleSheet/>',
    ...files,
    ...extra,
  }).map(([k, v]) => [k, strToU8(v)])))
}

/** File System Access API のファイル・フォルダの代わり (読むだけ) */
export function fakeFile(name: string, data: Uint8Array | Error, permission: PermissionState | Error = 'granted') {
  const h = {
    kind: 'file' as const,
    name,
    isSameEntry: async (o: unknown) => o === h,
    queryPermission: async () => 'prompt',
    requestPermission: async () => {
      if (permission instanceof Error) throw permission
      return permission
    },
    getFile: async () => {
      if (data instanceof Error) throw data
      return new Blob([data as Uint8Array<ArrayBuffer>])
    },
  }
  return h
}
export function fakeFolder(name: string, files: ReturnType<typeof fakeFile>[]) {
  const h = {
    kind: 'directory' as const,
    name,
    isSameEntry: async (o: unknown) => o === h,
    queryPermission: async () => 'granted',
    async* keys() { yield* files.map(f => f.name) },
    getFileHandle: async (n: string) => files.find(f => f.name === n)!,
  }
  return h
}

export const fakeCall = (id: string, started_at: string, extra: Partial<PhoneCall> = {}): PhoneCall => ({
  id, source: 'auto', phone_mac: null, caller_number: null, caller_name: null, memo: null, started_at, answered_at: null, ended_at: null,
  dev: false, employee_id: null, employee_name: null, employee_code: null, ...extra,
})
export const onVehicle = (vehicle_name: string | null, address: string | null = null) => ({ position: { at: '', address, speed: null, vehicle_name } })

/** 動態は約 10 分おきに入るので、間を同じ状態の点で埋める */
export function everyTenMinutes<T extends { DataDateTime: string }>(logs: readonly T[]): T[] {
  return logs.flatMap((l, i) => {
    const [from, to] = [Date.parse(l.DataDateTime), Date.parse(logs[i + 1]?.DataDateTime ?? l.DataDateTime)]
    const at = (ms: number) => `${new Date(ms + 9 * 3600_000).toISOString().slice(0, 19)}+09:00`
    return [l, ...Array.from({ length: Math.max(0, Math.ceil((to - from) / 600_000) - 1) }, (_, n) => ({ ...l, DataDateTime: at(from + (n + 1) * 600_000) }))]
  })
}
