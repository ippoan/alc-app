/**
 * backend へ送るトークンの選び方 (Refs ippoan/alc-app#387)。
 *
 * # 規則は 1 つ
 *
 * **その送信で使える端末の鍵のトークンに claim `dev_device` があれば、管理者のトークンより
 * 先にそれを使う。無ければ今までの優先順位 (管理者 → 端末) のまま。**
 *
 * dev端末 (開発用の鍵。本番環境でのテスト用) の記録は、端末の鍵の経路
 * (auth-worker `/device-data-proxy`) を通ったときだけ dev の印が付く。管理者ログインが
 * 残ったブラウザが管理者のトークンで送ると `/alc-proxy` を通り、**印の無い = 本番の行**に
 * なる。それを防ぐのがこの規則で、決定点はすべて {@link usesAdminToken} か、その上に
 * 乗った {@link selectSendToken} を通す (条件を決定点ごとに書き写さない)。
 *
 * # 「dev の印」は同期で読む
 *
 * 管理者の全リクエストに端末トークン取得の待ち (CoreS3 の探索で最大 3 秒) を足さないため、
 * 「この端末の鍵は dev」という事実は**端末のトークンが実際に取れたとき**に
 * {@link noteDeviceToken} で記録し、規則はその印 ({@link isDevDevice}) だけを見る。
 * 印がまだ無い (トークンを一度も取れていない) あいだは今までの優先順位のまま動く。
 *
 * # 印は reload をまたいで残す
 *
 * 印が memory だけだと、reload の直後〜端末のトークンを取り直すまでのあいだ、管理者ログインの
 * ある dev端末の書き込みが管理者のトークンで出て本番の行になる。だから印は localStorage にも
 * 持ち、**起動時 (この module の読み込み時) に同期で読む**。
 *
 * - dev の claim を持つトークンが取れた → 立てる (memory + localStorage)
 * - dev の claim を**持たない**トークンが取れた → 消す (memory + localStorage)。鍵の dev の印が
 *   外された端末が dev のまま残らないように
 * - トークンを捨てた (`null`。鍵を抜いた等) → memory の印だけ下ろす。**localStorage は触らない**
 *   — 「取れなかった」と「dev でなくなった」は別のことで、次の起動ではまた dev として始める
 * - 画面から外した ({@link clearDevDeviceMark}) → 消す (memory + localStorage)
 *
 * # うちの機体が挿さっているかで memory の印を上げ下げする
 *
 * 保存した印は消さない。代わりに **memory の印だけ**を、うちの機体 (USB の VID が
 * {@link ARBITRATED_VID}。CoreS3・Vein Station・ATOM S3・VoiceS3R の共通) の口が挿さっているかで
 * 上げ下げする。dev の機体を抜いて読み込み直した端末が、いつまでも「開発用の端末」のまま
 * 本番の記録を開発用に回さないため。
 *
 * - 起動時と機体がつながったとき ({@link dropDevMarksWithoutOwnDevice}): 許可済みのうちの機体の口が
 *   すべてどれかの機体につながっていれば、つながっていない種類の memory の印を下ろす (口が 1 つも
 *   無ければ 3 種とも)。どの機体にも決まっていない口が 1 つでもあれば何もしない (保存した印のまま)。
 *   つながった種類の印は、その機体の鍵が取れた時点で決まる。端末登録のある PC はキオスクの印を下ろさない
 * - 挿されたとき ({@link reloadDevMarksFromStorage}): 3 種の memory の印を保存した印から読み直す
 *   (起動時と同じ状態に戻す)。挿し直し直後に管理者のトークンで本番の記録になる窓 (#389) は、
 *   保存した印がそのまま塞ぐ
 *
 * 保存した印は、本番の機体を挿して本番の鍵が取れたときに今までどおり消える。
 *
 * localStorage が使えない環境 (SSR・private mode・容量超過) では memory の印だけで動く。
 *
 * # 署名は検証しない
 *
 * ここは「どのトークンを付けるか」を決めるだけで、検証は auth-worker がやる。
 * 読めないトークンは dev でない側 (= 今までの挙動) に倒れる。
 */
import { decodeJwtPayloadFromToken } from '@ippoan/auth-client'
import { ARBITRATED_VID, isClaimedPort } from '~/composables/useSerialArbiter'

