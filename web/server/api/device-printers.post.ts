/**
 * 管理画面「プリンター」: 端末 1 台のプリンターの宛先を保存する / 外す (Refs ippoan/alc-app#1191)。
 *
 * 経路: 管理者 (browser JWT を Bearer + `{device_id: "alarm:<指紋>", printer: string | null}`)
 *   → 本 route: introspect → **role が `admin` の token だけ** → dev ログインの token は 403
 *   → auth-worker `POST /internal/alarm-keys/printer` (`{tenant_id, fingerprint, printer, sides?, fit?, auto?, protocol?}`。shared secret)
 *
 * ★ tenant_id は introspect の結果だけを使う (body から受けない)。cookie 版の
 *   `/device/setup/alarm-keys/printer` は非 GET で Origin を検査するので、サーバー間の転送では 403 `bad_origin` になる。
 * ★ 宛先の規則の判定は auth-worker が持つ (400 `invalid_printer` / `invalid_sides` / `invalid_fit` / `invalid_auto` / `invalid_protocol`)。画面も保存前に同じ規則で弾く。
 * ★ auth-worker の 200 は本文をそのまま、400 / 404 / 409 (`revoked`) は status と `error` を返す (画面が `error` を読む)。
 *   それ以外の失敗は 502 (詳細は返さない)。
 */
import { setResponseStatus } from 'h3'
import { fingerprintOfDeviceId } from '../utils/cam-host-keys'
import { buildAlarmKeyPrinterForward, decideFirmwareAdminAccess } from '../utils/firmware-relay'
import { introspectCaller } from '../utils/introspect-route'
import { isDevLoginToken } from '../utils/print-relay'

/** auth-worker の失敗のうち、status と `error` を画面へそのまま返すもの (`error` が無いときの既定値) */
const PASS_THROUGH_ERRORS: Readonly<Record<number, string>> = { 400: 'bad_request', 404: 'not_found', 409: 'conflict' }

export default defineEventHandler(async (event) => {
  const { token, claims, sharedSecret, authWorker } = await introspectCaller(event)
  const access = decideFirmwareAdminAccess(claims)
  if (!access.ok) {
    throw createError({ statusCode: access.status, statusMessage: access.status === 401 ? access.message : 'プリンターの設定は管理者のみ変更できます' })
  }
  if (isDevLoginToken(token)) {
    throw createError({ statusCode: 403, statusMessage: 'dev_token_write_forbidden' })
  }
  const body = (await readBody(event).catch(() => undefined)) as { device_id?: unknown, printer?: unknown, sides?: unknown, fit?: unknown, auto?: unknown, protocol?: unknown } | null | undefined
  const fingerprint = fingerprintOfDeviceId(body?.device_id)
  if (!fingerprint) {
    throw createError({ statusCode: 400, statusMessage: 'device_id がありません' })
  }
  const printer = body?.printer
  if (printer !== null && typeof printer !== 'string') {
    throw createError({ statusCode: 400, statusMessage: 'printer は文字列か null です' })
  }
  // 片面・両面の値の判定は auth-worker (400 `invalid_sides`)。ここは形 (省略か文字列) だけ見る
  const sides = body?.sides
  if (sides !== undefined && typeof sides !== 'string') {
    throw createError({ statusCode: 400, statusMessage: 'sides は文字列です' })
  }
  // 用紙に合わせて縮小するか: 省略か真偽値
  const fit = body?.fit
  if (fit !== undefined && typeof fit !== 'boolean') {
    throw createError({ statusCode: 400, statusMessage: 'fit は真偽値です' })
  }
  // 自動印刷: 省略か真偽値
  const auto = body?.auto
  if (auto !== undefined && typeof auto !== 'boolean') {
    throw createError({ statusCode: 400, statusMessage: 'auto は真偽値です' })
  }
  // 送り方 (IPP / LPR) の値の判定は auth-worker (400 `invalid_protocol`)。ここは形 (省略か文字列) だけ見る
  const protocol = body?.protocol
  if (protocol !== undefined && typeof protocol !== 'string') {
    throw createError({ statusCode: 400, statusMessage: 'protocol は文字列です' })
  }
  const fwd = buildAlarmKeyPrinterForward({
    sharedSecret, tenantId: access.tenantId, fingerprint, printer: printer === '' ? null : printer, sides, fit, auto, protocol,
  })
  const res = await authWorker.fetch(fwd.url, fwd.init).catch(() => null)
  setResponseHeader(event, 'Content-Type', 'application/json')
  setResponseHeader(event, 'Cache-Control', 'no-store')
  if (res?.status === 200) return await res.text()
  const fallback = res && PASS_THROUGH_ERRORS[res.status]
  if (fallback) {
    const json = (await res.json().catch(() => null)) as { error?: unknown } | null
    setResponseStatus(event, res.status)
    return { error: typeof json?.error === 'string' ? json.error : fallback }
  }
  throw createError({ statusCode: 502, statusMessage: 'プリンターを保存できませんでした' })
})
