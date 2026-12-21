// tenko-sheet.ts — 点呼簿の車番の下に出す動態 (位置のログ) (Refs ippoan/alc-app#1214)。固定するのは:
//   1. 時刻順に並べ、同じ状態が続く区間にまとめる (区間の終わりは次の別の状態の点。最後は最後の点)
//   2. 1 行目は運行外でない最初の点〜最後の点。休息・休憩の区間は全部、時刻順に。休息だけ目立たせる
//   3. 車の CD は運行の CD が先、無ければ全車の現在地で車番が 1 台だけ一致した車
//   4. 同時に通す数を limit 本までに抑え、結果は元の順
//   5. 動態を位置の窓の点に直す (度分の整数 → 十進度)
import { describe, expect, it } from 'vitest'
import type { DtakoOperation, DtakoVehicleLog } from '~/types'
import { dtakoDegrees, mapLimit, vehicleCdOf, vehicleLogPoints, vehicleStateLines, vehicleStateRuns } from '~/utils/tenko-sheet'

/** 12/20 の `HH:mm` (日本時間) の点 */
const log = (time: string, AllState: string): DtakoVehicleLog => ({
  VehicleCD: 3728, VehicleName: '長崎100か3728', DataDateTime: `2026-12-20T${time}:00+09:00`, AllState, GPSLatitude: 0, GPSLongitude: 0, AddressDispP: null, AddressDispC: null, Speed: '',
})
const op = (vehicle_cd: string | null | undefined): DtakoOperation => ({ unko_no: 'u', crew_role: 1, driver_id: null, driver_name: null, vehicle_name: '長崎100か3728', vehicle_cd, departure_at: null, return_at: null, total_distance: null })

describe('vehicleStateRuns', () => {
  it('★ 時刻順に並べ、同じ状態が続く区間にまとめる。区間の終わりは次の別の状態の点、最後は最後の点', () => {
    const logs = [log('10:20', '運転'), log('10:00', '運行外'), log('10:10', '運転'), log('10:30', '休息'), log('10:40', '休息'), log('10:50', '休息'), log('11:00', '運転')]
    expect(vehicleStateRuns(logs).map(r => [r.state, r.from.slice(11, 16), r.to.slice(11, 16)])).toEqual([
      ['運行外', '10:00', '10:10'],
      ['運転', '10:10', '10:30'],
      ['休息', '10:30', '11:00'],
      ['運転', '11:00', '11:00'],
    ])
  })
  it('空なら空', () => {
    expect(vehicleStateRuns([])).toEqual([])
  })
})

describe('vehicleStateLines', () => {
  it('★ 1 行目に動態で取れている範囲、続けて休息 (目立たせる)・休憩の区間を全部、時刻順に', () => {
    const logs = [
      log('05:00', '運行外'), log('06:10', '運転'), log('08:00', '休憩'), log('08:10', '休憩'), log('08:20', '運転'),
      log('12:00', '休息'), log('12:10', '休息'), log('20:00', '積み'), log('20:10', '休憩'), log('20:20', '降し'), log('21:00', '運行外'),
    ]
    expect(vehicleStateLines(logs)).toEqual([
      { text: '動態 06:10〜20:20', kind: 'span' },
      { text: '休憩 08:00〜08:20', kind: 'break' },
      { text: '休息 12:00〜20:00', kind: 'rest' },
      { text: '休憩 20:10〜20:20', kind: 'break' },
    ])
  })
  it('★ 運行終了・運行開始の点も 1 点ずつ、休憩・休息と混ぜて時刻順に (続いた運行終了は最初の 1 点だけ)', () => {
    const logs = [
      log('09:45', '運転'), log('16:09', '休憩'), log('16:14', '運転'), log('17:18', '運行終了'), log('17:19', '運行終了'), log('18:50', '運行開始'),
      log('19:00', '運転'), log('19:58', '休息'), log('22:35', '運転'), log('22:48', '休息'), log('23:58', '休息'),
    ]
    expect(vehicleStateLines(logs)).toEqual([
      { text: '動態 09:45〜23:58', kind: 'span' },
      { text: '休憩 16:09〜16:14', kind: 'break' },
      { text: '運行終了 17:18', kind: 'end' },
      { text: '運行開始 18:50', kind: 'start' },
      { text: '休息 19:58〜22:35', kind: 'rest' },
      { text: '休息 22:48〜23:58', kind: 'rest' },
    ])
  })
  it('同じ時刻なら 運行終了 → 運行開始 → 休憩・休息 の順 (時刻順に並べ替える)', () => {
    const at = (state: string) => ({ ...log('10:00', state), DataDateTime: '2026-12-20T10:00:00+09:00' })
    // 休憩 → 運行開始 → 運行終了 の順で入った同じ時刻の点
    expect(vehicleStateLines([at('休憩'), at('運行開始'), at('運行終了'), log('11:00', '運転')]).map(l => l.kind)).toEqual(['span', 'end', 'start', 'break'])
  })
  it('運行外しか無ければ何も出さない。空も同じ', () => {
    expect(vehicleStateLines([log('01:00', '運行外'), log('02:00', '運行外')])).toEqual([])
    expect(vehicleStateLines([])).toEqual([])
  })
  it('DataDateTime は本物の時刻 (+09:00) のまま日本時間で出し、9 時間の直しはしない', () => {
    expect(vehicleStateLines([{ ...log('00:00', '休息'), DataDateTime: '2026-12-19T15:30:00Z' }, log('01:00', '運転')])).toEqual([
      { text: '動態 00:30〜01:00', kind: 'span' },
      { text: '休息 00:30〜01:00', kind: 'rest' },
    ])
  })
})

