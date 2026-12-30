/**
 * 運行管理者席で通った顔認証の記録を、送れなかったときに溜めて後から送る (Refs ippoan/alc-app#1324)。
 *
 * 席の鍵が切れていても顔認証は通るので、送れなかった記録を捨てると「通ったのに履歴に無い」回ができる。
 * 溜めるのは**席 (`manager-device`) の、通った顔認証 (`auth` / `match`) だけ** ({@link isSeatMatch})。
 * 不一致は後から送ると「不一致が続いています」のメールが今のことのように飛び、登録は受信の時刻で並ぶため溜めない。
 *
 * - 溜めるのは鍵が取れない・通信の失敗・401・403・5xx のとき。それ以外の 4xx は送り直しても通らないので捨てる
 * - `captured_at` は認証した時刻のまま送る
 * - 溜めたときの席のテナント (会社) を一緒に置き、送るときに使う鍵のテナントと違えば送らずに残す ({@link sendsToTenant})。
 *   別の会社の管理者がログインした PC から、前の会社の記録と写真を送らない
 * - 読み込み直しても残るように IndexedDB に置く。{@link KEEP_DAYS} 日を過ぎた分・{@link MAX_KEPT} 件を超えた古い分は消す
 * - 応答だけが失われた回は二重に記録されることがある (サーバーに重複を除く仕組みは無い。通った記録なのでメールは飛ばない)
 *
 * 測定のキュー (`offline-queue.ts`) は測定専用の形なので混ぜない。
 */
import type { Ref } from 'vue'
import { decodeJwtPayloadFromToken } from '@ippoan/auth-client'
import { postFaceEvent, uploadFacePhoto, type FaceEvent, type RequestTokenScope } from '~/utils/api'
import { httpStatusOf } from '~/utils/equipment-failure-report'
import { openIdb } from '~/utils/idb'
import { usesAdminToken } from '~/utils/token-selection'

const DB_NAME = 'alc-face-event-outbox'
const STORE_NAME = 'events'
const LOCK_NAME = 'alc-face-event-outbox'
const SEAT_TENANT_KEY = 'alc_seat_tenant_id'
const SEAT_SCOPE = 'manager-device' satisfies RequestTokenScope

/** 溜めておく日数 */
export const KEEP_DAYS = 7
/** 溜めておく件数の上限 */
export const MAX_KEPT = 200

/** 1 回ぶんの記録。写真は上がったら `event.photo_url` に置き換わって消える */
interface SeatMatch {
  event: FaceEvent
  photo: Blob | null
}
/** `tenant` = 溜めたときの席のテナント。分からなければ null (送らない) */
type KeptSeatMatch = SeatMatch & { id: number, tenant: string | null }

/** `sent` = 送れた / `refused` = サーバーが断った (送り直しても通らない) / `retry` = 後で送り直す /
 * `stopped` = 写真の後で送るのをやめた (途中で消された・鍵のテナントが変わった) */
type Delivery = 'sent' | 'refused' | 'retry' | 'stopped'

/** 溜める対象か (席の、通った顔認証だけ) */
export function isSeatMatch(event: Pick<FaceEvent, 'kind' | 'result'>, scope: RequestTokenScope): boolean {
  return scope === SEAT_SCOPE && event.kind === 'auth' && event.result === 'match'
}

/** 失敗を診断ログに残す文字。サーバーの応答の本文は載せない */
export function failureText(e: unknown): string {
  const status = httpStatusOf(e)
  return status === null ? String(e) : `HTTP ${status}`
}

/** 後で送り直せば通りうる失敗か。写真の失敗は `アップロード失敗 (<status>)` の文言から読む */
function canRetry(e: unknown): boolean {
  const upload = /^アップロード失敗 \((\d{3})\)/.exec((e as Error).message)
  const status = upload ? Number(upload[1]) : httpStatusOf(e)
  return status === null || status === 401 || status === 403 || status >= 500
}

/** 鍵 (JWT) のテナント。読めなければ null (署名は見ない) */
function tenantOf(token: string | null | undefined): string | null {
  const payload = token ? decodeJwtPayloadFromToken(token) as { tenant_id?: unknown, org?: unknown } | null : null
  const tenant = payload?.tenant_id || payload?.org
  return typeof tenant === 'string' ? tenant : null
}