/**
 * 端末の鍵の種類。`api.ts` の getter 3 本と 1 対 1 —
 * キオスク (CoreS3 / 端末登録) / 運行管理者席 (VoiceS3R) / 血圧測定台 (ATOM S3)。
 */
export type DeviceTokenKind = 'kiosk' | 'manager-device' | 'bp-station'

const ALL_KINDS: readonly DeviceTokenKind[] = ['kiosk', 'manager-device', 'bp-station']

/** 保存先の key (kind ごと)。値は dev のとき `'1'`、dev でなければ key ごと消す。 */
function storageKey(kind: DeviceTokenKind): string {
  return `alc_dev_device_${kind}`
}

/** 保存してある印を読む。localStorage が使えなければ「印なし」。 */
function readStoredMark(kind: DeviceTokenKind): boolean {
  try {
    return localStorage.getItem(storageKey(kind)) === '1'
  }
  catch {
    return false
  }
}

/** 印を保存する / 消す。保存できなくても、この起動のあいだは memory の印で動く。 */
function writeStoredMark(kind: DeviceTokenKind, dev: boolean): void {
  try {
    if (dev) localStorage.setItem(storageKey(kind), '1')
    else localStorage.removeItem(storageKey(kind))
  }
  catch {
    // private mode・容量超過など。トークンの選択を落とさない
  }
}

// 起動時に保存してある印を同期で読む — 端末のトークンをまだ取っていなくても、前回 dev だった
// 端末は dev として始まる
const devMarks: Record<DeviceTokenKind, boolean> = {
  'kiosk': readStoredMark('kiosk'),
  'manager-device': readStoredMark('manager-device'),
  'bp-station': readStoredMark('bp-station'),
}

/**
 * 印が変わったとき `window` に出るイベントの名前。印 ({@link isDevDevice}) は同期で読める
 * 代わりに reactive ではないので、画面はこれを listen して写しを読み直す。
 * **値が変わったときだけ**出る (同じ値の書き直しでは出ない)。
 */
export const DEV_DEVICE_MARK_EVENT = 'alc-dev-device-mark'

/** memory の印を書き換える (ここ 1 か所)。値が変わったときだけ画面へ知らせる。 */
function setDevMark(kind: DeviceTokenKind, dev: boolean): void {
  if (devMarks[kind] === dev) return
  devMarks[kind] = dev
  if (typeof window === 'undefined') return
  window.dispatchEvent(new Event(DEV_DEVICE_MARK_EVENT))
}

/** トークンの期限 (epoch ms)。読めなければ null (署名は見ない) */
export function jwtExpMs(token: string): number | null {
  const payload = decodeJwtPayloadFromToken(token) as { exp?: unknown } | null
  return typeof payload?.exp === 'number' ? payload.exp * 1000 : null
}

/** 端末のトークンの payload に `dev_device === true` があるか (署名は見ない)。 */
export function isDevDeviceToken(token: string | null | undefined): boolean {
  if (!token) return false
  const payload = decodeJwtPayloadFromToken(token) as { dev_device?: unknown } | null
  return payload?.dev_device === true
}

/**
 * 端末のトークンの cache が書き換わったら呼ぶ (取れたとき / 捨てたとき)。
 * 取れたトークンが dev なら印を立て、dev でないトークン・`null` (鍵を抜いた等) なら下ろす。
 * **保存してある印を書き換えるのはトークンが取れたときだけ** (`null` では触らない)。
 */
export function noteDeviceToken(kind: DeviceTokenKind, token: string | null): void {
  const dev = isDevDeviceToken(token)
  setDevMark(kind, dev)
  if (token) {
    writeStoredMark(kind, dev)
    writeDeviceId(kind, token)
  }
}

/** 最後に取れた端末の鍵の端末 ID の保存先 (kind ごと) */
function deviceIdKey(kind: DeviceTokenKind): string {
  return `alc_device_id_${kind}`
}

/** トークンの `sub` (端末 ID) を覚える。読めない・保存できないときは何もしない */
function writeDeviceId(kind: DeviceTokenKind, token: string): void {
  const sub = (decodeJwtPayloadFromToken(token) as { sub?: unknown } | null)?.sub
  if (typeof sub !== 'string' || !sub) return
  try {
    localStorage.setItem(deviceIdKey(kind), sub)
  }
  catch {
    // private mode・容量超過など。覚えられなくても点呼は止めない
  }
}

