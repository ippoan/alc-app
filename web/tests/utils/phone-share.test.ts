import { describe, it, expect } from 'vitest'
import { CAMERA_STEP, PHONE_STEPS, PHONE_WIFI_KEY, SAFETY_MANAGER_PACKAGE, amStartError, findSyncButton, lastSyncedAt, loadPhoneWifi, phoneDeviceKey, phoneEventText, phoneNumberDigits, phoneShotName, parseLauncherComponent, parsePhoneStatus, parseSimNumber, phoneShareErrorText, savePhoneWifi, toPhonePoint, wifiQrText } from '~/utils/phone-share'

describe('phone-share', () => {
  it('Wi-Fi の QR は記号を逃がし、パスワードが空なら暗号なしにする', () => {
    expect(wifiQrText('a;b', 'p\\,:"x')).toBe('WIFI:T:WPA;S:a\\;b;P:p\\\\\\,\\:\\"x;;')
    expect(wifiQrText('guest', '')).toBe('WIFI:T:nopass;S:guest;;')
  })

  it('記録の言葉・電話番号・見分けの値・スクショの名前', async () => {
    const e = { before_value: '9.18.0.21', after_value: '10.6.0.6', detail: null }
    expect(phoneEventText({ ...e, kind: 'manager_updated' })).toBe('管理ツールを更新: 9.18.0.21 → 10.6.0.6')
    expect(phoneEventText({ kind: 'memo', before_value: null, after_value: null, detail: '画面割れ' })).toBe('メモ: 画面割れ')
    expect(phoneNumberDigits('090-0000 0000')).toBe('09000000000')
    expect(phoneNumberDigits('12')).toBeNull()
    const key = await phoneDeviceKey('ABC123')
    expect(key).toMatch(/^[0-9a-f]{64}$/)
    expect(await phoneDeviceKey('ABC124')).not.toBe(key)
    expect(phoneShotName('SHV43', new Date(2026, 11, 23, 14, 5, 9))).toBe('スマホ_SHV43_20261223-140509.png')
  })

  it('★ 電話番号は、いま差さっている SIM のものだけを読む。読めなければ null', () => {
    expect(parseSimNumber('Row: 0 number=09000000001, sim_id=-1\nRow: 1 number=+819000000002, sim_id=0\n')).toBe('09000000002')
    expect(parseSimNumber('Row: 0 number=, sim_id=0\nRow: 1 number=090-0000-0003, sim_id=1')).toBe('09000000003')
    for (const out of ['', 'No result found.', 'Row: 0 number=NULL, sim_id=0', 'Error while accessing provider:telephony']) expect(parseSimNumber(out)).toBeNull()
  })

  it('Wi-Fi はこの PC にだけ覚え、消せる。壊れた値は無いのと同じ', () => {
    savePhoneWifi({ ssid: 'office', password: 'pw' })
    expect(loadPhoneWifi()).toEqual({ ssid: 'office', password: 'pw' })
    savePhoneWifi(null)
    expect(loadPhoneWifi()).toBeNull()
    localStorage.setItem(PHONE_WIFI_KEY, '{')
    expect(loadPhoneWifi()).toBeNull()
    localStorage.removeItem(PHONE_WIFI_KEY)
  })

  it('★ 手順のボタンは画面を開くだけで、消す・入れる・初期化する命令を持たない', () => {
    for (const s of [...PHONE_STEPS, CAMERA_STEP]) {
      if (!s.command) {
        expect(s.launch).toBe(SAFETY_MANAGER_PACKAGE)
        continue
      }
      expect(s.command.slice(0, 2)).toEqual(['am', 'start'])
      expect(s.command.join(' ')).not.toMatch(/uninstall|clear|install|wipe|MASTER_CLEAR|FACTORY_RESET|[;&|`$]/)
    }
  })

  it('アプリの最初の画面の名前だけを拾い、ほかの文字が混ざれば捨てる', () => {
    const p = SAFETY_MANAGER_PACKAGE
    expect(parseLauncherComponent(`priority=0 preferredOrder=0\n${p}/jp.co.optim.Main$A\n`, p)).toBe(`${p}/jp.co.optim.Main$A`)
    expect(parseLauncherComponent('No activity found', p)).toBeNull()
    expect(parseLauncherComponent(`${p}/x;reboot`, p)).toBeNull()
  })

  it('★ 「同期」がちょうど 1 つあるときだけ押す位置を返す', () => {
    const node = (text: string, bounds: string, pkg = SAFETY_MANAGER_PACKAGE) => `<node index="0" text="${text}" package="${pkg}" content-desc="" bounds="${bounds}" />`
    const screen = node('同期', '[557,442][1035,614]') + node('ライセンス解除', '[45,1400][557,1572]') + node('端末初期化', '[557,1400][1035,1572]')
      + node('v.10.6.0.6(Store)&#10;2026/12/23 12:59:26に同期&#10;デバイスオーナー', '[0,1773][526,1899]')
    expect(findSyncButton(screen)).toEqual({ x: 796, y: 528 })
    expect(lastSyncedAt(screen)).toBe('2026/12/23 12:59:26')
    expect(findSyncButton(screen + node('同期', '[0,0][10,10]'))).toBeNull()
    expect(findSyncButton(node('同期', '[0,0][10,10]', 'com.example'))).toBeNull()
    expect(findSyncButton('')).toBeNull()
    expect(lastSyncedAt('')).toBe('')
  })

  it('am start の失敗の行を拾う', () => {
    expect(amStartError('Starting: Intent { }\nError: Activity not started')).toBe('Error: Activity not started')
    expect(amStartError('Starting: Intent { }')).toBeNull()
  })

  it('携帯の状態を読む', () => {
    const network = 'NetworkAgentInfo{ ni{[type: WIFI[], state: CONNECTED/CONNECTED'
    expect(parsePhoneStatus({
      manager: '    versionName=10.6.0.6\n',
      role: `name=android.app.role.CALL_REDIRECTION\n        holders=${SAFETY_MANAGER_PACKAGE}\n      }`,
      network,
      location: '3\n',
    })).toEqual({ managerVersion: '10.6.0.6', redirectSet: true, wifiConnected: true, location: 'denied' })
    // 通話転送が空のとき、次の役割 (ブラウザー) の持ち主を拾わない
    expect(parsePhoneStatus({
      manager: '',
      role: `name=android.app.role.CALL_REDIRECTION\n      }\n      {\n        name=android.app.role.BROWSER\n        holders=${SAFETY_MANAGER_PACKAGE}`,
      network: 'ni{[type: MOBILE[LTE], state: CONNECTED',
      location: '3\n',
    })).toEqual({ managerVersion: '', redirectSet: false, wifiConnected: false, location: 'denied' })
  })

  it('★ 管理ツールが位置を取れるかを、本体のスイッチと許可の両方から決める', () => {
    const at = (fine: boolean, background: boolean | null, mode = '3\n') => parsePhoneStatus({
      manager: `android.permission.ACCESS_FINE_LOCATION: granted=${fine}, flags=[ ]\n${background === null ? '' : `android.permission.ACCESS_BACKGROUND_LOCATION: granted=${background}, flags=[ ]`}`,
      role: '', network: '', location: mode,
    }).location
    expect(at(true, true)).toBe('always')
    expect(at(true, null)).toBe('always')
    expect(at(true, false)).toBe('foreground')
    expect(at(false, false)).toBe('denied')
    expect(at(true, true, '0\n')).toBe('off')
  })

  it('映像の上の位置を携帯の位置にし、外は端に寄せる', () => {
    const rect = { left: 10, top: 20, width: 100, height: 200 }
    const video = { width: 640, height: 1280 }
    expect(toPhonePoint({ x: 60, y: 120 }, rect, video)).toEqual({ x: 320, y: 640 })
    expect(toPhonePoint({ x: 0, y: 999 }, rect, video)).toEqual({ x: 0, y: 1279 })
  })

  it('つながらない理由を言葉にする', () => {
    expect(phoneShareErrorText(new Error('The device is already in used by another program'))).toContain('ほかのソフト')
    expect(phoneShareErrorText(new DOMException('Access denied.', 'SecurityError'))).toContain('ドライバー')
    expect(phoneShareErrorText(new DOMException('x', 'NetworkError'))).toContain('差し直して')
    expect(phoneShareErrorText('なぞ')).toContain('なぞ')
  })
})
