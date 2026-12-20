/**
 * Google マップの読み込み。鍵はサーバー (`/api/map-key`) から、ログインか席の鍵で受け取る。
 */
import { ref } from 'vue'
import { getMapKey } from '~/utils/api'

/**
 * Google に鍵を断られた (呼び出し元の制限・課金など)。例外にならず `window.gm_authFailure` で届く。
 * 画面を開き直すまで直らないので、戻さない
 */
export const googleMapDenied = ref(false)

/** 地図の部品を `google.maps` に用意する。読み込めなければ投げる */
export async function loadGoogleMaps(): Promise<void> {
  const [{ Loader }, apiKey] = await Promise.all([import('@googlemaps/js-api-loader'), getMapKey()])
  if (!apiKey) throw new Error('Google マップの鍵が設定されていません')
  Object.assign(window, { gm_authFailure: () => { googleMapDenied.value = true } })
  const loader = new Loader({ apiKey, version: 'weekly', language: 'ja', region: 'JP' })
  await Promise.all([loader.importLibrary('core'), loader.importLibrary('maps'), loader.importLibrary('marker')])
}
