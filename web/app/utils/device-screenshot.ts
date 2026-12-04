/**
 * 開発用の端末の画面の写しを recorder の `POST /device-screenshot` へ上げる。
 *
 * 画面の下の「画面送信」(`BadgeScreenshot`) から使う。開発の側は R2 の `device-screenshot/` から読み、
 * 遠隔操作でつながなくても画面を見て指示できる。recorder は**開発用の鍵でなければ断る**
 * (本番の画面には氏名が映る)。画面のボタンも開発用の端末にしか出さない。
 *
 * 写すのはいま見えている範囲 (スクロール位置からウィンドウの大きさぶん)。DOM を描き直して画像にする
 * (`html2canvas`) ので、カメラの映像 (`<video>`) は写らない。
 */
import { isDevDevice } from '~/utils/token-selection'

/** 送る鍵。開発用のキオスクならキオスクの鍵、開発用の運行管理者席なら席の鍵。どちらでもなければ null */
export async function screenshotUploadToken(): Promise<string | null> {
  if (isDevDevice('kiosk')) return useDeviceToken().getDeviceJwt()
  if (isDevDevice('manager-device')) return useManagerDeviceToken().getManagerJwt()
  return null
}

/** 画面を送るボタンを出す端末か (開発用の印があるか) */
export function canSendScreenshot(): boolean {
  return isDevDevice('kiosk') || isDevDevice('manager-device')
}

/** いま見えている範囲を PNG にする */
export async function captureViewport(): Promise<Blob> {
  const { default: html2canvas } = await import('html2canvas')
  const canvas = await html2canvas(document.body, {
    x: window.scrollX,
    y: window.scrollY,
    width: window.innerWidth,
    height: window.innerHeight,
    logging: false,
  })
  return new Promise((resolve, reject) => {
    canvas.toBlob(b => (b ? resolve(b) : reject(new Error('画像にできませんでした'))), 'image/png')
  })
}

export type ScreenshotUploadResult =
  | { ok: true; key: string }
  | { ok: false; reason: string }

/** 画像を上げる。`path` はどの画面か (URL の path と query) */
export async function uploadScreenshot(
  recorderUrl: string,
  token: string,
  image: Blob,
  path: string,
): Promise<ScreenshotUploadResult> {
  const url = `${recorderUrl.replace(/\/$/, '')}/device-screenshot?path=${encodeURIComponent(path.slice(0, 300))}`
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': image.type || 'image/png', 'Authorization': `Bearer ${token}` },
      body: image,
    })
    const body = (await res.json().catch(() => ({}))) as { stored?: unknown, error?: unknown }
    if (res.ok && typeof body.stored === 'string') return { ok: true, key: body.stored }
    return { ok: false, reason: typeof body.error === 'string' ? body.error : `HTTP ${res.status}` }
  }
  catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) }
  }
}
