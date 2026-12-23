import type { ApiCompanyPhoneEvent } from '~/utils/api'

/**
 * 会社の携帯を USB でつなぎ、画面を映して操作する「スマホの画面を共有」の決まりごと (通信は `usePhoneShare`)。
 *
 * 携帯へ送る adb の命令は**この表にあるものだけ**。画面から自由な命令は送らせない。
 * 「画面を開く」までで、更新などの確定は映っている画面を人が見て押す。例外は管理ツールの「同期」だけで、
 * 画面の文字を読んで「同期」の位置を探して押す (`findSyncButton`)。同じ画面に「端末初期化」「ライセンス解除」が
 * 並んでいるため、位置の決め打ちでは押さない。
 */

/** 会社の携帯の管理ツール (KDDI Safety Manager) */
export const SAFETY_MANAGER_PACKAGE = 'jp.co.optim.bizagent.smsm.store'

/** 携帯の中で動かす scrcpy の部品 (Genymobile/scrcpy v3.3.3、Apache-2.0)。`@yume-chan/scrcpy` の Latest と版を合わせる */
export const SCRCPY_SERVER_URL = '/scrcpy/scrcpy-server-v3.3.3.bin'

export interface PhoneStep {
  id: string
  label: string
  /** 押した後に、映っている画面ですること */
  hint: string
  /** 画面を開く命令。アプリの最初の画面を開くときは無しにして `launch` を使う */
  command?: readonly string[]
  /** このアプリの最初の画面を開く (画面の名前は携帯に聞く) */
  launch?: string
}

export const PHONE_STEPS: readonly PhoneStep[] = [
  {
    id: 'update',
    label: '管理ツールの更新',
    hint: 'Play ストアが開きます。「更新」が出ていれば押します。「開く」なら最新です',
    command: ['am', 'start', '-a', 'android.intent.action.VIEW', '-d', `market://details?id=${SAFETY_MANAGER_PACKAGE}`, 'com.android.vending'],
  },
  {
    id: 'redirect',
    label: '通話転送の設定',
    hint: '「通話転送アプリ」を押し、「KDDI Safety Manager」を選びます',
    command: ['am', 'start', '-a', 'android.settings.MANAGE_DEFAULT_APPS_SETTINGS'],
  },
  {
    id: 'location',
    label: '位置情報の許可',
    hint: '「位置情報」を押し、「常に許可」を選びます。終わったら「管理ツールを同期」を押します',
    command: ['am', 'start', '-a', 'android.intent.action.MANAGE_APP_PERMISSIONS', '--es', 'android.intent.extra.PACKAGE_NAME', SAFETY_MANAGER_PACKAGE],
  },
  {
    id: 'sync',
    label: '管理ツールを同期',
    hint: '同期しています... (携帯には触らないでください)',
    launch: SAFETY_MANAGER_PACKAGE,
  },
]

/** 鍵が渡ってから携帯をつなぐまでの手順。キオスクと、待っている管理者の画面の両方に出す */
export const PHONE_GUIDE: readonly { title: string, lines: readonly string[] }[] = [
  { title: '指静脈の機体の USB を抜く', lines: ['終わったら、元の口に差し直してください'] },
  { title: '空いた口に携帯を差す', lines: ['データ通信できる USB ケーブルを使います (充電専用では映りません)'] },
  {
    title: '携帯の USB デバッグをオンにする',
    lines: [
      '設定 → システム → 端末情報 →「ビルド番号」を 7 回押す',
      '設定 → システム → 開発者向けオプション →「USB デバッグ」をオンにする',
      '前に済ませた携帯でも、終わるときにオフにしているので、もう一度オンにします',
    ],
  },
  {
    title: '「携帯につなぐ」を押す',
    lines: ['出てきた窓で携帯を選んで「接続」を押す', '携帯に「USB デバッグを許可しますか？」が出たら「許可」を押す'],
  },
]

/** カメラを開く (手順とは別のボタン) */
export const CAMERA_STEP: PhoneStep = {
  id: 'camera',
  label: 'カメラ',
  hint: 'カメラが開きます',
  command: ['am', 'start', '-a', 'android.media.action.STILL_IMAGE_CAMERA'],
}

/** アプリの最初の画面の名前を携帯に聞く命令 */
export function resolveLauncherCommand(pkg: string): string[] {
  return ['cmd', 'package', 'resolve-activity', '--brief', '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.LAUNCHER', pkg]
}

/** 答えの中の `<package>/<画面>`。無ければ null */
export function parseLauncherComponent(out: string, pkg: string): string | null {
  return out.split(/\s+/).find(w => w.startsWith(`${pkg}/`) && /^[\w.]+\/[\w.$]+$/.test(w)) ?? null
}