/**
 * このブラウザで最後に取れた、その種類の端末の鍵の端末 ID (JWT の `sub`。機体の鍵なら `alarm:<指紋>`)。
 * 管理画面が「この端末」を見分けるのに使う (新しくトークンは取りに行かない)。取れたことが無ければ null。
 * 機体を抜いても消さない (同じ PC に同じ機体を挿して使う前提の目印)
 */
export function lastDeviceId(kind: DeviceTokenKind): string | null {
  try {
    return localStorage.getItem(deviceIdKey(kind))
  }
  catch {
    return null
  }
}

/**
 * その種類の dev の印を外す (memory + localStorage)。{@link noteDeviceToken} が dev でない
 * トークンを取ったときと同じ消し方。**保存した印まで消す**ので、うちの機体が抜けただけの
 * 端末の印の上げ下げには使わない ({@link dropDevMarksWithoutOwnDevice} は memory だけ下ろす)。
 *
 * 画面から印を外す操作の口。**dev の鍵が挿さったままなら、次にトークンを取った時点で
 * また印が立つ** (印を決めるのは取れたトークンで、この関数は鍵の側を変えない)。
 */
export function clearDevDeviceMark(kind: DeviceTokenKind): void {
  setDevMark(kind, false)
  writeStoredMark(kind, false)
}

// 印を保存した印から読み直した回数。起動時の点検が口の一覧を待つあいだに機体が挿されたかを知る
let storedMarkReloads = 0

/**
 * うちの機体の口が挿されたとき: 3 種の memory の印を保存した印から読み直す
 * (起動時の状態に戻す)。変わった種類があれば {@link DEV_DEVICE_MARK_EVENT} が出る。
 */
export function reloadDevMarksFromStorage(): void {
  storedMarkReloads++
  for (const kind of ALL_KINDS) setDevMark(kind, readStoredMark(kind))
}

/**
 * 開発用の印の点検 (app.vue が起動時に 1 回と、うちの機体がつながるたびに呼ぶ): 許可済みの
 * うちの機体 (VID が {@link ARBITRATED_VID}) の口が**すべてどれかの機体につながっていれば**、
 * つながっていない種類の memory の印を下ろす。**保存した印は触らない**。
 *
 * - どの機体にも決まっていない口が 1 つでもある (つながる途中・この画面が受けない機体・旧いファーム) →
 *   何もしない。その口の機体の印を、鍵を読む前に下ろさないため (#389)
 * - 口が 1 つも無い → 3 種とも下ろす (機体を抜いて読み込み直した端末)
 * - つながっている種類 → 下ろさない。印はその機体の鍵が取れた時点で {@link noteDeviceToken} が決める
 * - WebSerial が無い・口の一覧が取れない → 何もしない
 * - 口の一覧を待つあいだに {@link reloadDevMarksFromStorage} が走った (機体が挿された) →
 *   下ろさない (戻すほうを優先)
 * - `hasKioskCredential` (端末登録がある PC) → キオスクの印は下ろさない。鍵が機体に無い端末で、
 *   印を決めるのは登録した鍵のため。useDeviceToken を import すると循環するので引数で受ける
 *
 * `isConnected` (kiosk = CoreS3 か Vein Station、bp-station = ATOM S3、manager-device = VoiceS3R) は
 * **口の一覧を待った後に**読む — 待つあいだに機体がつながると、その口は数えられるのに種類は
 * 「つながっていない」と読まれて下ろされてしまうため。
 */
export async function dropDevMarksWithoutOwnDevice(
  hasKioskCredential: boolean,
  isConnected: (kind: DeviceTokenKind) => boolean = () => false,
): Promise<void> {
  const reloadsBefore = storedMarkReloads
  try {
    const ports = await navigator.serial.getPorts()
    if (ports.some(port => port.getInfo().usbVendorId === ARBITRATED_VID && !isClaimedPort(port))) return
  }
  catch {
    return
  }
  if (storedMarkReloads !== reloadsBefore) return
  for (const kind of ALL_KINDS) {
    if (kind === 'kiosk' && hasKioskCredential) continue
    if (isConnected(kind)) continue
    setDevMark(kind, false)
  }
}

