/**
 * 録画タブの端末候補に出す **拠点 PC の機体の鍵** (拠点 PC の拡張に渡す cam-host の鍵の元)。
 *
 * auth-worker の `GET /device/setup/alarm-keys` (operator の tenant に登録済みの鍵の一覧。
 * `sub` = その鍵で出る端末 JWT の sub `alarm:<fingerprint>`) を、管理者の JWT で引く。
 * あの口は auth.ippoan.org の cookie session (`logi_auth_token`) で読むので、alc.ippoan.org の
 * ブラウザからは直接呼べない (別 origin)。server route が同じ JWT を cookie に載せて
 * service binding で中継する。
 *
 * cam-host の鍵は用途 `kiosk` (CoreS3 / Vein Station) か `bp-station` (測定台の ATOM S3) の鍵の
 * 署名でだけ出る (auth-worker の `CAM_HOST_SIGNER_USAGES`) ので、候補はその用途だけに絞る。
 */
import { AUTH_COOKIE_NAME } from './proxy-target'

const AUTH_WORKER_BASE = 'https://auth-worker.internal'

/** cam-host の鍵を出せる鍵の用途 (auth-worker の `CAM_HOST_SIGNER_USAGES` と揃える) */
export const CAM_HOST_SIGNER_USAGES: ReadonlyArray<string> = ['kiosk', 'bp-station']

export interface CamHostKey {
  /** cam_camera_devices.device_id に入れる値 (`alarm:<fingerprint>`) */
  device_id: string
  label: string | null
}

/** 名前を引くための鍵 (全用途・失効済みを含む) */
export interface AlarmKeyName extends CamHostKey {
  revoked: boolean
}

interface AlarmKey extends AlarmKeyName {
  usage: string
  dev: boolean
}

/** 運行管理者席の鍵の用途 (`useManagerDeviceToken` の MANAGER_KEY_USAGE と揃える) */
export const MANAGER_SEAT_USAGE = 'tenko-manager'

/** テスト着信の宛先にする運行管理者席の鍵 (失効していないもの) */
export interface SeatKey extends CamHostKey {
  /** 開発用の鍵 (`dev_device`) */
  dev: boolean
  /** 鍵の席ではなく、点呼受付のログインを保っている PC (`parseDeskSeats`) */
  desk?: true
}

/** auth-worker `/device/setup/alarm-keys` への forward request を組む。 */
export function buildAlarmKeysForward(token: string): { url: string, init: RequestInit } {
  return {
    url: `${AUTH_WORKER_BASE}/device/setup/alarm-keys`,
    init: { method: 'GET', headers: { Cookie: `${AUTH_COOKIE_NAME}=${token}` } },
  }
}

/** 応答 `{keys:[{sub, label, usage, revoked_at}]}` の鍵を全用途・失効済みまで取り出す。形が違えば空。 */
function parseAlarmKeys(json: unknown): AlarmKey[] {
  const keys = (json as { keys?: unknown } | null | undefined)?.keys
  if (!Array.isArray(keys)) return []
  const out: AlarmKey[] = []
  for (const k of keys as Array<{ sub?: unknown, label?: unknown, usage?: unknown, revoked_at?: unknown, dev_device?: unknown } | null>) {
    if (typeof k?.sub !== 'string' || !k.sub) continue
    out.push({
      device_id: k.sub,
      label: typeof k.label === 'string' && k.label ? k.label : null,
      usage: typeof k.usage === 'string' ? k.usage : '',
      revoked: k.revoked_at != null,
      dev: k.dev_device === true,
    })
  }
  return out
}

/** 名前付け用: 全用途・失効済みの鍵 (`alarm:<fp>` の名前と失効の印) */
export function parseAlarmKeyNames(json: unknown): AlarmKeyName[] {
  return parseAlarmKeys(json).map(({ device_id, label, revoked }) => ({ device_id, label, revoked }))
}

/** テスト着信の宛先用: 運行管理者席の用途の、失効していない鍵だけ (開発用の印つき) */
export function parseSeatKeys(json: unknown): SeatKey[] {
  return parseAlarmKeys(json)
    .filter(k => k.usage === MANAGER_SEAT_USAGE && !k.revoked)
    .map(({ device_id, label, dev }) => ({ device_id, label, dev }))
}

