import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import EnvSensorHistory from '~/components/EnvSensorHistory.vue'
import type { EnvHistoryRow } from '~/types/env-sensor'

const history = vi.fn<(id: string, from: number, to: number, step: number) => Promise<EnvHistoryRow[]>>()
vi.mock('~/utils/api', async original => ({
  ...await original<typeof import('~/utils/api')>(),
  envSensorHistory: (...a: [string, number, number, number]) => history(...a),
}))
const saveCsv = vi.fn()
vi.mock('~/utils/csv', async original => ({ ...await original<typeof import('~/utils/csv')>(), saveCsv: (...a: unknown[]) => saveCsv(...a) }))

const NOW = Date.parse('2026-12-31T18:00:00+09:00')
const DAY = 86_400_000
const devices = [{ id: 'a', name: '釧路' }, { id: 'b', name: '帯広' }]
beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  history.mockReset().mockImplementation(async id => id === 'a' ? [[NOW - DAY / 2, 20, 50, 1000], [NOW - DAY / 2 + 300_000, 22.5, 51, null]] : [])
})
afterEach(() => {
  vi.restoreAllMocks()
  saveCsv.mockReset()
})

describe('EnvSensorHistory', () => {
  it('端末ごとに線を引き、なぞった時刻の値と最低・最高を出す。測るものを替えても取り直さない', async () => {
    const w = await mountSuspended(EnvSensorHistory, { props: { devices } })
    await flushPromises()
    expect(history.mock.calls).toEqual([['a', NOW - DAY, NOW, 300_000], ['b', NOW - DAY, NOW, 300_000]])
    expect(w.findAll('[data-testid=env-history-line]')).toHaveLength(2)
    const rows = () => w.findAll('[data-testid=env-history-row]').map(r => r.findAll('td').map(d => d.text()))
    expect(rows()).toEqual([['釧路', '20.0', '22.5', '—'], ['帯広', '—', '—', '—']])
    const chart = w.get('[data-testid=env-history-chart]')
    vi.spyOn(chart.element, 'getBoundingClientRect').mockReturnValue({ left: 0, width: 800 } as DOMRect)
    await chart.trigger('pointermove', { clientX: 419 })
    expect(rows()[0]![3]).toBe('20.0')
    expect(w.text()).toContain('2026-12-31 06:00')
    await chart.trigger('pointerleave')
    expect(rows()[0]![3]).toBe('—')
    await w.findAll('[data-testid=env-history-metric]')[1]!.trigger('click')
    expect(rows()[0]!.slice(1, 3)).toEqual(['50.0', '51.0'])
    expect(w.findAll('button[aria-pressed=true]').map(b => b.text())).toEqual(['湿度', '1 日'])
    expect(history).toHaveBeenCalledTimes(2)
    w.unmount()
  })

  it('期間を替え、前後に動かせる。今に届いたら「次へ」は押せない', async () => {
    const w = await mountSuspended(EnvSensorHistory, { props: { devices: [devices[1]!] } })
    await flushPromises()
    expect(w.text()).toContain('この期間の測定はありません')
    const next = () => w.get('[data-testid=env-history-next]')
    expect(next().attributes('disabled')).toBeDefined()
    await w.findAll('[data-testid=env-history-range]')[2]!.trigger('click')
    await w.get('[data-testid=env-history-prev]').trigger('click')
    await flushPromises()
    expect(history).toHaveBeenLastCalledWith('b', NOW - 14 * DAY, NOW - 7 * DAY, 1_800_000)
    await next().trigger('click')
    await flushPromises()
    expect(history).toHaveBeenLastCalledWith('b', NOW - 7 * DAY, NOW, 1_800_000)
    expect(next().attributes('disabled')).toBeDefined()
    w.unmount()
  })

  it('★ CSV は出ている期間の測定そのまま。取れなければ理由を出す', async () => {
    const w = await mountSuspended(EnvSensorHistory, { props: { devices } })
    await flushPromises()
    await w.get('[data-testid=env-history-csv]').trigger('click')
    await flushPromises()
    expect(history).toHaveBeenLastCalledWith('b', NOW - DAY, NOW, 0)
    const [csv, name] = saveCsv.mock.calls[0] as [string, string]
    expect(csv.split('\r\n').slice(0, 3)).toEqual([
      '\uFEFF"日時","端末","温度(℃)","湿度(%)","気圧(hPa)"', '"2026-12-31 06:00","釧路","20","50","1000"', '"2026-12-31 06:05","釧路","22.5","51",""',
    ])
    expect(name).toBe('環境センサー_20261230-20261231.csv')
    history.mockRejectedValue(new Error('期間か端末の指定が違います'))
    await w.get('[data-testid=env-history-csv]').trigger('click')
    await flushPromises()
    expect(w.get('[data-testid=env-history-error]').text()).toBe('期間か端末の指定が違います')
    await w.findAll('[data-testid=env-history-range]')[3]!.trigger('click')
    await flushPromises()
    expect(w.get('[data-testid=env-history-error]').text()).toBe('期間か端末の指定が違います')
    w.unmount()
  })
})
