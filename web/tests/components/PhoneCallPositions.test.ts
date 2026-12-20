import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { nextTick } from 'vue'
import { DOMWrapper, flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import PhoneCallPositions from '~/components/PhoneCallPositions.vue'
import type { PhoneCall, PhoneCallPoint } from '~/types'
import { googleMapDenied } from '~/utils/google-map'

type At = { lat: number, lng: number }
interface FakeMarker { position: At, zIndex: number, icon: { strokeWeight: number, fillColor: string }, click: () => void }
const h = vi.hoisted(() => ({
  positions: vi.fn(), load: vi.fn(), createMap: vi.fn(), setOptions: vi.fn(), fitBounds: vi.fn(), panToBounds: vi.fn(),
}))
let lines: At[][] = []
let markers: FakeMarker[] = []
let idle: () => void
vi.mock('~/utils/api', async importOriginal => ({ ...await importOriginal<object>(), listPhoneCallPositions: h.positions }))
vi.mock('~/utils/google-map', async () => ({ googleMapDenied: (await import('vue')).ref(false), loadGoogleMaps: h.load }))
/** 地図の部品の代わり。`google.maps` のうち画面が使うものだけ */
const maps = {
  SymbolPath: { CIRCLE: 0 },
  LatLngBounds: class {
    points: At[]
    constructor(at?: At) { this.points = at ? [at] : [] }
    extend(at: At) { this.points.push(at) }
  },
  Map: class {
    constructor(...args: unknown[]) { h.createMap(...args) }
    setOptions = h.setOptions
    fitBounds = h.fitBounds
    panToBounds = h.panToBounds
  },
  Polyline: class { constructor(o: { path: At[] }) { lines.push(o.path) } },
  Marker: class {
    constructor(options: FakeMarker) { Object.assign(this, options); markers.push(this as unknown as FakeMarker) }
    setOptions(o: object) { Object.assign(this, o) }
    addListener(_: string, click: () => void) { Object.assign(this, { click }) }
  },
  event: { addListenerOnce: (_: unknown, _name: string, fn: () => void) => { idle = fn } },
}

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
  const big = () => markers.flatMap((m, i) => m.icon.strokeWeight === 3 ? [i] : [])

  beforeEach(() => {
    vi.resetAllMocks()
    lines = []
    markers = []
    googleMapDenied.value = false
    vi.stubGlobal('google', { maps })
    h.positions.mockResolvedValue({ points })
  })
  afterEach(() => {
    w.unmount()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
  async function mount() {
    w = await mountSuspended(PhoneCallPositions, { props: { call } })
    await flushPromises()
  }

  it('★ 表に時刻 (日本時間)・住所・速度・状態を出し、電話の時刻に一番近い行を目立たせる。位置の無い行も出す', async () => {
    await mount()
    expect(h.positions).toHaveBeenCalledWith('c1')
    expect(find('phone-positions-title').text()).toBe('12/20 16:03:36 の電話の前後 1 時間 架空 太郎 架空 1 → 架空 2')
    const cells = rows().map(r => r.findAll('td').map(t => t.text()))
    expect(cells[0]).toEqual(['15:30', '架空市1', '40 km/h', '走行'])
    // 住所の下に場所の名前
    expect(rows()[1]!.findAll('td')[1]!.findAll('span.w-fit').map(l => l.text())).toEqual(['長崎県 佐世保市 架空町', '架空市場'])
    // ここは幅があるので切らない
    expect(find('address-place').classes()).not.toContain('truncate')
    expect(cells[2]).toEqual(['16:03電話とほぼ同じ時刻 (1 分以内)', '架空市3', '0 km/h', '停車'])
    expect(cells[3]).toEqual(['16:10', '位置なし', '', ''])
    expect(cells[4]![1]).toBe('')
    expect(rows().filter(r => r.text().includes('電話'))).toHaveLength(1)
    expect(find('phone-positions-note').text()).toContain('電話の瞬間の位置ではありません')
  })

  it('★ 電話の実際の時刻の行を、時刻の順の位置に 1 行はさむ', async () => {
    const order = () => body.findAll('tbody tr:not([data-testid="phone-positions-gap"])').map(r => r.find('td').text())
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

  it.each([
    ['前だけ無い', ['16:08:00', '16:18:00'], '18:00:00', ['15:03〜16:03 記録なし', '16:03:36 電話', '16:08', '16:18']],
    ['後だけ無い', ['15:49:00', '15:59:00'], '17:03:36', ['15:49', '15:59', '16:03:36 電話', '16:03〜17:03 記録なし']],
    ['後だけ無く、電話からまだ 1 時間たっていない', ['15:49:00', '15:59:00'], '17:03:35', ['15:49', '15:59', '16:03:36 電話', '16:03〜17:03 まだ記録なし']],
    ['前後とも在る', ['15:59:00', '16:08:00'], '16:30:00', ['15:59', '16:03:36 電話', '16:08']],
  ])('★ 電話の前後 1 時間の片側に記録が無ければ、その側に「記録なし」の行を出す (%s)', async (_name, times, now, expected) => {
    vi.useFakeTimers({ now: new Date(`2026-12-20T${now}+09:00`), toFake: ['Date'] })
    h.positions.mockResolvedValueOnce({ points: times.map((t, i) => point(t, i + 1)) })
    await mount()
    expect(body.findAll('tbody tr').map(r => r.find('td').text().replace(/電話[のと].*/, ''))).toEqual(expected)
    // 「記録なし」を押しても何も選ばれず、記録の番目もずれない
    if (find('phone-positions-gap').exists()) await find('phone-positions-gap').trigger('click')
    expect(selected()).toEqual([])
    const scroll = vi.spyOn(rows()[1]!.element, 'scrollIntoView')
    await rows()[1]!.trigger('click')
    expect([selected(), big()]).toEqual([[1], [1]])
    expect(scroll).toHaveBeenCalledTimes(1)
  })

  it('★ 地図に位置の無い点は出さず、車両が替わったら線を切り、電話に一番近い点を目立たせて一番上に置く', async () => {
    await mount()
    const at = (n: number) => ({ lat: 32 + n / 10, lng: 130 + n / 10 })
    expect(markers.map(m => m.position)).toEqual([1, 2, 3, 4, 5].map(at))
    expect(lines).toEqual([[at(1), at(2), at(3)], [at(4), at(5)]])
    expect(Math.max(...markers.map(m => m.zIndex))).toBe(markers[2]!.zIndex)
    expect(markers[2]!.icon.fillColor).not.toBe(markers[0]!.icon.fillColor)
  })

  it('★ 全部の点が入る範囲で開き、寄りすぎない。開いた後は手でもっと寄れる', async () => {
    await mount()
    expect(h.fitBounds).toHaveBeenCalledWith({ points: markers.map(m => m.position) }, 30)
    expect(h.createMap).toHaveBeenCalledWith(find('phone-positions-map').element, expect.objectContaining({ maxZoom: 16 }))
    idle()
    expect(h.setOptions).toHaveBeenCalledWith({ maxZoom: 18 })
  })

  it('★ 行を押すと地図の点が、点を押すと表の行が選ばれる。位置の無い行は表だけ', async () => {
    await mount()
    await rows()[1]!.trigger('click')
    expect([selected(), big()]).toEqual([[1], [1]])
    expect(h.panToBounds).toHaveBeenCalledWith({ points: [markers[1]!.position] }, 30)
    markers[3]!.click()
    await nextTick()
    expect([selected(), big()]).toEqual([[4], [3]])
    await rows()[3]!.trigger('click')
    expect([selected(), big()]).toEqual([[3], []])
    expect(h.panToBounds).toHaveBeenCalledTimes(2)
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
    expect(h.load).not.toHaveBeenCalled()
  })

  it('★ 読めなければ理由を出す。地図だけ出せないときは、表は出す', async () => {
    h.positions.mockRejectedValueOnce(new Error('offline'))
    await mount()
    expect(find('phone-positions-error').text()).toContain('位置を読めませんでした: offline')
    w.unmount()
    h.load.mockRejectedValueOnce(new Error('x'))
    await mount()
    expect(find('phone-positions-map-error').text()).toContain('地図を出せませんでした: x')
    expect(rows()).toHaveLength(6)
    await rows()[0]!.trigger('click')
    expect(selected()).toEqual([0])
  })

  it('★ Google に鍵を断られたら (例外にならない)、地図の代わりに知らせ、表は使える。開き直しても同じ', async () => {
    await mount()
    expect(find('phone-positions-map').exists()).toBe(true)
    googleMapDenied.value = true
    await nextTick()
    expect(find('phone-positions-map-error').text()).toContain('地図を出せませんでした')
    expect(find('phone-positions-map').exists()).toBe(false)
    await rows()[1]!.trigger('click')
    expect(selected()).toEqual([1])
    w.unmount()
    h.createMap.mockClear()
    await mount()
    expect(find('phone-positions-map-error').exists()).toBe(true)
    expect(rows()).toHaveLength(6)
    expect(h.createMap).not.toHaveBeenCalled()
  })

  it('★ A でも閉じる。押しっぱなし・Ctrl などと一緒・開くのに使われた A では閉じない', async () => {
    await mount()
    const press = (init: KeyboardEventInit, used = false) => {
      const e = new KeyboardEvent('keydown', { code: 'KeyA', cancelable: true, ...init })
      if (used) e.preventDefault()
      document.dispatchEvent(e)
    }
    for (const init of [{ repeat: true }, { ctrlKey: true }, { altKey: true }, { metaKey: true }]) press(init)
    press({}, true)
    expect(w.emitted('close')).toBeUndefined()
    press({ key: 'Process' })
    expect(w.emitted('close')).toHaveLength(1)
  })

  it('閉じるボタン・背景・Esc で閉じる。読み込みの途中に閉じたら地図を作らない', async () => {
    await mount()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
    expect(w.emitted('close')).toBeUndefined()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await find('phone-positions-close').trigger('click')
    await find('phone-positions-modal').trigger('click')
    expect(w.emitted('close')).toHaveLength(3)
    w.unmount()

    h.createMap.mockClear()
    let done!: (v?: unknown) => void
    h.positions.mockReturnValueOnce(new Promise((r) => { done = r }))
    await mount()
    expect(find('phone-positions-empty').text()).toBe('読み込み中…')
    w.unmount()
    done({ points })
    await flushPromises()
    h.load.mockReturnValueOnce(new Promise((r) => { done = r }))
    await mount()
    w.unmount()
    done()
    await flushPromises()
    expect(h.createMap).not.toHaveBeenCalled()
  })
})