/** `am start` の答えに失敗が書いてあればその行 */
export function amStartError(out: string): string | null {
  return out.split('\n').find(l => /^\s*(Error|Exception|Security exception)/i.test(l))?.trim() ?? null
}

/** 携帯の画面の部品の一覧 (XML) を読む命令 */
export const DUMP_SCREEN = ['uiautomator dump /data/local/tmp/alc-ui.xml >/dev/null 2>&1; cat /data/local/tmp/alc-ui.xml; rm -f /data/local/tmp/alc-ui.xml'] as const

/** 管理ツールの画面の「同期」の真ん中。ちょうど 1 つ見つかったときだけ返す */
export function findSyncButton(xml: string): { x: number, y: number } | null {
  const attr = (node: string, name: string) => node.match(new RegExp(` ${name}="([^"]*)"`))?.[1] ?? ''
  const bounds = new Set((xml.match(/<node [^>]*>/g) ?? [])
    .filter(n => attr(n, 'package') === SAFETY_MANAGER_PACKAGE && [attr(n, 'text'), attr(n, 'content-desc')].includes('同期'))
    .map(n => attr(n, 'bounds')))
  const m = bounds.size === 1 ? [...bounds][0]!.match(/^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/) : null
  if (!m) return null
  const [l, t, r, b] = m.slice(1).map(Number) as [number, number, number, number]
  return { x: Math.round((l + r) / 2), y: Math.round((t + b) / 2) }
}

/** 管理ツールの画面の下に出る、最後に同期した日時 */
export function lastSyncedAt(xml: string): string {
  return xml.match(/(\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2})に同期/)?.[1] ?? ''
}

/** Wi-Fi の QR の読み取り画面を開く (Android 10 以上) */
export const OPEN_WIFI_QR_SCANNER = ['am', 'start', '-a', 'android.settings.WIFI_DPP_ENROLLEE_QR_CODE_SCANNER'] as const

/** 画面をつける (ロックは本人が外す) */
export const WAKE_SCREEN = ['input', 'keyevent', '224'] as const

/** USB デバッグをオフにする。通った瞬間に接続が切れる */
export const DISABLE_USB_DEBUGGING = ['settings', 'put', 'global', 'adb_enabled', '0'] as const

/** Wi-Fi の QR の中身。`\ ; , : "` は `\` を付ける。パスワードが空なら暗号なし */
export function wifiQrText(ssid: string, password: string): string {
  const esc = (s: string) => s.replace(/[\\;,:"]/g, c => `\\${c}`)
  return password ? `WIFI:T:WPA;S:${esc(ssid)};P:${esc(password)};;` : `WIFI:T:nopass;S:${esc(ssid)};;`
}

/**
 * このキオスクの Wi-Fi (localStorage)。同じ営業所の携帯に何度も入れるので、この PC にだけ覚えておく
 * (サーバーにもログにも送らない)。この PC の Chrome の開発者ツールを開ける人には読める
 */
export const PHONE_WIFI_KEY = 'alc-phone-wifi'

export interface PhoneWifi { ssid: string, password: string }

export function loadPhoneWifi(): PhoneWifi | null {
  try {
    const v = JSON.parse(localStorage.getItem(PHONE_WIFI_KEY) ?? 'null')
    return typeof v?.ssid === 'string' && typeof v?.password === 'string' ? { ssid: v.ssid, password: v.password } : null
  }
  catch {
    return null
  }
}

/** null なら消す */
export function savePhoneWifi(wifi: PhoneWifi | null): void {
  if (wifi) localStorage.setItem(PHONE_WIFI_KEY, JSON.stringify(wifi))
  else localStorage.removeItem(PHONE_WIFI_KEY)
}

export interface PhoneStatus {
  /** 管理ツールの版。入っていなければ空 */
  managerVersion: string
  /** 通話転送アプリが管理ツールか */
  redirectSet: boolean
  wifiConnected: boolean
  location: PhoneLocation
}

/** 管理ツールが位置を取れるか。always 以外は、持っている人が設定で変えたか、まだ設定していない */
export type PhoneLocation = 'always' | 'foreground' | 'denied' | 'off'

export const PHONE_LOCATION_TEXT: Readonly<Record<PhoneLocation, string>> = {
  always: '常に許可',
  foreground: 'アプリを開いている間だけ',
  denied: '許可されていません',
  off: '携帯の位置情報がオフ',
}

/** 記録の 1 行を読める言葉にする */
export function phoneEventText(e: Pick<ApiCompanyPhoneEvent, 'kind' | 'before_value' | 'after_value' | 'detail'>): string {
  const change = `${e.before_value || 'なし'} → ${e.after_value || 'なし'}`
  switch (e.kind) {
    case 'connected': return 'つないだ'
    case 'os_updated': return `本体を更新: ${change}`
    case 'manager_updated': return `管理ツールを更新: ${change}`
    case 'redirect_set': return '通話転送を設定'
    case 'wifi_connected': return 'Wi-Fi につながった'
    case 'synced': return `管理ツールを同期${e.detail ? ` (${e.detail})` : ''}`
    case 'debugging_off': return 'USB デバッグをオフにして終了'
    case 'memo': return `メモ: ${e.detail ?? ''}`
  }
}

/** 電話番号の入力を数字だけにする。番号の形でなければ null */
export function phoneNumberDigits(text: string): string | null {
  const digits = text.replace(/[\s-]/g, '')
  return /^\d{10,15}$/.test(digits) ? digits : null
}

/** 携帯に入っている SIM の電話番号を読む命令。番号と差し込み口だけを読み、ほかの番号 (IMEI・ICCID など) は取らない */
export const READ_SIM_NUMBER = ['content', 'query', '--uri', 'content://telephony/siminfo', '--projection', 'number:sim_id'] as const

/** いま差さっている SIM (差し込み口が 0 以上) の番号。前に差していた SIM は使わない。読めなければ null */
export function parseSimNumber(out: string): string | null {
  for (const m of out.matchAll(/number=([^,\n]*), sim_id=(\d+)/g)) {
    const digits = phoneNumberDigits(m[1]!.replace(/^\+81/, '0'))
    if (digits) return digits
  }
  return null
}

/** 製造番号を、同じ携帯かの見分けにだけ使う値にする (番号そのものは送らない) */
export async function phoneDeviceKey(serial: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`alc-company-phone:${serial}`))
  return [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, '0')).join('')
}

