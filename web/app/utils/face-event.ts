/**
 * 顔認証・顔の登録の結果をサーバーへ送る 1 か所 (Refs ippoan/alc-app#975)。
 * 照合は `FaceAuth` (mode="verify") が回の終わりに 1 回、登録は `useFaceRegisterSave` と社員一覧の登録が保存の後に送る。
 *
 * **待たない・投げない** — 本人確認の流れを止めない。失敗はコンソールに残すだけで画面には出さない
 * (指静脈の `reportVeinMatchEvent` と同じ流儀)。
 */
import { postFaceEvent, uploadFacePhoto, type FaceEvent, type RequestTokenScope } from '~/utils/api'

/** 送る側が決める項目 (時刻・URL・写真の URL はここで付ける) */
export type FaceEventInput = Omit<FaceEvent, 'captured_at' | 'page_url' | 'photo_url'>

/** 顔を送る先の文脈 (`FaceAuth` の `logContext`)。`scope` は画面の鍵 (血圧台・運行管理者席など) */
export interface FaceLogContext {
  screen: string
  scope?: RequestTokenScope
}

/**
 * 1 回ぶんの結果を送る。`photo` (Blob か、写真を待つ Promise) は点呼の顔写真と同じ置き場 ({@link uploadFacePhoto}) へ上げ、
 * その URL を `photo_url` に載せる。上げられなければ写真なしで送る。時刻と URL は呼んだ時点の値
 */
export function reportFaceEvent(input: FaceEventInput, scope: RequestTokenScope = 'default', photo?: Blob | null | Promise<Blob | null>): void {
  const capturedAt = new Date().toISOString()
  const pageUrl = (location.pathname + location.search).slice(0, 300)
  void (async () => {
    try {
      const event: FaceEvent = { ...input, page_url: pageUrl, captured_at: capturedAt }
      const blob = await photo
      if (blob) {
        try {
          event.photo_url = await uploadFacePhoto(blob, scope)
        }
        catch (e) {
          console.warn('[face-event] 写真を上げられませんでした', e)
        }
      }
      await postFaceEvent(event, scope)
    }
    catch (e) {
      console.warn('[face-event] 送れませんでした', e)
    }
  })()
}
