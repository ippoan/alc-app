// VehicleDayTrack — 点呼簿の車の、その日の動態の窓 (Refs ippoan/alc-app#1214)。固定するのは:
//   1. 題は「<M/D> <車名> の動態」。渡した動態をそのまま (読み直さず) 時刻順の表に出す
//   2. 地図は位置の在る点を通った順に線でつなぐ (度分の整数を十進度に直して)
//   3. 表の状態の列は休息だけ目立つ色
//   4. 閉じるボタン・背景・Esc で閉じる
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import VehicleDayTrack from '~/components/VehicleDayTrack.vue'
import type { DtakoVehicleLog } from '~/types'

type At = { lat: number, lng: number }
const h = vi.hoisted(() => ({ load: vi.fn(), positions: vi.fn() }))
let lines: At[][] = []
let markers: At[] = []
vi.mock('~/utils/api', async o => ({ ...await o<object>(), listPhoneCallPositions: h.positions }))
vi.mock('~/utils/google-map', async () => ({ googleMapDenied: (await import('vue')).ref(false), loadGoogleMaps: h.load }))
const maps = {
  SymbolPath: { CIRCLE: 0 },
  LatLngBounds: class { extend() {} },
  Map: class { setOptions() {} fitBounds() {} panToBounds() {} },
  Polyline: class { constructor(o: { path: At[] }) { lines.push(o.path) } },
  Marker: class {
    constructor(o: { position: At }) { markers.push(o.position) }
    setOptions() {}
    addListener() {}
  },
  event: { addListenerOnce: () => {} },
}

/** 12/20 の `HH:mm` (日本時間) の点。n が 0 なら位置なし */
const log = (time: string, AllState: string, n: number): DtakoVehicleLog => ({
  VehicleCD: 3728, VehicleName: '長崎100か3728', DataDateTime: `2026-12-20T${time}:00+09:00`, AllState,
  GPSLatitude: n && 32_150_000 + n, GPSLongitude: n && 129_300_000 + n, AddressDispP: '長崎県', AddressDispC: n ? `架空町${n}` : null, Speed: n === 1 ? 42.5 : '',
})
const LOGS = [log('10:20', '休息', 2), log('10:00', '運転', 1), log('10:30', '休息', 0), log('10:40', '休憩', 3)]

describe('VehicleDayTrack', () => {
  let w: Awaited<ReturnType<typeof mountSuspended>>
  const body = new DOMWrapper(document.body)
  const find = (id: string) => body.find(`[data-testid="${id}"]`)
  const rows = () => body.findAll('[data-testid="phone-positions-row"]')

  beforeEach(() => {
    vi.resetAllMocks()
    lines = []
    markers = []
    vi.stubGlobal('google', { maps })
  })
  afterEach(() => {
    w.unmount()
    vi.unstubAllGlobals()
  })
  async function mount() {
    w = await mountSuspended(VehicleDayTrack, { props: { date: '2026-12-20', logs: LOGS } })
    await flushPromises()
  }

  it('★ 題と、時刻順の表 (住所・速度・状態)。休息だけ目立つ色', async () => {
    await mount()
    expect(find('vehicle-day-track-title').text()).toBe('12/20 長崎100か3728 の動態')
    expect(rows().map(r => r.findAll('td').map(t => t.text()))).toEqual([
      ['10:00', '長崎県 架空町 1', '43 km/h', '運転'],
      ['10:20', '長崎県 架空町 2', '0 km/h', '休息'],
      ['10:30', '長崎県', '0 km/h', '休息'],
      ['10:40', '長崎県 架空町 3', '0 km/h', '休憩'],
    ])
    expect(body.findAll('[data-testid="phone-positions-state"]').map(e => e.classes().includes('text-purple-700'))).toEqual([false, true, true, false])
    expect(h.positions).not.toHaveBeenCalled()
  })

  it('★ 位置の在る点を通った順に線でつなぐ (度分を十進度に)', async () => {
    await mount()
    const at = (n: number) => ({ lat: 32 + (150_000 + n) / 1e4 / 60, lng: 129 + (300_000 + n) / 1e4 / 60 })
    expect(markers).toEqual([at(1), at(2), at(3)])
    expect(lines).toEqual([[at(1), at(2), at(3)]])
  })

  it('閉じるボタン・背景・Esc で閉じる', async () => {
    await mount()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
    expect(w.emitted('close')).toBeUndefined()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await find('vehicle-day-track-close').trigger('click')
    await find('vehicle-day-track-modal').trigger('click')
    expect(w.emitted('close')).toHaveLength(3)
  })
})