/**
 * 席の鍵のテナント。取れたら覚えておき、取れないときは最後に取れたときのものを返す —
 * 溜めるのは席の鍵が切れているときなので、その場では読めない。一度も取れていなければ null
 */
async function seatTenant(): Promise<string | null> {
  const tenant = tenantOf(await seat?.getManagerJwt())
  try {
    if (tenant) localStorage.setItem(SEAT_TENANT_KEY, tenant)
    return tenant ?? localStorage.getItem(SEAT_TENANT_KEY)
  }
  catch {
    // localStorage が使えない環境では、今取れた分だけ
    return tenant
  }
}

/**
 * 今送ると、そのテナントの記録になるか。実際に使われる鍵 (管理者のログインを使う場面ならその鍵、
 * それ以外は席の鍵。規則は `usesAdminToken`) のテナントと比べる
 */
function sendsToTenant(tenant: string | null, key: SeatKey, seatJwt: string | null): boolean {
  const admin = key.getAdminToken()
  return tenant !== null && tenantOf(usesAdminToken(admin, SEAT_SCOPE) ? admin : seatJwt) === tenant
}

/** store を 1 つの transaction で触る。`run` が返した要求の結果を、書き込みが確定してから返す */
async function withStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openIdb(DB_NAME, 1, (d) => { d.createObjectStore(STORE_NAME, { keyPath: 'id', autoIncrement: true }) })
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, mode)
      const request = run(tx.objectStore(STORE_NAME))
      tx.oncomplete = () => resolve(request.result)
      tx.onabort = () => reject(tx.error)
    })
  }
  finally {
    db.close()
  }
}

/** 期限を過ぎた分と、上限を超えた古い分を消す */
async function trim(): Promise<void> {
  const all = await withStore<KeptSeatMatch[]>('readonly', store => store.getAll())
  const oldest = Date.now() - KEEP_DAYS * 24 * 60 * 60 * 1000
  for (const [i, { id, event }] of all.entries()) {
    if (i < all.length - MAX_KEPT || Date.parse(event.captured_at) < oldest) {
      await withStore('readwrite', store => store.delete(id))
    }
  }
}

/** 溜めてある記録を書き換える。リセットで消えた後なら書き戻さずに false */
async function replaceKept(item: KeptSeatMatch): Promise<boolean> {
  const key = await withStore('readwrite', (store) => {
    const found = store.getKey(item.id)
    found.onsuccess = () => { if (found.result !== undefined) store.put(item) }
    return found
  })
  return key !== undefined
}

/**
 * 1 件を送る。写真を先に上げ、上がったら `item` を写真の URL に置き換えて `onPhotoUploaded` で保存してから記録を送る
 * (記録で失敗しても写真を 2 度上げない)。写真が断られたら写真なしで送る
 */
async function deliver(item: SeatMatch, onPhotoUploaded: () => Promise<boolean>): Promise<Delivery> {
  try {
    if (item.photo) {
      try {
        item.event = { ...item.event, photo_url: await uploadFacePhoto(item.photo, SEAT_SCOPE) }
      }
      catch (e) {
        if (canRetry(e)) throw e
        console.warn(`[face-event] 写真を断られたので写真なしで送ります ${failureText(e)}`)
      }
      item.photo = null
      if (!await onPhotoUploaded()) return 'stopped'
    }
    await postFaceEvent(item.event, SEAT_SCOPE)
    return 'sent'
  }
  catch (e) {
    const retry = canRetry(e)
    console.warn(`[face-event] 通った顔認証の記録を送れませんでした (${retry ? '後で送り直します' : '捨てます'}) captured_at=${item.event.captured_at} ${failureText(e)}`)
    return retry ? 'retry' : 'refused'
  }
}

/** 席の通った顔認証を送り、送れなければ溜める。送れたら溜めてある分も送る */
export async function sendOrKeepSeatMatch(event: FaceEvent, photo?: Blob | null | Promise<Blob | null>): Promise<void> {
  // 写真が撮れなくても記録は送る
  const blob = await Promise.resolve(photo).catch(() => null)
  const item: SeatMatch = { event, photo: blob ?? null }
  const result = await deliver(item, async () => true)
  if (result === 'retry') {
    const tenant = await seatTenant()
    if (!tenant) console.warn('[face-event] 席のテナントが分からないので、溜めた記録は送り直せません')
    await withStore('readwrite', store => store.add({ ...item, tenant }))
    await trim()
  }
  else if (result === 'sent') {
    // 次に鍵が切れたときのために、席のテナントを覚えておく
    await seatTenant()
    await resendKeptSeatMatches()
  }
}

