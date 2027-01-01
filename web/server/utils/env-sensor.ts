/**
 * 環境センサー端末 (温度・湿度・気圧) の server route の共通部。
 *
 * 端末と測定は専用の worker `env-sensor` が持ち、ここは service binding の RPC (`Alc`) を呼ぶだけ。
 * ★ tenant は **introspect の tenant_id** だけから決める (body の値を使わない)
 * ★ binding の無い環境 (staging・手元) は 503
 */
import type { H3Event } from 'h3'
import type { EnvHistoryRow, EnvSensorDevice, EnvWifiOffer } from '../../app/types/env-sensor'
import { decideFirmwareAdminAccess, decideFirmwareReportAccess, VEIN_FIRMWARE_REPORT_ROLES } from './firmware-relay'
import { introspectCaller } from './introspect-route'
import { isDevLoginToken } from './print-relay'

/** worker `env-sensor` の `Alc` (ippoan の env-sensor `src/index.ts`) */
interface EnvSensorRpc {
  devices(tenantId: string): Promise<EnvSensorDevice[]>
  history(tenantId: string, id: string, from: number, to: number, stepMs: number): Promise<EnvHistoryRow[] | null>
  update(tenantId: string, id: string): Promise<string | null>
  register(tenantId: string, mac: string, name: string, token: string): Promise<boolean>
  rename(tenantId: string, id: string, name: string): Promise<boolean>
  setWifi(tenantId: string, id: string, ssid: string, password: string): Promise<number | null>
  usb(tenantId: string, mac: string, result: unknown): Promise<EnvWifiOffer | null>
}

/**
 * 呼び元を確かめて RPC と tenant を返す。
 * - `admin` … 利用者の管理者だけ (dev ログインの token は不可)
 * - `usb` … USB で端末をつかんでいる PC。端末の token (キオスク・運行管理者席) か、`admin` と同じ管理者
 *
 * `isDevice` は端末の token か
 */
export async function envSensorCaller(event: H3Event, who: 'admin' | 'usb'): Promise<{ rpc: EnvSensorRpc, tenantId: string, isDevice: boolean }> {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const { token, claims } = await introspectCaller(event)
  const device = decideFirmwareReportAccess(claims, VEIN_FIRMWARE_REPORT_ROLES)
  const isDevice = who === 'usb' && device.ok
  const access = isDevice ? device : decideFirmwareAdminAccess(claims)
  if (!access.ok) {
    throw createError({ statusCode: access.status, statusMessage: access.status === 401 ? access.message : '環境センサーを操作できる鍵ではありません' })
  }
  if (!isDevice && isDevLoginToken(token)) {
    throw createError({ statusCode: 403, statusMessage: 'dev_token_write_forbidden' })
  }
  const env = (event.context.cloudflare as { env: Record<string, unknown> }).env
  const rpc = env.ENV_SENSOR as EnvSensorRpc | undefined
  if (!rpc) throw createError({ statusCode: 503, statusMessage: 'binding が未設定です' })
  return { rpc, tenantId: access.tenantId, isDevice }
}

/** 本文の JSON の object。形が違えば 400 */
export async function envSensorBody(event: H3Event): Promise<Record<string, unknown>> {
  const body = await readBody(event).catch(() => undefined)
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw createError({ statusCode: 400, statusMessage: 'body がありません' })
  }
  return body
}

/** 端末の MAC (小文字 hex 12 桁。端末の id も同じ値) */
export function isEnvSensorMac(v: unknown): v is string {
  return typeof v === 'string' && /^[0-9a-f]{12}$/.test(v)
}

/** 端末の名前 (前後の空白を除いて 1〜40 文字)。形が違えば null */
export function envSensorName(v: unknown): string | null {
  const name = typeof v === 'string' ? v.trim() : ''
  return name && name.length <= 40 ? name : null
}

/** 端末に入る Wi-Fi か (SSID 1〜32 バイト、パスワードは無しか 8〜63 文字の ASCII) */
export function isEnvSensorWifi(ssid: unknown, password: unknown): boolean {
  if (typeof ssid !== 'string' || typeof password !== 'string') return false
  const bytes = new TextEncoder().encode(ssid).length
  return bytes >= 1 && bytes <= 32 && (password === '' || /^[\x20-\x7E]{8,63}$/.test(password))
}