describe('vehicleCdOf', () => {
  const current = [
    { VehicleCD: 3728, VehicleName: '長崎100か3728' },
    { VehicleCD: 13181, VehicleName: '佐賀800か3181' },
    { VehicleCD: 21, VehicleName: '長崎100か21' }, { VehicleCD: 1021, VehicleName: '福岡100か21' },
  ]
  it('★ その日の運行の CD があればそれ (補助番号つきの車でも。全車の現在地は見ない)', () => {
    expect(vehicleCdOf([op(null), op('13181')], '3181', [])).toBe('13181')
  })
  it('★ 運行が無い・CD が無ければ、全車の現在地で車番が 1 台だけ一致した車の CD', () => {
    expect(vehicleCdOf(undefined, '3728', current)).toBe('3728')
    expect(vehicleCdOf([op(undefined)], '3181', current)).toBe('13181')
  })
  it('一致が 0 台・2 台以上なら決めない', () => {
    expect(vehicleCdOf(undefined, '9999', current)).toBeNull()
    expect(vehicleCdOf(undefined, '21', current)).toBeNull()
  })
})

describe('mapLimit', () => {
  it('★ 同時に limit 本までしか通さず、結果は元の順', async () => {
    let running = 0
    let peak = 0
    const out = await mapLimit([1, 2, 3, 4, 5, 6, 7], 4, async (n) => {
      running++
      peak = Math.max(peak, running)
      await new Promise(resolve => setTimeout(resolve, (8 - n) * 2))
      running--
      return n * 10
    })
    expect(out).toEqual([10, 20, 30, 40, 50, 60, 70])
    expect(peak).toBe(4)
  })
  it('空なら空', async () => {
    expect(await mapLimit([], 4, async () => 1)).toEqual([])
  })
})

describe('dtakoDegrees・vehicleLogPoints', () => {
  it('★ 度分の整数を十進度に。0 は位置なし', () => {
    expect(dtakoDegrees(32_156_675)).toBeCloseTo(32 + 15.6675 / 60, 10)
    expect(dtakoDegrees(0)).toBeNull()
  })
  it('★ 動態を時刻順の点に (住所はつなぐ・速度の空は 0・状態の空は null)', () => {
    const full = (time: string, extra: Partial<DtakoVehicleLog>): DtakoVehicleLog => ({ ...log(time, '休息'), GPSLatitude: 0, GPSLongitude: 0, AddressDispP: null, AddressDispC: null, Speed: '', ...extra })
    expect(vehicleLogPoints([
      full('10:10', { AllState: '' }),
      full('10:00', { GPSLatitude: 32_000_000, GPSLongitude: 129_300_000, AddressDispP: '長崎県', AddressDispC: '架空町', Speed: 42.5 }),
    ])).toEqual([
      { at: '2026-12-20T10:00:00+09:00', latitude: 32, longitude: 129.5, address: '長崎県架空町', speed: 42.5, state: '休息', vehicle_name: '長崎100か3728' },
      { at: '2026-12-20T10:10:00+09:00', latitude: null, longitude: null, address: null, speed: 0, state: null, vehicle_name: '長崎100か3728' },
    ])
  })
})
