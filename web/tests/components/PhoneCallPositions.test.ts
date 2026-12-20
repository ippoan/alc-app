import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { nextTick } from 'vue'
import { DOMWrapper, flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import PhoneCallPositions from '~/components/PhoneCallPositions.vue'
import type { PhoneCall, PhoneCallPoint } from '~/types'

interface FakeMarker { at: [number, number], style: Record<string, unknown>, click: () => void, front: boolean }
const h = vi.hoisted(() => ({
  positions: vi.fn(), createMap: vi.fn(), remove: vi.fn(), fitBounds: vi.fn(), panInside: vi.fn(),
  tiles: vi.fn(), lines: [] as [number, number][][], markers: [] as unknown[],
}))
const markers = h.markers as FakeMarker[]
vi.mock('~/utils/api', async importOriginal => ({ ...await importOriginal<object>(), listPhoneCallPositions: h.positions }))
vi.mock('leaflet/dist/leaflet.css', () => ({}))
vi.mock('leaflet', () => ({
  map: h.createMap,
  latLngBounds: (points: unknown) => points,
  tileLayer: (...args: unknown[]) => { h.tiles(...args); return { addTo: vi.fn() } },
  polyline: (line: [number, number][]) => { h.lines.push(line); return { addTo: vi.fn() } },
  circleMarker(at: [number, number], style: Record<string, unknown>) {
    const mine: FakeMarker = { at, style, click: () => {}, front: false }
    markers.push(mine)
    const marker = {
      on: (_: string, fn: () => void) => { mine.click = fn; return marker },
      addTo: () => marker,
      setStyle: (s: Record<string, unknown>) => { mine.style = s },
      getLatLng: () => at,
      bringToFront: () => { mine.front = true },
    }
    return marker
  },
}))

const call: PhoneCall = {
  id: 'c1', source: 'auto', phone_mac: null, caller_number: '0300000000', caller_name: null, memo: null,
  started_at: '2026-12-20T07:03:36Z', answered_at: null, ended_at: null, dev: false, employee_id: 'e1', employee_name: '架空 太郎', employee_code: '9001',
}
const point = (time: string, n: number | null, extra: Partial<PhoneCallPoint> = {}): PhoneCallPoint => ({
  at: `2026-12-20T${time}+09:00`, latitude: n && 32 + n / 10, longitude: n && 130 + n / 10,
  address: `架空市${n}`, speed: 40.4, state: '走行', vehicle_name: '架空 1', ...extra,
})
const points = [
  point('15:30:00', 1),
  point('15:50:00', 2, { address: '架空市場長崎県佐世保市架空町' }),
  point('16:03:00', 3, { speed: 0, state: '停車' }),
  point('16:10:00', null, { address: null, speed: null, state: null }),
  point('16:20:00', 4, { vehicle_name: '架空 2', address: null }),
  point('16:30:00', 5, { vehicle_name: '架空 2' }),
]

describe('PhoneCallPositions', () => {
  let w: Awaited<ReturnType<typeof mountSuspended>>
  const body = new DOMWrapper(document.body)
  const find = (id: string) => body.find(`[data-testid="${id}"]`)
  const rows = () => body.findAll('[data-testid="phone-positions-row"]')
  const selected = () => rows().flatMap((r, i) => r.attributes('aria-selected') === 'true' ? [i] : [])
  const big = () => markers.flatMap((m, i) => m.style.weight === 3 ? [i] : [])

  beforeEach(() => {
    vi.resetAllMocks()
    h.lines.length = 0
    markers.length = 0
    h.createMap.mockReturnValue({ attributionControl: { setPrefix: vi.fn() }, fitBounds: h.fitBounds, panInside: h.panInside, remove: h.remove })
    h.positions.mockResolvedValue({ points })
  })
  afterEach(() => { w.unmount() })
  async function mount() {
    w = await mountSuspended(PhoneCallPositions, { props: { call } })
    await vi.dynamicImportSettled()
    await flushPromises()
  }

  it('★ 表に時刻 (日本時間)・住所・速度・状態を出し、電話の時刻に一番近い行を目立たせる。位置の無い行も出す', async () => {
    await mount()
    expect(h.positions).toHaveBeenCalledWith('c1')
    expect(find('phone-positions-title').text()).toBe('12/20 16:03:36 の電話の前後 1 時間 架空 太郎 架空 1 → 架空 2')
    const cells = rows().map(r => r.findAll('td').map(t => t.text()))
    expect(cells[0]).toEqual(['15:30', '架空市1', '40 km/h', '走行'])
    expect(cells[1]![1]).toBe('架空市場 長崎県 佐世保市 架空町')
    expect(cells[2]).toEqual(['16:03電話とほぼ同じ時刻 (1 分以内)', '架空市3', '0 km/h', '停車'])
    expect(cells[3]).toEqual(['16:10', '位置なし', '', ''])
    expect(cells[4]![1]).toBe('')
    expect(rows().filter(r => r.text().includes('電話'))).toHaveLength(1)
    expect(find('phone-positions-note').text()).toContain('電話の瞬間の位置ではありません')
  })

  it('★ 電話の実際の時刻の行を、時刻の順の位置に 1 行はさむ', async () => {
    const order = () => body.findAll('tbody tr').map(r => r.find('td').text())
    await mount()
    expect(order().slice(2, 5)).toEqual(['16:03電話とほぼ同じ時刻 (1 分以内)', '16:03:36 電話', '16:10'])
    expect(find('phone-positions-call').findAll('td').slice(1).map(t => t.text()).join('')).toBe('')
    for (const [times, expected] of [
      [['16:08:00', '16:18:00'], ['16:03:36 電話', '16:08電話の約 4 分後', '16:18']],
      [['15:49:00', '15:59:00'], ['15:49', '15:59電話の約 5 分前', '16:03:36 電話']],
      [['16:04:35'], ['16:03:36 電話', '16:04電話とほぼ同じ時刻 (1 分以内)']],
      [['16:04:36'], ['16:03:36 電話', '16:04電話の約 1 分後']],
    ] as const) {
      w.unmount()
      h.positions.mockResolvedValueOnce({ points: times.map(t => point(t, 1)) })
      await mount()
      expect(order()).toEqual(expected)
    }
  })

  it('★ 地図は地理院タイル。位置の無い点は出さず、車両が替わったら線を切り、電話の時の点を目立たせる', async () => {
    await mount()
    expect(h.tiles).toHaveBeenCalledWith('https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png', expect.objectContaining({ attribution: expect.stringContaining('国土地理院') }))
    const at = (n: number) => [32 + n / 10, 130 + n / 10]
    expect(markers.map(m => m.at)).toEqual([1, 2, 3, 4, 5].map(at))
    expect(h.lines).toEqual([[at(1), at(2), at(3)], [at(4), at(5)]])
    expect(h.fitBounds.mock.calls[0]![0]).toHaveLength(5)
    expect(markers.map(m => m.front)).toEqual([false, false, true, false, false])
    expect(markers[2]!.style.fillColor).not.toBe(markers[0]!.style.fillColor)
  })

  it('★ 行を押すと地図の点が、点を押すと表の行が選ばれる。位置の無い行は表だけ', async () => {
    await mount()
    await rows()[1]!.trigger('click')
    expect([selected(), big()]).toEqual([[1], [1]])
    expect(h.panInside).toHaveBeenCalledWith(markers[1]!.at, expect.anything())
    markers[3]!.click()
    await nextTick()
    expect([selected(), big()]).toEqual([[4], [3]])
    await rows()[3]!.trigger('click')
    expect([selected(), big()]).toEqual([[3], []])
    expect(h.panInside).toHaveBeenCalledTimes(2)
  })

  it('記録が無い・位置の在る行が無いときは地図を出さない', async () => {
    h.positions.mockResolvedValueOnce({ points: [] })
    await mount()
    expect(find('phone-positions-empty').text()).toBe('デジタコの記録がありません')
    w.unmount()
    h.positions.mockResolvedValueOnce({ points: [points[3]] })
    await mount()
    expect(find('phone-positions-no-map').exists()).toBe(true)
    expect(rows()).toHaveLength(1)
    expect(h.createMap).not.toHaveBeenCalled()
  })

  it('★ 読めなければ理由を出す。地図だけ出せないときは、表は出す', async () => {
    h.positions.mockRejectedValueOnce(new Error('offline'))
    await mount()
    expect(find('phone-positions-error').text()).toContain('位置を読めませんでした: offline')
    w.unmount()
    h.createMap.mockImplementationOnce(() => { throw new Error('x') })
    await mount()
    expect(find('phone-positions-map-error').text()).toContain('地図を出せませんでした: x')
    expect(rows()).toHaveLength(6)
    await rows()[0]!.trigger('click')
    expect(selected()).toEqual([0])
  })

  it('閉じるボタン・背景・Esc で閉じ、外したら地図も片付ける。読み込みの途中に閉じたら地図を作らない', async () => {
    await mount()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
    expect(w.emitted('close')).toBeUndefined()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await find('phone-positions-close').trigger('click')
    await find('phone-positions-modal').trigger('click')
    expect(w.emitted('close')).toHaveLength(3)
    w.unmount()
    expect(h.remove).toHaveBeenCalledTimes(1)

    h.createMap.mockClear()
    let done!: (v: unknown) => void
    h.positions.mockReturnValueOnce(new Promise((r) => { done = r }))
    await mount()
    expect(find('phone-positions-empty').text()).toBe('読み込み中…')
    w.unmount()
    done({ points })
    await flushPromises()
    await vi.dynamicImportSettled()
    expect(h.createMap).not.toHaveBeenCalled()
  })
})
