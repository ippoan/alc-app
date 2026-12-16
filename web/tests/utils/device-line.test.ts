import { describe, it, expect } from 'vitest'
import { deviceSendsPunch, findDeviceLine, parseDeviceLine } from '~/utils/device-line'

// 端末の名乗りの行 (`DEVICE <kind> VER=… BOARD=… FLAVOR=…`) の parse (Refs ippoan/alc-app#403)。
// 欄は順序も有無も機種とファームの版で変わるので、欄ごとに拾う。
describe('parseDeviceLine', () => {
  it('CoreS3 の行から VER / BOARD / FLAVOR を取り出す', () => {
    expect(parseDeviceLine('DEVICE cores3 VER=0.1.0+b61b2ca BOARD=cores3 FLAVOR=cores3'))
      .toEqual({ ver: '0.1.0+b61b2ca', board: 'cores3', flavor: 'cores3' })
  })

  it('BOARD は cores3se も拾う (FLAVOR とは別の欄)', () => {
    expect(parseDeviceLine('DEVICE cores3 VER=0.1.0 BOARD=cores3se FLAVOR=cores3-wifi'))
      .toEqual({ ver: '0.1.0', board: 'cores3se', flavor: 'cores3-wifi' })
  })

  it('BOARD= の無い行は board が null', () => {
    expect(parseDeviceLine('DEVICE cores3 VER=0.1.0 FLAVOR=cores3'))
      .toEqual({ ver: '0.1.0', board: null, flavor: 'cores3' })
  })

  it('欄の順序が違っても拾う', () => {
    expect(parseDeviceLine('DEVICE cores3 FLAVOR=cores3-dev BOARD=cores3 VER=0.2.0'))
      .toEqual({ ver: '0.2.0', board: 'cores3', flavor: 'cores3-dev' })
  })

  // useSerialOta.test.ts に在った検査をここへ移した (関数ごと utils へ移したため)
  it('既存の打刻端末の行 (BOARD を持たない) は今までどおり', () => {
    expect(parseDeviceLine('DEVICE timecard VER=0.1.0+abc FLAVOR=timecard-station'))
      .toEqual({ ver: '0.1.0+abc', board: null, flavor: 'timecard-station' })
    expect(parseDeviceLine('DEVICE timecard VER=0.1.0')).toEqual({ ver: '0.1.0', board: null, flavor: null })
    expect(parseDeviceLine('DEVICE timecard XVER=1')).toEqual({ ver: null, board: null, flavor: null })
  })

  it('★ CAPS= があれば caps にカンマで分けて入れる (VEIN CANCEL を知っている機体、ippoan/alc-app-s3#396)', () => {
    expect(parseDeviceLine('DEVICE timecard VER=0.2.0 CAPS=CANCEL FLAVOR=timecard-vein'))
      .toEqual({ ver: '0.2.0', board: null, flavor: 'timecard-vein', caps: ['CANCEL'] })
    expect(parseDeviceLine('DEVICE timecard CAPS=CANCEL,FOO, VER=0.2.0').caps).toEqual(['CANCEL', 'FOO'])
  })

  it('★ CAPS= の無い行 (古いファーム) は caps の欄そのものが無い', () => {
    const parsed = parseDeviceLine('DEVICE timecard VER=0.1.0 FLAVOR=timecard-vein')
    expect('caps' in parsed).toBe(false)
    expect(parseDeviceLine('DEVICE timecard XCAPS=CANCEL')).not.toHaveProperty('caps')
  })

  it('他のトークンの一部 (XBOARD= / XVER=) は拾わず、欄が 1 つも無ければ全部 null', () => {
    expect(parseDeviceLine('DEVICE cores3 XVER=1 XBOARD=cores3 XFLAVOR=cores3'))
      .toEqual({ ver: null, board: null, flavor: null })
    expect(parseDeviceLine('DEVICE cores3')).toEqual({ ver: null, board: null, flavor: null })
  })
})

// プローブ中に溜まった行から名乗りを拾う (Refs ippoan/alc-app#425。CoreS3 と警告デバイスの deviceInfo が共用する)
describe('findDeviceLine', () => {
  it('名乗りの行が在れば、その欄を返す (ほかの行は読まない)', () => {
    expect(findDeviceLine(['EVT ALARM state=idle cause=none', 'DEVICE alarm VER=0.1.0 FLAVOR=alarm']))
      .toEqual({ ver: '0.1.0', board: null, flavor: 'alarm' })
  })

  it('★ 行の途中に連結されていても、見つけた位置から後ろだけを読む (手前の VER= を採らない)', () => {
    expect(findDeviceLine(['I (12) boot: VER=9.9.9 DEVICE cores3 VER=0.2.0 BOARD=cores3 FLAVOR=cores3']))
      .toEqual({ ver: '0.2.0', board: 'cores3', flavor: 'cores3' })
  })

  it('名乗りの行が無ければ null', () => {
    expect(findDeviceLine([])).toBeNull()
    expect(findDeviceLine(['STATUS alarm state=idle cause=none VER=0.1.0'])).toBeNull()
  })
})

// 機体が自分で打刻を送るか (Refs ippoan/alc-app#436)。分からないときは画面が書く側に倒す
describe('deviceSendsPunch', () => {
  it.each([
    ['cores3', null, true],
    ['cores3', 'cores3-wifi', true],
    ['vein-station', 'timecard', true],
    ['vein-station', 'timecard-station', false],
    ['vein-station', 'timecard-vein', false],
    ['vein-station', 'timecard-vein-gps', false],
    ['vein-station', null, false],
    ['vein-station', undefined, false],
    ['vein-station', 'timecard-next', false],
    ['bp-station', 'timecard', false],
    ['bridge', null, false],
    [undefined, null, false],
  ] as const)('%s / FLAVOR=%s → %s', (kind, flavor, expected) => {
    expect(deviceSendsPunch(kind, flavor)).toBe(expected)
  })
})
