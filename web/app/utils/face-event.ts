/**
 * 顔認証・顔の登録の結果をサーバーへ送る 1 か所 (Refs ippoan/alc-app#975)。
 * 照合は `FaceAuth` (mode="verify") が回の終わりに 1 回、登録は `useFaceRegisterSave` と社員一覧の登録が保存の後に送る。
 *
 * **待たない・投げない** — 本人確認の流れを止めない。失敗はコンソールに残すだけで画面には出さない
 * (指静脈の `reportVeinMatchEvent` と同じ流儀)。運行管理者席の通った顔認証だけは、送れなければ溜めて後から送る
 * (`face-event-outbox.ts`。Refs ippoan/alc-app#1324)。
 */
import { postFaceEvent, uploadFacePhoto, type FaceEvent, type RequestTokenScope } from '~/utils/api'
import { failureText, isSeatMatch, sendOrKeepSeatMatch } from '~/utils/face-event-outbox'

/** 送る側が決める項目 (時刻・URL・写真の URL はここで付ける) */
export type FaceEventInput = Omit<FaceEvent, 'captured_at' | 'page_url' | 'photo_url'>

/** 顔を送る先の文脈 (`FaceAuth` の `logContext`)。`scope` は画面の鍵 (血圧台・運行管理者席など) */
export interface FaceLogContext {
  screen: string
  scope?: RequestTokenScope
  /**
   * 照合まで進まずに閉じた回を送らない。人が始めたのではない (着信で自動で出した) 顔認証用 — 席に誰も居ない着信が
   * 不一致として残り、不一致のメールに数えられるため。顔が合わなかった回は今までどおり送る
   */
  skipUnfinished?: boolean
}

/**
 * 認証の記録 (顔・指静脈の照合) に付ける写真を、点呼の顔写真と同じ置き場 ({@link uploadFacePhoto}) へ上げて URL を返す。
 * 写真が無い・上げられないときは undefined (上げられなければ `[<tag>]` で warn を残す)。**投げない**。
 * 顔は {@link reportFaceEvent}、指静脈は `reportVeinMatchEvent` (utils/vein-module.ts) が使う
 */
export async function uploadEventPhoto(photo: Blob | null | undefined | Promise<Blob | null>, scope: RequestTokenScope, tag: string): Promise<string | undefined> {
  try {
    const blob = await photo
    return blob ? await uploadFacePhoto(blob, scope) : undefined
  }
  catch (e) {
    console.warn(`[${tag}] 写真を上げられませんでした`, e)
    return undefined
  }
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
      if (isSeatMatch(event, scope)) return await sendOrKeepSeatMatch(event, photo)
      const photoUrl = await uploadEventPhoto(photo, scope, 'face-event')
      if (photoUrl) event.photo_url = photoUrl
      await postFaceEvent(event, scope)
    }
    catch (e) {
      console.warn(`[face-event] 送れませんでした kind=${input.kind} result=${input.result} ${failureText(e)}`)
    }
  })()
}
