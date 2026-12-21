/**
 * 管理画面「プリンター」の機種ごとの共有設定の route (`server/api/printer-models.{get,post}.ts`。Refs ippoan/alc-app#1191) が
 * auth-worker の応答を画面へ返す形。200 は本文をそのまま、400 は status と `error` (画面が `error` を読む)、
 * それ以外 (届かない・5xx・401 等) は 502 で詳細を返さない
 */
import { createError, setResponseHeader, setResponseStatus, type H3Event } from 'h3'

export async function passPrinterModelResponse(event: H3Event, res: Response | null, failMessage: string): Promise<unknown> {
  setResponseHeader(event, 'Content-Type', 'application/json')
  setResponseHeader(event, 'Cache-Control', 'no-store')
  if (res?.status === 200) return await res.text()
  if (res?.status === 400) {
    const json = (await res.json().catch(() => null)) as { error?: unknown } | null
    setResponseStatus(event, 400)
    return { error: typeof json?.error === 'string' ? json.error : 'bad_request' }
  }
  throw createError({ statusCode: 502, statusMessage: failMessage })
}
