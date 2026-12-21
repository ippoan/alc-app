/**
 * 管理画面「プリンター」: 機種ごとにテナント内で共有するプリンターの設定を書き換える (Refs ippoan/alc-app#1191)。
 * 画面は、テスト印刷が通った端末の保存済みの値 (送り方・片面両面・縮小) を「この機種の設定として保存」で送る。
 *
 * 経路: 管理者 (browser JWT を Bearer + `{model, protocol, sides, fit}`)
 *   → 本 route: introspect → **role が `admin` の token だけ** → dev ログインの token は 403
 *   → auth-worker `POST /internal/printer-models` (`{tenant_id, model, protocol, sides, fit}`。shared secret)
 *
 * ★ tenant_id は introspect の結果だけを使う (body から受けない)。値は形だけ見て、中身の判定は auth-worker (400)。
 * ★ auth-worker の 200 は本文をそのまま、400 は status と `error` を返す。それ以外の失敗は 502
 */
import { buildPrinterModelSaveForward, decideFirmwareAdminAccess, isPrinterModel } from '../utils/firmware-relay'
import { introspectCaller } from '../utils/introspect-route'
import { isDevLoginToken } from '../utils/print-relay'
import { passPrinterModelResponse } from '../utils/printer-models'

export default defineEventHandler(async (event) => {
  const { token, claims, sharedSecret, authWorker } = await introspectCaller(event)
  const access = decideFirmwareAdminAccess(claims)
  if (!access.ok) {
    throw createError({ statusCode: access.status, statusMessage: access.status === 401 ? access.message : 'プリンターの設定は管理者のみ変更できます' })
  }
  if (isDevLoginToken(token)) {
    throw createError({ statusCode: 403, statusMessage: 'dev_token_write_forbidden' })
  }
  const body = (await readBody(event).catch(() => undefined)) as { model?: unknown, protocol?: unknown, sides?: unknown, fit?: unknown } | null | undefined
  const { model, protocol, sides, fit } = body ?? {}
  if (!isPrinterModel(model)) {
    throw createError({ statusCode: 400, statusMessage: 'model がありません' })
  }
  if (typeof protocol !== 'string' || typeof sides !== 'string' || typeof fit !== 'boolean') {
    throw createError({ statusCode: 400, statusMessage: 'protocol・sides は文字列、fit は真偽値です' })
  }
  const fwd = buildPrinterModelSaveForward({ sharedSecret, tenantId: access.tenantId, model, protocol, sides, fit })
  const res = await authWorker.fetch(fwd.url, fwd.init).catch(() => null)
  return await passPrinterModelResponse(event, res, 'プリンターの共有設定を保存できませんでした')
})