/**
 * テスト着信の宛先用: 点呼受付のログインを保っている、最近開いていた PC (応答の `desk_seats`。
 * auth-worker の lib/desk-session.ts)。名前はログインしたアカウント。古い auth-worker は返さないので空
 */
export function parseDeskSeats(json: unknown): SeatKey[] {
  const seats = (json as { desk_seats?: unknown } | null | undefined)?.desk_seats
  if (!Array.isArray(seats)) return []
  return (seats as Array<{ seat_id: string, email: string, provider: string }>).map(s => ({
    device_id: s.seat_id,
    label: `${s.email} (${s.provider === 'lineworks' ? 'LINE WORKS' : 'Google'})`,
    dev: false,
    desk: true,
  }))
}

/** 担当付け用: cam-host の鍵を出せる用途 (kiosk / bp-station) の鍵だけ。 */
export function parseCamHostKeys(json: unknown): CamHostKey[] {
  return parseAlarmKeys(json)
    .filter(k => CAM_HOST_SIGNER_USAGES.includes(k.usage))
    .map(({ device_id, label }) => ({ device_id, label }))
}

/** 片面・両面 (auth-worker の `printer_sides`・拡張の `sides` と同じ 3 値。画面側は `app/utils/print-docs.ts` の PRINTER_SIDES) */
const PRINTER_SIDES: ReadonlyArray<string> = ['one-sided', 'two-sided-long-edge', 'two-sided-short-edge']

/** 送り方 (auth-worker の `printer_protocol`・拡張の `protocol` と同じ 2 値。画面側は `app/utils/print-docs.ts` の PRINTER_PROTOCOLS) */
const PRINTER_PROTOCOLS: ReadonlyArray<string> = ['ipp', 'lpr']

/** 管理画面「プリンター」の 1 行 (Refs ippoan/alc-app#1191) */
export interface PrinterKey extends CamHostKey {
  /** 保存済みの宛先 (`a.b.c.d:631`)。未設定は null */
  printer: string | null
  /** 片面・両面。無い・知らない値は片面 */
  sides: string
  /** 用紙に合わせて縮小する (auth-worker の `printer_fit`)。false 以外は true */
  fit: boolean
  /** 通常点呼の画面で新しい運行を自動で印刷する (auth-worker の `printer_auto`)。true のときだけ true */
  auto: boolean
  /** 送り方 (auth-worker の `printer_protocol`)。無い・知らない値は IPP */
  protocol: string
}

/** プリンターを設定する端末: 用途 kiosk (通常点呼の画面を開く機体) の、失効していない鍵 */
export function parsePrinterKeys(json: unknown): PrinterKey[] {
  const keys = (json as { keys?: unknown } | null | undefined)?.keys
  const extra = new Map<string, { printer: string | null, sides: string, fit: boolean, auto: boolean, protocol: string }>()
  if (Array.isArray(keys)) {
    for (const k of keys as Array<{ sub?: unknown, printer?: unknown, printer_sides?: unknown, printer_fit?: unknown, printer_auto?: unknown, printer_protocol?: unknown } | null>) {
      if (typeof k?.sub !== 'string') continue
      extra.set(k.sub, {
        printer: typeof k.printer === 'string' && k.printer ? k.printer : null,
        sides: PRINTER_SIDES.find(s => s === k.printer_sides) ?? 'one-sided',
        fit: k.printer_fit !== false,
        auto: k.printer_auto === true,
        protocol: PRINTER_PROTOCOLS.find(p => p === k.printer_protocol) ?? 'ipp',
      })
    }
  }
  return parseAlarmKeys(json)
    .filter(k => k.usage === 'kiosk' && !k.revoked)
    .map(({ device_id, label }) => ({ device_id, label, ...extra.get(device_id)! }))
}

/** 鍵の端末 ID の頭 (`alarm:<fingerprint>`) */
const ALARM_SUB_PREFIX = 'alarm:'

/** 端末 ID (`alarm:<fingerprint>`) から指紋を取り出す。形が違えば null */
export function fingerprintOfDeviceId(deviceId: unknown): string | null {
  if (typeof deviceId !== 'string' || !deviceId.startsWith(ALARM_SUB_PREFIX)) return null
  const fp = deviceId.slice(ALARM_SUB_PREFIX.length)
  return /^[0-9A-Za-z_-]{1,128}$/.test(fp) ? fp : null
}