/**
 * その種類の端末の鍵が dev だと分かっているか (同期。分かっていなければ false)。
 * 起動直後は前回保存した印、以後は最後に取れた (または捨てた) トークンで決まる。
 */
export function isDevDevice(kind: DeviceTokenKind): boolean {
  return devMarks[kind]
}

/**
 * **規則の本体。** この送信を管理者のトークンで送るか。
 *
 * 管理者のトークンがあり、かつこの送信が使うはずの端末の鍵が dev でないときだけ true。
 * `kind` には**その決定点がもともと使うはずだった端末トークン**の種類を渡す
 * (`scope: 'manager-device'` なら運行管理者席、既定ならキオスク)。
 */
export function usesAdminToken(adminToken: string | null | undefined, kind: DeviceTokenKind): boolean {
  return !!adminToken && !isDevDevice(kind)
}

/**
 * 送信に付けるトークンを 1 つ選ぶ ({@link usesAdminToken} の上に乗せた形)。
 *
 * - 規則が管理者を選べば管理者のトークン
 * - それ以外は端末のトークン (getter が無い・取れないなら `null`)
 *
 * **dev端末でトークンが取れなかったときに管理者のトークンへ戻さない。** 戻すと、その送信だけ
 * 本番の行になる。「管理者ログインが無い端末」と同じ扱い (呼び出し側の未認証の分岐) にする。
 */
export async function selectSendToken(
  adminToken: string | null | undefined,
  kind: DeviceTokenKind,
  getDeviceToken: (() => Promise<string | null>) | null | undefined,
): Promise<string | null> {
  if (usesAdminToken(adminToken, kind)) return adminToken as string
  return getDeviceToken ? await getDeviceToken() : null
}

/**
 * dev端末が signaling 用のトークンを取れなかったときの文言。
 * 取れなければ**接続しない** — token を付けずに繋ぐと signaling は「dev でない」として扱い、
 * 部屋が本番の側に登録されて本番の運行管理者に着信が出るため。
 */
export const DEV_SIGNALING_TOKEN_UNAVAILABLE_MESSAGE
  = '開発用の端末の鍵でトークンを取得できなかったため、通話サーバーに接続しませんでした。'
    + '端末が USB でつながっていて、鍵が登録されているか確認してください'

/**
 * signaling (cf-alc-signaling) へ付けるトークン。**印がある端末だけが呼ぶ** —
 * 呼び出し側は {@link isDevDevice} (同期) が true のときだけここへ来て、false なら
 * 今までどおり token を付けずに繋ぐ (待ちを 1 つも足さない)。
 *
 * 端末の鍵のトークンを返す。**取れなければ throw** — 管理者のトークンへも、token なしの
 * 接続へも落とさない (fail-closed)。署名は検証しない (検証は signaling 側)。
 */
export async function devSignalingToken(
  getDeviceToken: (() => Promise<string | null>) | null | undefined,
): Promise<string> {
  const token = getDeviceToken ? await getDeviceToken() : null
  if (!token) throw new Error(DEV_SIGNALING_TOKEN_UNAVAILABLE_MESSAGE)
  return token
}

// キオスクの送信が「端末の鍵が取れなければ送らない」状態か (Refs ippoan/alc-app#436)。
// Vein Station が繋がっている間だけ true (useDeviceToken が接続に追従して書く)
let kioskDeviceKeyRequired = false

/**
 * キオスクの鍵が取れなかったとき、無認証 (X-Tenant-ID 直 fetch) へ落とさない状態にする /
 * 戻す (Refs ippoan/alc-app#436)。Vein Station が繋がっている間は**その鍵だけ**で送る
 * (ユーザー決定) — 取れなかった送信を tenant だけの経路で黙って本番に記録しないため。
 */
export function setKioskDeviceKeyRequired(required: boolean): void {
  kioskDeviceKeyRequired = required
}

/** キオスクの鍵が取れなければ送らない状態か (同期)。`api.ts` の request() が読む */
export function isKioskDeviceKeyRequired(): boolean {
  return kioskDeviceKeyRequired
}