/** 席の鍵と管理者のログイン ({@link startSeatMatchResend} が入れる)。入るまでは送り直さない */
let seat: SeatKey | null = null
/** このタブで送り直している途中 */
let resending = false

/** 古い順に 1 件ずつ送り、送り直せる失敗に当たったら残して止まる。テナントが違う分は残して次へ進む */
async function drain(key: SeatKey): Promise<void> {
  await trim()
  let after = 0
  for (;;) {
    const [item] = await withStore<KeptSeatMatch[]>('readonly', store => store.getAll(IDBKeyRange.lowerBound(after, true), 1))
    if (!item) return
    after = item.id
    // 席の鍵が無いまま送ると、キオスクの鍵や無認証の経路の記録になりうる
    const jwt = await key.getManagerJwt()
    if (!jwt) return
    if (!sendsToTenant(item.tenant, key, jwt)) {
      console.warn(`[face-event] 席のテナントと送る鍵のテナントが違うので残します captured_at=${item.event.captured_at}`)
      continue
    }
    // 写真を上げている間に別の会社でログインされることがあるので、記録を送る前にもう 1 度比べる
    const result = await deliver(item, async () => await replaceKept(item) && sendsToTenant(item.tenant, key, await key.getManagerJwt()))
    if (result === 'retry') return
    if (result === 'stopped') continue
    await withStore('readwrite', store => store.delete(item.id))
    if (result === 'sent') console.warn(`[face-event] 溜めてあった記録を送りました captured_at=${item.event.captured_at}`)
  }
}

/** 溜めてある記録を送り直す。**投げない**。ほかのタブかこのタブで送っている途中なら何もしない */
export async function resendKeptSeatMatches(): Promise<void> {
  const key = seat
  if (!key || resending) return
  resending = true
  try {
    if (navigator.locks) {
      await navigator.locks.request(LOCK_NAME, { ifAvailable: true }, async (lock) => { if (lock) await drain(key) })
    }
    else {
      await drain(key)
    }
  }
  catch (e) {
    console.warn(`[face-event] 溜めてある記録を送り直せませんでした ${failureText(e)}`)
  }
  finally {
    resending = false
  }
}

/**
 * 席の鍵 (`useManagerDeviceToken()`) と管理者のログイン。ここから import せずに受け取る — composable を読み込むと
 * `useItTenkoManager`・`FaceAuth` からの import が一周する
 */
interface SeatKey {
  getManagerJwt: () => Promise<string | null>
  managerJwtRecoveredCount: Readonly<Ref<number>>
  /** 管理者のログインの鍵 (無ければ null) */
  getAdminToken: () => string | null
}

/**
 * 送り直しを始める (`pages/index.vue` が `initApi` の後に 1 回呼ぶ)。すぐに 1 回と、席の鍵が失敗の後に取れたとき・
 * 通信が戻ったときに送り直す。呼んだ画面が閉じたら合図は受けない
 */
export function startSeatMatchResend(key: SeatKey): void {
  seat = key
  const resend = () => { void resendKeptSeatMatches() }
  watch(key.managerJwtRecoveredCount, () => {
    // 席の鍵が取れた直後なので、ここで署名を頼むことはない
    void seatTenant()
    resend()
  })
  window.addEventListener('online', resend)
  onScopeDispose(() => window.removeEventListener('online', resend))
  resend()
}

/** 溜めてある記録を全部消す (端末登録のリセット。別のテナントに付け替えた端末から前の写真を送らない)。**投げない** */
export async function clearKeptSeatMatches(): Promise<void> {
  try {
    localStorage.removeItem(SEAT_TENANT_KEY)
    await withStore('readwrite', store => store.clear())
  }
  catch (e) {
    console.warn(`[face-event] 溜めてある記録を消せませんでした ${failureText(e)}`)
  }
}
