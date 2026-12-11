import { describe, it, expect } from 'vitest'
import { groupByDevice, jstClock, jstToday, personLabel, resultLabel } from '~/utils/vein-auth-log'
import type { ApiVeinAuthLogEntry } from '~/utils/api'

/** 端末ごとの認証の記録の見せ方。社員・端末はすべて合成値 */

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

  it('personLabel は名前、名簿に無ければ社員 ID の先頭を添える', () => {
    expect(personLabel(entry({}))).toBe('試験 一郎')
    expect(personLabel(entry({ employee_name: null }))).toBe('名簿に無い人 (aaaaaaaa)')
  })

  it('resultLabel は判定の語を画面の言葉に (知らない語はそのまま)', () => {
    expect(['IDENTIFIED', 'NOMATCH', 'ERROR', 'OTHER'].map(resultLabel)).toEqual(['本人', '不一致', 'エラー', 'OTHER'])
  })

  it('groupByDevice は端末ごとにまとめ、端末は名前の順・中は届いた順 (名前が無ければ id)', () => {
    const rows = [
      entry({ at: '2026-12-11T00:00:01Z', device_id: 'alarm:02', device_name: '車庫' }),
      entry({ at: '2026-12-11T00:00:02Z' }),
      entry({ at: '2026-12-11T00:00:03Z', device_id: 'alarm:02', device_name: '車庫' }),
      entry({ at: '2026-12-11T00:00:04Z', device_id: 'kiosk-9', device_name: '' }),
    ]
    const groups = groupByDevice(rows)
    expect(groups.map(g => [g.deviceName, g.entries.map(e => e.at.slice(-3))])).toEqual([
      ['kiosk-9', ['04Z']],
      ['事務所', ['02Z']],
      ['車庫', ['01Z', '03Z']],
    ])
    expect(groupByDevice([])).toEqual([])
  })
})