/** ファイル名に入れる日時 (例 `20261223-140509`) */
export function formatShotTime(at: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${at.getFullYear()}${p(at.getMonth() + 1)}${p(at.getDate())}-${p(at.getHours())}${p(at.getMinutes())}${p(at.getSeconds())}`
}

/** スクショのファイル名 (例 `スマホ_SHV43_20261223-140509.png`) */
export function phoneShotName(model: string, at: Date): string {
  return `スマホ_${model.replace(/[^\w-]/g, '') || '不明'}_${formatShotTime(at)}.png`
}

/** 携帯の状態を読む命令 (読むだけ) と、その答えの読み方 */
export const PHONE_STATUS_COMMANDS = {
  manager: ['dumpsys', 'package', SAFETY_MANAGER_PACKAGE],
  role: ['dumpsys', 'role'],
  network: ['dumpsys', 'connectivity'],
  location: ['settings', 'get', 'secure', 'location_mode'],
} as const

export function parsePhoneStatus(out: { manager: string, role: string, network: string, location: string }): PhoneStatus {
  const role = out.role.match(/name=android\.app\.role\.CALL_REDIRECTION\s*(?:holders=(\S+))?/)
  return {
    managerVersion: out.manager.match(/versionName=(\S+)/)?.[1] ?? '',
    redirectSet: role?.[1] === SAFETY_MANAGER_PACKAGE,
    wifiConnected: /type: WIFI\[[^\]]*\], state: CONNECTED/.test(out.network),
    location: parsePhoneLocation(out.manager, out.location),
  }
}

/** Android 9 までは「常に」の区別が無い (許可があれば常に取れる) */
function parsePhoneLocation(manager: string, mode: string): PhoneLocation {
  if (mode.trim() === '0') return 'off'
  if (!/ACCESS_(FINE|COARSE)_LOCATION: granted=true/.test(manager)) return 'denied'
  return /ACCESS_BACKGROUND_LOCATION: granted=false/.test(manager) ? 'foreground' : 'always'
}

/** 映像の上の位置を携帯の画面の位置にする。映像の外は端に寄せる */
export function toPhonePoint(
  pos: { x: number, y: number },
  rect: { left: number, top: number, width: number, height: number },
  video: { width: number, height: number },
): { x: number, y: number } {
  const clamp = (v: number, max: number) => Math.min(Math.max(Math.round(v), 0), Math.max(max - 1, 0))
  return {
    x: clamp((pos.x - rect.left) / rect.width * video.width, video.width),
    y: clamp((pos.y - rect.top) / rect.height * video.height, video.height),
  }
}

/** つながらなかった理由を、次にすることの分かる言葉にする */
export function phoneShareErrorText(e: unknown): string {
  const name = e instanceof Error ? e.name : ''
  const message = e instanceof Error ? e.message : String(e)
  if (/already in use|busy/i.test(message)) return 'ほかのソフト (adb・scrcpy など) がこの携帯を使っています。終了してからやり直してください'
  if (name === 'SecurityError' || /access denied/i.test(message)) return `パソコンが携帯を開けませんでした。Windows のドライバーが要るかもしれません (${message})`
  if (name === 'NetworkError' || /disconnected|unable to claim/i.test(message)) return `携帯との接続が切れました。USB を差し直してください (${message})`
  return `つながりませんでした (${message || name})`
}
