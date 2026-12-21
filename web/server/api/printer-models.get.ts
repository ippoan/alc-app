/**
 * 管理画面「プリンター」: 機種ごとにテナント内で共有するプリンターの設定 (送り方・片面両面・縮小) を読む (Refs ippoan/alc-app#1191)。
 *
 * 経路: 管理者 (browser JWT を Bearer + `?model=<機種名>`)
 *   → 本 route: introspect → **role が `admin` の token だけ**
 *   → auth-worker `GET /internal/printer-models?tenant_id=&model=` (shared secret)
 *
 * ★ tenant_id は introspect の結果だけを使う (query から受けない)。機種名は形 (空でない 200 字まで) だけ見る。
 * ★ auth-worker の 200 は本文 (`{model, setting}`) をそのまま、400 は status と `error` を返す。それ以外の失敗は 502
 */
import { getQuery } from 'h3'
import { buildPrinterModelGetForward, decideFirmwareAdminAccess, isPrinterModel } from '../utils/firmware-relay'
import { introspectCaller } from '../utils/introspect-route'
import { passPrinterModelResponse } from '../utils/printer-models'

export default defineEventHandler(async (event) => {
  const { claims, sharedSecret, authWorker } = await introspectCaller(event)
  const access = decideFirmwareAdminAccess(claims)
  if (!access.ok) {
    throw createError({ statusCode: access.status, statusMessage: access.status === 401 ? access.message : '管理者のみ参照できます' })
  }
  const model = getQuery(event).model
  if (!isPrinterModel(model)) {
    throw createError({ statusCode: 400, statusMessage: 'model がありません' })
  }
  const fwd = buildPrinterModelGetForward({ sharedSecret, tenantId: access.tenantId, model })
  const res = await authWorker.fetch(fwd.url, fwd.init).catch(() => null)
  return await passPrinterModelResponse(event, res, 'プリンターの共有設定を読めませんでした')
})
