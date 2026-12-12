import { describe, it, expect } from 'vitest'
import { camerasForEntry, camRecAt, camRecLink, deviceLabel, jstClock, jstToday, kindLabel, noteLabel, personLabel, resultLabel, screenLabel, sortByTime } from '~/utils/vein-auth-log'
import type { ApiVeinAuthLogEntry } from '~/utils/api'

/** 指静脈の履歴の見せ方。社員・端末はすべて合成値 */

function entry(over: Partial<ApiVeinAuthLogEntry>): ApiVeinAuthLogEntry {
  return {
    at: '2026-12-11T00:00:00Z',
    device_id: 'alarm:01',
    device_name: '事務所',
    employee_id: 'aaaaaaaa-0000-0000-0000-000000000001',
    employee_name: '試験 一郎',
    module_result: 'IDENTIFIED',
    ...over,
  }
}

describe('utils/vein-auth-log', () => {
  it('jstToday は日本時間の日付 (UTC 15:00 で日が変わる)', () => {
    expect(jstToday(new Date('2026-12-10T14:59:59Z'))).toBe('2026-12-10')
    expect(jstToday(new Date('2026-12-10T15:00:00Z'))).toBe('2026-12-11')
    expect(jstToday()).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it('jstClock は日本時間の HH:MM:SS、読めなければそのまま', () => {
    expect(jstClock('2026-12-10T22:05:09Z')).toBe('07:05:09')
    expect(jstClock('not-a-date')).toBe('not-a-date')
  })

  it('personLabel は名前、名簿に無ければ社員 ID の先頭を添え、ID も無ければ「誰か分からない」', () => {
    expect(personLabel(entry({}))).toBe('試験 一郎')
    expect(personLabel(entry({ employee_name: null }))).toBe('名簿に無い人 (aaaaaaaa)')
    expect(personLabel(entry({ employee_id: null, employee_name: null }))).toBe('誰か分からない')
  })

  it('resultLabel は照合の判定と登録の結果を画面の言葉に (知らない語はそのまま)', () => {
    expect(['IDENTIFIED', 'NOMATCH', 'ERROR', 'success', 'failure', 'OTHER'].map(resultLabel))
      .toEqual(['本人', '不一致', 'エラー', '登録 成功', '登録 失敗', 'OTHER'])
  })

  it('deviceLabel は名前、無ければ ID、どちらも無ければ「端末なし」(管理者の token で届いた登録)', () => {
    expect(deviceLabel(entry({}))).toBe('事務所')
    expect(deviceLabel(entry({ device_name: '' }))).toBe('alarm:01')
    expect(deviceLabel(entry({ device_id: null, device_name: '' }))).toBe('端末なし')
  })

  it('screenLabel は照合を始めた画面の名前を日本語に (知らない名前はそのまま、無ければ「-」)', () => {
    expect(['kiosk', 'bp', 'manager', 'it-tenko', 'enroll-try', 'remote'].map(screen => screenLabel({ screen, page_url: '/' })))
      .toEqual(['点呼キオスク', '血圧測定', '運行管理者席', 'IT点呼', '登録の試し', '遠隔試験'])
    expect(screenLabel({ screen: 'new-screen' })).toBe('new-screen')
    expect(screenLabel({ screen: null, page_url: '/' })).toBe('-')
    expect(screenLabel({})).toBe('-')
  })

  it('kindLabel は kind が無い古い応答を照合として扱う', () => {
    expect(kindLabel(entry({}))).toBe('照合')
    expect(kindLabel(entry({ kind: 'auth' }))).toBe('照合')
    expect(kindLabel(entry({ kind: 'enroll' }))).toBe('登録')
  })

  it('noteLabel: 欄が無い古い応答・本人に当たった照合は空', () => {
    expect(noteLabel(entry({}))).toBe('')
    expect(noteLabel(entry({ kind: 'auth', mode: 'verify', via: null, hit_employee_id: 'aaaaaaaa-0000-0000-0000-000000000001' }))).toBe('')
  })

  it('noteLabel: 指紋互換で通した回と、他人の枠に当たった回 (名簿に無ければ ID の先頭)', () => {
    expect(noteLabel(entry({ via: 'FP' }))).toBe('指紋互換で通過')
    expect(noteLabel(entry({ hit_employee_id: 'bbbbbbbb-0000', hit_employee_name: '試験 二郎' }))).toBe('試験 二郎 に当たった')
    expect(noteLabel(entry({ module_result: 'IDENTIFIED', mode: 'identify', employee_id: null, employee_name: null, hit_employee_id: 'cccccccc-0000', hit_employee_name: null, via: 'FP' })))
      .toBe('指紋互換で通過 / 名簿に無い人 (cccccccc) に当たった')
  })

  it('noteLabel: 登録は理由・撮影回数と残した枚数・承認の扱い (知らない扱いはそのまま)', () => {
    const enroll = (over: Partial<ApiVeinAuthLogEntry>) => entry({ kind: 'enroll', module_result: 'success', ...over })
    expect(noteLabel(enroll({ shots: 6, kept: 3, outcome: 'pending' }))).toBe('撮影 6 回 / 3 枚を残した / 承認待ち')
    expect(noteLabel(enroll({ shots: 0, kept: 0, outcome: 'auto_approved' }))).toBe('撮影 0 回 / 0 枚を残した / 自動承認')
    expect(noteLabel(enroll({ outcome: 'device_pending' }))).toBe('この端末だけ承認待ち')
    expect(noteLabel(enroll({ outcome: 'other' }))).toBe('other')
    expect(noteLabel(enroll({ module_result: 'failure', reason: '指の位置がずれています', shots: 4, kept: null, outcome: null })))
      .toBe('指の位置がずれています / 撮影 4 回')
  })

  it('sortByTime は全端末を時刻の古い順に (元の配列は変えず、読めない時刻・同じ時刻は届いた順)', () => {
    const rows = [
      entry({ at: '2026-12-11T00:00:03Z', device_id: 'alarm:02' }),
      entry({ at: '2026-12-11T00:00:01.500Z', device_id: 'kiosk-9', kind: 'enroll' }),
      entry({ at: '2026-12-11T00:00:02+00:00' }),
      entry({ at: '2026-12-11T00:00:02Z', device_id: 'alarm:02' }),
    ]
    expect(sortByTime(rows).map(e => [e.at, e.device_id])).toEqual([
      ['2026-12-11T00:00:01.500Z', 'kiosk-9'],
      ['2026-12-11T00:00:02+00:00', 'alarm:01'],
      ['2026-12-11T00:00:02Z', 'alarm:02'],
      ['2026-12-11T00:00:03Z', 'alarm:02'],
    ])
    expect(rows[0]!.at).toBe('2026-12-11T00:00:03Z')
    expect(sortByTime([entry({ at: 'x' }), entry({ at: 'y' })]).map(e => e.at)).toEqual(['x', 'y'])
    expect(sortByTime([])).toEqual([])
  })
})

describe('utils/vein-auth-log — 監視カメラの録画へのリンク', () => {
  it('camRecAt: 記録の時刻 (UTC) の 10 秒前を日本時間の YYYY-MM-DDTHH:MM:SS にする (日付をまたぐ)。読めなければ null', () => {
    expect(camRecAt('2026-12-10T22:01:05Z')).toBe('2026-12-11T07:00:55')
    // 日本時間 0:00:05 の 10 秒前は前の日
    expect(camRecAt('2026-12-10T15:00:05Z')).toBe('2026-12-10T23:59:55')
    expect(camRecAt('bad')).toBeNull()
  })

  it('camerasForEntry: 端末を device_ids に含むカメラだけ。端末なしは空', () => {
    const cams = [
      { id: 'c1', name: 'A', device_ids: ['alarm:01', 'alarm:02'] },
      { id: 'c2', name: 'B', device_ids: ['alarm:02'] },
      { id: 'c3', name: 'C', device_ids: [] },
    ]
    expect(camerasForEntry(cams, { device_id: 'alarm:02' }).map(c => c.id)).toEqual(['c1', 'c2'])
    expect(camerasForEntry(cams, { device_id: 'alarm:09' })).toEqual([])
    expect(camerasForEntry(cams, { device_id: null })).toEqual([])
  })

  it('camRecLink: カメラ一覧のタブ・カメラ・10 秒前の時刻。時刻が読めなければ at を付けない', () => {
    expect(camRecLink('c1', '2026-12-10T22:01:05Z')).toBe('/?role=admin&tab=cam_live&cam=c1&at=2026-12-11T07%3A00%3A55')
    expect(camRecLink('c1', 'bad')).toBe('/?role=admin&tab=cam_live&cam=c1')
  })
})
