/**
 * 指静脈の照合を端末のモジュール自身に任せる経路 (M-b、Refs ippoan/alc-app#436)。
 *
 * **すべての端末 (本番・開発用・測定台) が使う。** 登録がモジュールの形式で保存されるため、
 * どれか 1 つでもサーバーの照合 (`VEIN CAPTURE` → `vein-identify.ts`) に残すと、その端末からは
 * 照合の相手が一人も載らない (Refs ippoan/alc-app#436)。測定台の鍵にもモジュールの口
 * (PUT …/module・GET /vein/module-templates・GET /employees/{id}) を開けてある (auth-worker の
 * `BP_STATION_ROUTES`)。
 * `VEIN IDENTIFY` / `VEIN SYNC` を持たない古い Vein Station のファームは照合が `ERR VEIN: …` で失敗するので、
 * Web インストーラ (vein.html) で焼き直す。
 *
 * - 登録: モジュールの ID に `VEIN ENROLL` → 記録全体をサーバーへ預ける (`useVeinEnroll`)
 * - 照合: `VEIN IDENTIFY` が返した ID を、手元の対応表 (`vein-db.ts` の `module_ids`) で乗務員に引く。
 *   **承認済みの ID だけ**本人確認にする (承認待ちに当たったら不一致)
 * - 同期: サーバーの承認済みの記録 (`GET /api/vein/module-templates`) と対応表を比べ、新しい・変わった
 *   記録を空いている ID に書き、一覧から消えた乗務員はモジュールから消す。枠が埋まったら書かずに飛ばす
 * - 免許証・社員番号で本人が決まったら (`prepareVeinModuleRecord`): その 1 人の記録をサーバーから取り、
 *   モジュールに無い・古ければ書いて照合する。枠が埋まっていたら一番長く使っていない人の
 *   枠を譲らせる — **91 人を超えても照合できる** (Refs ippoan/alc-app-s3#352)。記録は PC に持たない。
 *   照合は 1:N (`VEIN IDENTIFY KEEP`) で、当たった ID がその人の枠のときだけ通す (`matchVeinModuleEmployee`)。
 *   通ったら、同じ置き方で撮った 1 本で一番古い 1 本を入れ替える (`rotateVeinModuleRecord`)
 * - 診断の画面で記録の弱い 1 枚を置き換えた世代 (`record_kind: 'replaced'`、Refs ippoan/alc-app-s3#390) は、本を抜いた記録と同じく
 *   その場で撮った記録を残す設定でも書き直す (`keepsOwnRecordOver`)
 *
 * モジュールの ID は 1 = 作業用 / 2〜9 = 確認タブの試験 / **10〜100 = ここが割り振る** (ファームの
 * docs/console-protocol.md の「ID の分け方」)。サーバーは端末の ID を知らない。
 */
import type { Ref } from 'vue'
import type { ApiEmployee } from '~/types'
import { noteVeinShotView } from '~/utils/vein-shot-view'
import { checkVeinModuleStudy, getEmployeeById, getEmployees, getPendingVeinModuleTemplates, getVeinAuthLogEnabled, getVeinModuleTemplateOrExclusion, getVeinModuleTemplates, postVeinAuthShot, postVeinDeviceSyncReport, postVeinMatchEvent, postVeinVerifyShot, rotateVeinModuleDeviceRecord } from '~/utils/api'
import type { ApiVeinModuleRecord, RequestTokenScope, VeinAuthShot, VeinMatchEvent, VeinEnrollNear, VeinModuleRegistered, VeinRotateRefine, VeinRotateResult } from '~/utils/api'
import { deleteVeinModuleEntry, loadVeinModuleEntries, putVeinModuleEntry } from '~/utils/vein-db'
import type { VeinModuleEntry } from '~/utils/vein-db'
import type { VeinIdentifyOutcome } from '~/utils/vein-identify'
import { recordVeinLine } from '~/utils/vein-line-log'
import { captureCameraPhoto } from '~/utils/camera-snapshot'
import { uploadEventPhoto } from '~/utils/face-event'

export const VEIN_MODULE_ID_MIN = 10
export const VEIN_MODULE_ID_MAX = 100

/** 同期が使うモジュールの口 (`useVeinSerial` の一部) */
export interface VeinModulePort {
  isConnected: Readonly<Ref<boolean>>
  syncWrite: (id: number, record: Uint8Array) => Promise<void>
  syncClear: (id: number) => Promise<void>
  /** 枠を覚えごと読む (`VEIN SYNC READ <id> STUDY`)。口を持たないファームは null ({@link rotateVeinModuleRecord} が使う) */
  syncReadStudy?: (id: number) => Promise<Uint8Array | null>
  /** 枠を覚えごと書く (`VEIN SYNC WRITE <id> STUDY …`)。口を持たないファームは false ({@link relearnOnHit} が使う) */
  syncWriteStudy?: (id: number, study: Uint8Array) => Promise<boolean>
}

/**
 * 照合・登録・同期をモジュールで行うか。今はすべての端末で true。サーバーの照合へ戻すときの
 * 切り替えをこの 1 か所に残してある (呼び手は TenkoKiosk・BloodPressureMeasurement・useVeinEnroll)
 */
export function usesVeinModule(): boolean {
  return true
}

/**
 * `employeeId` を置くモジュールの ID。既に置いてあればその ID、無ければ 10〜100 の空いている最小の ID。
 * 空きが無ければ null
 */
export function allocateVeinModuleId(entries: readonly VeinModuleEntry[], employeeId: string): number | null {
  const own = entries.find(e => e.employeeId === employeeId)
  if (own) return own.moduleId
  const used = new Set(entries.map(e => e.moduleId))
  for (let id = VEIN_MODULE_ID_MIN; id <= VEIN_MODULE_ID_MAX; id++) {
    if (!used.has(id)) return id
  }
  return null
}

/**
 * {@link allocateVeinModuleId} と同じだが、空きが無ければ一番長く照合に使っていない (`lastUsedAt` が古い)
 * 承認済みの人の ID を譲らせる。承認待ち (この端末で登録して承認を待つ人) は譲らせない。
 * 譲らせた人は `evicted` で返す (呼び手が対応表から外す)。譲らせる人も居なければ null
 */
export function allocateOrEvictVeinModuleId(
  entries: readonly VeinModuleEntry[],
  employeeId: string,
): { id: number; evicted: VeinModuleEntry | null } | null {
  const id = allocateVeinModuleId(entries, employeeId)
  if (id !== null) return { id, evicted: null }
  let victim: VeinModuleEntry | null = null
  for (const e of entries) {
    if (!e.approved || e.employeeId === employeeId) continue
    if (victim === null || (e.lastUsedAt ?? 0) < (victim.lastUsedAt ?? 0)) victim = e
  }
  return victim ? { id: victim.moduleId, evicted: victim } : null
}

/** 照合に使った印 (枠を譲らせる順に使う)。失敗は捨てる (照合は止めない) */
async function touchVeinModuleEntry(entry: VeinModuleEntry): Promise<void> {
  await putVeinModuleEntry({ ...entry, lastUsedAt: Date.now() }).catch(() => {})
}

/**
 * 同期・用意が、この端末の「その場で撮った記録」を書き換えずに残すか (Refs ippoan/alc-app#558)。
 * その記録を置いている人だけ (サーバーは混ぜた記録を配らない)
 */
function keepsOnSpotRecord(entry: VeinModuleEntry | undefined): boolean {
  return entry?.native === true
}

/**
 * この端末で管理者に記録から本を抜かれている人 (Refs ippoan/alc-app#745)。照合は抜いた記録で通すが、本人には登録し直しを
 * 案内する ({@link isVeinRecordTrimmed})。同期 (`trimmed_employee_ids`) で丸ごと置き換え、1 人分の用意 (`trimmed`) で
 * その人だけ直す。この端末で登録し直すと外れる ({@link forgetVeinRecordTrimmed})。古いサーバーは何も付けないので空のまま
 */
const trimmedEmployeeIds = new Set<string>()

/** `employeeId` の記録が、この端末で管理者に本を抜かれた記録か (登録し直しを案内する) */
export function isVeinRecordTrimmed(employeeId: string): boolean {
  return trimmedEmployeeIds.has(employeeId)
}

/** この端末で登録し直した人を、本を抜かれた人から外す (サーバーも登録し直しで抜いた記録をやめる) */
export function forgetVeinRecordTrimmed(employeeId: string): void {
  trimmedEmployeeIds.delete(employeeId)
}

/**
 * 同期・用意が、この端末の記録を置いたままにせずサーバーの記録で書き直すか。本を抜いた記録 (`trimmed`) と弱い 1 枚を
 * 置き換えた記録 (`replaced`) は、その場で撮った記録を残す設定でも書き直す (残すと紛れた本・弱い枚が端末に残り、直した意味が無い)
 */
function keepsOwnRecordOver(entry: VeinModuleEntry, t: ApiVeinModuleRecord): boolean {
  if (t.record_kind === 'trimmed' || t.record_kind === 'replaced' || !keepsOnSpotRecord(entry)) return false
  // 承認待ちのまま残っている記録 (この端末で登録した世代) は、サーバーが別の版の承認済みの世代を配っているなら使い道が無い
  // (取り消された・先に別の世代が承認された)。残さず書き直す。世代を知らない古いサーバーは `generation_state` が無いので今までどおり残す
  return entry.approved || entry.updatedAt === t.updated_at || t.generation_state !== 'approved'
}

/**
 * モジュールのどの ID にどの記録を書いたかを、Vein Station の行と同じ溜め場所に残す
 * (`PC VEIN RECORD <id> KIND=<種類>`。recorder へ上がる診断ログ、`useVeinLogUpload`)。
 * 続く `VEIN IDENTIFIED <id> SCORE=…` / `VEIN NOMATCH` と並べ、記録の種類ごとの点数を後から集計する。
 * 種類は `server` (出どころを名乗らない記録) / `native` (その場で撮った記録) /
 * `own`・`other` (混ぜずに選んだ、この端末の記録・他の端末から引き継いだ記録) / `rotated` (照合に置いた 1 回の指で一番古い 1 本を
 * 入れ替えた記録、{@link rotateVeinModuleRecord}) / `trimmed` (管理者が本を抜いた記録) / `replaced` (診断で弱い 1 枚を置き換えた記録)。
 * 乗務員の ID は載せない
 */
export function noteVeinModuleRecord(id: number, kind: 'server' | 'native' | 'own' | 'other' | 'rotated' | 'trimmed' | 'replaced'): void {
  noteVeinSlotWrite(id)
  recordVeinLine(`PC VEIN RECORD ${id} KIND=${kind}`)
}

/** 枠の世代の退避先 (sessionStorage) の key */
const SLOT_GENERATIONS_KEY = 'alc-vein-slot-generations'

/**
 * 枠ごとの書き込みの世代 (書き込むたびに 1 つ進む)。照合の後に預けた認証ログの件 ({@link VeinAuthLogItem}) が指す覚えの位置は、
 * その後に枠が書き直される (用意・同期・入れ替え・消去・覚えの書き直し) と別の中身になるので、預けたときと回すときの世代を比べて
 * 捨てる ({@link sendVeinStudyAuthShots}。Refs ippoan/alc-app#813)。照合の後の手入れの予約は画面を読み込み直しても残るので
 * (`vein-tend-queue`)、世代も sessionStorage に持ち、読み込み直したら戻す (タブを閉じたら消える)
 */
const slotGenerations = restoreSlotGenerations()

/** 退避した枠の世代を読み戻す (この module を読み込んだ時点で 1 回)。壊れた値・使えない環境は空で始める */
function restoreSlotGenerations(): Map<number, number> {
  try {
    const raw: unknown = JSON.parse(sessionStorage.getItem(SLOT_GENERATIONS_KEY) ?? '[]')
    if (Array.isArray(raw) && raw.every(e => Array.isArray(e) && e.length === 2 && e.every(n => typeof n === 'number'))) {
      return new Map(raw as [number, number][])
    }
  }
  catch {
    // 使えない環境 (SSR 等)・壊れた値 — 空で始める
  }
  return new Map()
}

/** 枠 `id` の今の書き込みの世代 (一度も書いていなければ 0) */
export function veinSlotGeneration(id: number): number {
  return slotGenerations.get(id) ?? 0
}

/** 枠 `id` を書いた (書きかけを含む) 印。世代を進める */
function noteVeinSlotWrite(id: number): void {
  slotGenerations.set(id, veinSlotGeneration(id) + 1)
  try {
    sessionStorage.setItem(SLOT_GENERATIONS_KEY, JSON.stringify([...slotGenerations]))
  }
  catch {
    // 容量超え・使えない環境 — 失っても照合は止めない
  }
}

/** 登録の番号を行に入れる部分 (` run=<番号>`。番号が無ければ空) */
const runPart = (run: string | undefined): string => run ? ` run=${run}` : ''

/**
 * 登録した記録 (`id` の枠) に、他の人の承認済みの記録が合格した (サーバーの `near`) ことを診断ログに残す
 * (`PC VEIN ENROLL NEAR <id> OTHER=<相手の枠|?> RULE=<c> SCORES=<a,b,c> COARSE=<n>`)。どの登録を直すかを後から見るため。
 * 画面には出さず、承認も変えない。相手はこの端末の対応表で枠に置き換え、無ければ `?` (乗務員の ID は載せない)。
 * `run` は登録 1 回ごとの番号 (useVeinEnroll の登録。`NEAR` の直後に ` run=<run>` を入れ、結果の報告の `run_id` と結ぶ。
 * Refs ippoan/alc-app-s3#390)。無ければ入れない
 */
export async function noteVeinEnrollNear(id: number, near: readonly VeinEnrollNear[] | undefined, run?: string): Promise<void> {
  if (!near?.length) return
  const entries = await loadVeinModuleEntries().catch(() => [])
  for (const n of near) {
    const other = entries.find(e => e.employeeId === n.employee_id)?.moduleId ?? '?'
    recordVeinLine(`PC VEIN ENROLL NEAR${runPart(run)} ${id} OTHER=${other} RULE=${n.rule ?? '-'} SCORES=${n.scores?.join(',') ?? '-'} COARSE=${n.coarse ?? '-'}`)
  }
}

/**
 * 端末ごとの記録の登録で、自動で承認したか・しなかった理由を診断ログに残す
 * (`PC VEIN ENROLL APPROVAL <id> AUTO=<1|0> MATCHED=<m>/<n> BLOCKED=<理由|-> OTHERS=<人数>/<件数>`)。
 * 承認待ちの記録は後で登録し直されると消えるので、止めた登録を後から数えて線を直すためにここに残す
 * (ippoan/alc-vein-worker#36)。端末ごとの記録でない (初回の登録) なら何も残さない。乗務員の ID は載せない。
 * `run` は登録 1 回ごとの番号 ({@link noteVeinEnrollNear} と同じ)
 */
export function noteVeinEnrollApproval(id: number, saved: VeinModuleRegistered, run?: string): void {
  if (!saved.device_record) return
  const matched = `${saved.matched ?? '-'}/${saved.entries ?? '-'}`
  const others = saved.others_people !== undefined ? `${saved.others_people}/${saved.others_matched ?? '-'}` : '-'
  const generation = saved.generation !== undefined ? ` GEN=${saved.generation}` : ''
  recordVeinLine(`PC VEIN ENROLL APPROVAL${runPart(run)} ${id} AUTO=${saved.approved ? 1 : 0} MATCHED=${matched} BLOCKED=${saved.auto_approve_blocked ?? '-'} OTHERS=${others}${generation}`)
}

/** 不一致のとき、自動でもう一度照合する回数 (置き方のぶれ・閾値の揺れで落ちた回を拾う) */
export const VEIN_NOMATCH_RETRIES = 1

/**
 * モジュールの照合 `read` (`VEIN IDENTIFY` / `VEIN VERIFY`) を、不一致 (`missed`) なら
 * {@link VEIN_NOMATCH_RETRIES} 回まで自動でやり直す。やり直す前に `onRetry` (画面の「もう一度置いて」と機器の `VEIN SAY AGAIN`) を待ち、
 * 診断ログに `PC VEIN RETRY` を残す (照合の失敗・別の人に当たった回はやり直さない — 呼び手が決める)
 */
export async function retryOnVeinMiss<T>(read: () => Promise<T>, missed: (r: T) => boolean, onRetry: () => void | Promise<void>): Promise<T> {
  let result = await read()
  for (let i = 0; i < VEIN_NOMATCH_RETRIES && missed(result); i++) {
    await onRetry()
    recordVeinLine('PC VEIN RETRY')
    result = await read()
  }
  return result
}

/** サーバーの記録の種類 (`record_kind` も `source` も無い古いサーバー・管理者の鍵は `server`) */
function serverRecordKind(t: ApiVeinModuleRecord): 'server' | 'own' | 'other' | 'trimmed' | 'replaced' {
  return t.record_kind ?? t.source ?? 'server'
}

/** base64 をバイト列に */
export function base64ToBytes(b64: string): Uint8Array {
  return Uint8Array.from(atob(b64), c => c.charCodeAt(0))
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

// ---- 認証ログ (Refs ippoan/alc-app-s3#352) ----
//
// 本番の判定はモジュールのまま。認証のたびに、その場の撮影とモジュールの結果をサーバー (`POST /api/vein/auth-shots`) へ送って
// 保存し、判定はサーバー側で何度でもやり直せるようにする。撮影の出どころは 2 つ (Refs ippoan/alc-app#813):
// - 素の `VEIN IDENTIFY` で当たった回: モジュールは照合の撮影を当たった枠の覚えの位置 k に書く。照合の直後には読まず
//   (シリアルを 4 秒占める)、照合の後の手入れ (utils/vein-tend-queue) が覚えを 1 回読んで `study_record` + `study_index` で送る
//   ({@link VeinAuthLogItem} / {@link sendVeinStudyAuthShots})。組むのはサーバー
// - 自動のやり直しの `VEIN IDENTIFY KEEP ALL`: その場の 1 本撮りの記録を `shot` で送る ({@link scheduleVeinAuthShot})
// 送るのは照合の後に裏で (画面・待ち時間に触らない)。対象は検証用のテナントだけ: `GET /api/vein/auth-log/enabled` を
// ページの間に 1 度だけ引き、false・失敗なら以後送らない。送信の失敗は投げず、診断ログに 1 行だけ残す (生体データは載せない)。

/** 認証ログを送るか (最初の 1 回だけ問い合わせる。失敗は false)。テストのために戻せる */
let authLogEnabled: Promise<boolean> | null = null

/** @internal テスト用: 認証ログの「送るか」の記憶を捨てる */
export function resetVeinAuthLogEnabled(): void {
  authLogEnabled = null
}

function isAuthLogEnabled(scope: RequestTokenScope): Promise<boolean> {
  authLogEnabled ??= (async () => {
    try {
      return (await getVeinAuthLogEnabled(scope)).enabled === true
    }
    catch {
      return false
    }
  })()
  return authLogEnabled
}

/**
 * 照合の後に裏で認証ログを送る (次のタスクへ回す)。撮った記録が無ければ何もしない。
 * `hit` はモジュールが当たった枠: `self` = 本人 / `other` = 他人 / `none` = 不一致
 */
function scheduleVeinAuthShot(employeeId: string, got: KeepResult, hit: 'self' | 'other' | 'none', scope: RequestTokenScope): void {
  if (!got.record) return
  const shot = got.record
  const capturedAt = new Date().toISOString()
  setTimeout(() => {
    void sendVeinAuthShot(employeeId, shot, got, hit, capturedAt, scope)
  }, 0)
}

/** 認証ログの `module` (モジュールの結果と、各層が当てた枠の持ち主) */
async function authShotModule(got: Omit<KeepResult, 'record'>, hit: 'self' | 'other' | 'none'): Promise<VeinAuthShot['module']> {
  const owners = await slotOwners(got.fvSlot ?? null, got.fpSlot ?? null)
  return {
    result: got.id === null ? 'NOMATCH' : 'IDENTIFIED',
    slot: got.id,
    hit,
    score: got.score ?? null,
    thresholds: got.thresholds ?? null,
    via: got.via ?? null,
    rule: got.rule ?? null,
    fv_slot: got.fvSlot ?? null,
    fp_slot: got.fpSlot ?? null,
    fv_score: got.fvScore ?? null,
    fv_employee_id: owners.fv,
    fp_employee_id: owners.fp,
  }
}

async function sendVeinAuthShot(employeeId: string, shot: Uint8Array, got: Omit<KeepResult, 'record'>, hit: 'self' | 'other' | 'none', capturedAt: string, scope: RequestTokenScope): Promise<void> {
  try {
    if (!await isAuthLogEnabled(scope)) return
    const started = performance.now()
    const shift = await postVeinAuthShot({
      employee_id: employeeId,
      shot,
      module: await authShotModule(got, hit),
      firmware: got.firmware ?? null,
      captured_at: capturedAt,
    }, scope)
    // 位置のずれ (置き方の診断): 件・dx・dy・重なり・ずらさない重なり (千分率)
    const where = shift ? ` SHIFT ${shift.entry} ${shift.dx} ${shift.dy} ${shift.overlap} ${shift.overlap0}` : ''
    // 開発用の端末だけ、置いた指と登録の平面を画面の隅に描く (components/VeinShiftView.vue)
    if (shift) noteVeinShotView({ shift, shot, employeeId, scope, at: Date.now() })
    recordVeinLine(`PC VEIN AUTHLOG OK ${Math.round(performance.now() - started)}${where}`)
  }
  catch (e) {
    recordVeinLine(`PC VEIN AUTHLOG FAILED ${messageOf(e)}`)
  }
}

/**
 * 静脈の層・指紋互換の層が当てた枠の持ち主の乗務員を、この端末の対応表で引く (日報が誰の登録と似ているかを名前で書くため)。
 * 対応表に無い枠・対応表が読めないときは null
 */
async function slotOwners(fvSlot: number | null, fpSlot: number | null): Promise<{ fv: string | null, fp: string | null }> {
  if (fvSlot === null && fpSlot === null) return { fv: null, fp: null }
  const entries = await loadVeinModuleEntries().catch(() => [])
  const owner = (slot: number | null) => slot === null ? null : entries.find(e => e.moduleId === slot)?.employeeId ?? null
  return { fv: owner(fvSlot), fp: owner(fpSlot) }
}

/** 本人が決まった人の照合が使うモジュールの口 (`useVeinSerial` の一部) */
export interface VeinMatchPort {
  identify: (onAgain?: () => void) => Promise<number | null>
  /** 置いた 1 回の指を撮ってから照合する (`VEIN IDENTIFY KEEP`)。無い・古いファームは `identify` に戻す */
  identifyKeep?: (onAgain?: () => void) => Promise<KeepResult>
  /**
   * 直前の照合の結果 (`useVeinSerial.lastMatch`)。素の `identify` で当たった回の覚えの位置 (`studyIndex`) と点数・層を、
   * 認証ログの件 ({@link VeinAuthLogItem}) に使う。持たない port は認証ログを預けない
   */
  lastMatch?: Readonly<Ref<VeinMatchFields | null>>
  /** 機体の名乗り (`DEVICE … VER=`)。認証ログのファームの版に使う */
  deviceInfo?: Readonly<Ref<{ ver: string | null } | null>>
}

/** 照合の結果の行の項目 (`useVeinSerial.VeinMatchResult` のうち、ここが読むもの) */
export interface VeinMatchFields {
  score: number | null
  thresholds: readonly number[] | null
  via: 'FV' | 'FP' | null
  rule: string | null
  fvSlot: number | null
  fpSlot: number | null
  fvScore: number | null
  /** 不一致の行の `FPHIT=` (指紋互換の層だけが当てた枠) */
  fpHit?: number | null
  studyIndex?: number | null
  /** モジュールが照合の撮影を覚えに書いた枠 (不一致の回にも入る。`useVeinSerial.VeinMatchResult.learnedSlot`) */
  learnedSlot?: number | null
  /** 結果の行の `TH=` と、撮影の明るさ・照合の時間 (`useVeinSerial.VeinMatchResult`。古い port は持たない) */
  threshold?: number | null
  gray?: number | null
  ir?: number | null
  frames?: number | null
  xg?: number | null
  bh?: number | null
  bl?: number | null
  identMs?: number | null
}

/** 次の照合の記録に付ける画面の名前。照合を始める側が毎回入れる ({@link setVeinMatchScreen}) */
let veinMatchScreen: string | null = null

/** 次の照合の記録 ({@link reportVeinMatchEvent}) に付ける画面の名前。照合を始める側が毎回入れる (null で外す) */
export function setVeinMatchScreen(screen: string | null): void {
  veinMatchScreen = screen
}

/** 照合のときの写真の出どころ ({@link setVeinMatchPhotoSource})。無ければ既定のカメラを開いて撮る */
let veinMatchPhotoSource: (() => Promise<Blob | null>) | null = null

/**
 * 照合のときの写真の撮り方を差し替える (null で外す)。既にカメラが起きている画面 (キオスクの本人確認・顔認証) は、
 * その映像から撮る関数を登録する (同じカメラを 2 つ開かない)。登録が無ければ既定のカメラを開いて 1 枚撮って閉じる
 */
export function setVeinMatchPhotoSource(source: (() => Promise<Blob | null>) | null): void {
  veinMatchPhotoSource = source
}

/**
 * 照合を始めるときに 1 枚撮る (顔がカメラの前にある間に撮るため、結果を待たない)。撮れなければ null。**投げない**。
 * 認証の履歴の写真 (`photo_url`、Refs yhonda-ohishi-alc/alc-app#676)
 */
function takeVeinMatchPhoto(): Promise<Blob | null> {
  const source = veinMatchPhotoSource ?? (() => captureCameraPhoto())
  return source().catch(() => null)
}

/**
 * 照合 1 回の結果をサーバーへ預ける ({@link postVeinMatchEvent}、Refs ippoan/alc-app#813)。直前の照合の結果 (`port.lastMatch`) と
 * 当たった枠 `slot` (不一致は null)、その枠の対応表の持ち主から組む。**待たない・投げない** (照合を遅らせない。失敗は診断ログ
 * `PC VEIN MATCHEVENT FAILED <理由>` だけ)。`lastMatch` を持たない port は送らない。
 * `photo` (照合を始めたときに撮った写真) は顔の記録と同じ置き場へ上げて `photo_url` に載せる (上げられなければ写真なし)
 */
export function reportVeinMatchEvent(port: VeinMatchPort, mode: 'verify' | 'identify', expectedEmployeeId: string | null, slot: number | null, scope: RequestTokenScope = 'default', fpRescued = false, photo?: Promise<Blob | null>): void {
  const m = port.lastMatch?.value
  if (!m) return
  const capturedAt = new Date().toISOString()
  // 画面と URL は同期のうちに取る (非同期の中で読むと画面が変わった後の値になる)
  const screen = veinMatchScreen
  const pageUrl = typeof location === 'undefined' ? null : (location.pathname + location.search).slice(0, 300)
  const firmware = port.deviceInfo?.value?.ver ?? null
  void (async () => {
    try {
      const owner = slot === null ? undefined : (await loadVeinModuleEntries()).find(e => e.moduleId === slot)
      const event: VeinMatchEvent = { mode, result: slot === null ? 'NOMATCH' : 'IDENTIFIED', captured_at: capturedAt }
      const put = <K extends keyof VeinMatchEvent>(key: K, value: VeinMatchEvent[K] | null | undefined) => {
        if (value !== null && value !== undefined) event[key] = value
      }
      put('expected_employee_id', expectedEmployeeId)
      put('slot', slot)
      put('slot_employee_id', owner?.employeeId)
      put('via', fpRescued ? 'FP' : m.via)
      put('rule', m.rule)
      put('score', m.score)
      put('threshold', m.threshold)
      put('thresholds', m.thresholds ? [...m.thresholds] : null)
      put('fv_slot', m.fvSlot)
      put('fp_slot', m.fpSlot)
      put('fv_score', m.fvScore)
      put('learned_slot', m.learnedSlot)
      put('gray', m.gray)
      put('ir', m.ir)
      put('frames', m.frames)
      put('xg', m.xg)
      put('bh', m.bh)
      put('bl', m.bl)
      put('ident_ms', m.identMs)
      put('firmware', firmware)
      put('screen', screen)
      put('page_url', pageUrl)
      put('photo_url', await uploadEventPhoto(photo, scope, 'vein-match-event'))
      await postVeinMatchEvent(event, scope)
    }
    catch (e) {
      recordVeinLine(`PC VEIN MATCHEVENT FAILED ${messageOf(e)}`)
    }
  })()
}

/** `VEIN IDENTIFY KEEP` の結果: 当たった ID (不一致は null)・撮った記録 (撮れなかった・当たらなかった古いファームは null)・モジュールの点数 (無ければ null) */
export interface KeepResult {
  id: number | null
  record: Uint8Array | null
  score?: number | null
  /** モジュールの閾値 (`THS=`、無ければ null) */
  thresholds?: readonly number[] | null
  /** どの層で当たったか (`VIA=`)・静脈の行の規則 (`RULE=`)・各層が当てた枠 (`FV=` / `FP=`)・違う枠の静脈の点数 (`FVSCORE=`)。古いファームは null */
  via?: 'FV' | 'FP' | null
  rule?: string | null
  fvSlot?: number | null
  fpSlot?: number | null
  fvScore?: number | null
  /** ファームの版 (`DEVICE … VER=`、分からなければ null) */
  firmware?: string | null
}

/**
 * 照合の後の手入れに預ける認証ログの件 (Refs ippoan/alc-app#813)。素の `VEIN IDENTIFY` で当たった回、モジュールは照合の撮影を
 * 当たった枠の覚えの位置 `studyIndex` に書いている。手入れが覚えを読み、この位置を指して送る ({@link sendVeinStudyAuthShots})。
 * `generation` は預けたときの枠の書き込みの世代 ({@link veinSlotGeneration}。違えば書き直された = 送らない)
 */
export interface VeinAuthLogItem {
  studyIndex: number
  module: VeinAuthShot['module']
  captured_at: string
  firmware: string | null
  generation: number
}

/**
 * 本人が決まった人の照合の結果: 当たった ID と、同じ置き方で撮った記録 (撮れなかった・素の照合・古いファームは null)。
 * `studyIndex` は素の照合で当たった回の覚えの位置 (読めなければ null。撮ってから照合した回は無い)、`authLog` は
 * その回の認証ログの件 (送らないテナント・位置が読めない回は無い)
 */
export interface VeinMatch {
  id: number
  record: Uint8Array | null
  studyIndex?: number | null
  authLog?: VeinAuthLogItem | null
}

/** `VEIN IDENTIFY KEEP` を知らない古いファームの印 (`useVeinSerial.identifyKeep` が投げる Error の message) */
export const VEIN_IDENTIFY_KEEP_UNSUPPORTED = 'IDENTIFY_KEEP_UNSUPPORTED'

/** `VEIN IDENTIFY KEEP` を知らないファームだった (このページの間は普通の照合だけにする) */
let identifyKeepUnsupported = false

/**
 * 素の `VEIN IDENTIFY` で `slotId` (持ち主 `employeeId`) に当たった回の、認証ログの件を作る。送らないテナント・覚えの位置が
 * 読めない回は null (読めない回は `PC VEIN AUTHLOG SKIP NO_INDEX`)。点数・層は直前の照合の結果 (`port.lastMatch`) から
 */
async function plainAuthLogItem(port: VeinMatchPort, slotId: number, enabled: Promise<boolean>): Promise<VeinAuthLogItem | null> {
  if (!await enabled) return null
  const m = port.lastMatch?.value
  if (typeof m?.studyIndex !== 'number') {
    recordVeinLine('PC VEIN AUTHLOG SKIP NO_INDEX')
    return null
  }
  return {
    studyIndex: m.studyIndex,
    module: await authShotModule({ id: slotId, ...m }, 'self'),
    captured_at: new Date().toISOString(),
    firmware: port.deviceInfo?.value?.ver ?? null,
    generation: veinSlotGeneration(slotId),
  }
}

/**
 * 【一時的な措置 (Refs ippoan/alc-app#861 / #813)】1:1 で、モジュールが NOMATCH でも、指紋互換の層だけが当てた枠
 * (`FPHIT=`、無ければ `FP=`) が期待している本人の枠 `slot` と一致したら通す。ファーム (alc-app-s3#385) が指紋互換の層だけの
 * 当たりを不一致で返すようになり、静脈の層で当たらない乗務員が通れなくなったための救済。1:N と、別の枠・FPHIT なしは救わない。
 * 通したら診断ログに `PC VEIN FP11 OK <枠>` を 1 行残す (救済で通った回数を数える)。**外すときはこの関数と呼び出し (FP11) を消す**
 */
async function acceptFpHit(port: VeinMatchPort, employeeId: string): Promise<number | null> {
  const m = port.lastMatch?.value
  // FPHIT が無い行は FP= を見る (VIA=FP の行だけ。静脈の層が当てた行の FP= は指紋互換の「推測」で、通す根拠にしない)
  const hit = m?.fpHit ?? (m?.via === 'FP' ? m.fpSlot : null) ?? 0
  if (hit === 0) return null
  const own = (await loadVeinModuleEntries()).find(e => e.employeeId === employeeId && e.approved)
  if (own?.moduleId !== hit) return null
  recordVeinLine(`PC VEIN FP11 OK ${hit}`)
  return hit
}

/**
 * 免許証・社員番号で決まった `employeeId` を、モジュールの 1:N で照合し、当たった ID がその人の承認済みの枠のときだけ
 * 結果を返す (それ以外は null)。`VEIN VERIFY <id>` は、モジュールが指定と違う ID に当たっても成功を返し、ファームも
 * 当たった ID を見ていない (2026-11-03 実測) — 他人の指で通さないため、1:N で当たった ID を対応表で引いて確かめる。
 *
 * 1 回目は素の `VEIN IDENTIFY` (撮影 1 回で約 1.2 秒。「離して」はモジュールが撮れた時点で鳴る。Refs ippoan/alc-app#813)。
 * 本人に当たれば `{ id, record: null, studyIndex }` を返し、認証ログを送るテナントは `authLog` も付ける (照合の後の手入れが
 * 覚えから送る)。1 回目の不一致・他人は撮影が無いので認証ログを送らない (`PC VEIN AUTHLOG SKIP PLAIN_MISS|PLAIN_OTHER`)。
 * 他人・誰にも当たらないときは {@link VEIN_NOMATCH_RETRIES} 回までやり直し (やり直す前に `onRetry`)、やり直しは
 * `VEIN IDENTIFY KEEP ALL` (置いた 1 回の指を撮ってから照合) で行う: 外れた回をサーバーの 1:1 で救い ({@link verifyOnServer})、
 * 結果のたびに撮った記録を裏で認証ログとして送る ({@link scheduleVeinAuthShot})。通れば撮った記録も返す
 * ({@link rotateVeinModuleRecord} で一番古い 1 本と入れ替える)。読み取りの失敗は投げる。`scope` は鍵。
 * 他人の枠に当たるたび `onOther` にその枠を渡す (モジュールがその枠の覚えにこの指を足したので、{@link relearnOnHit} で書き直すため)。
 * その枠の書き込みの世代も進める (預かり中のその枠の認証ログの件を、回すときに REWRITTEN で捨てさせる)
 */
export async function matchVeinModuleEmployee(
  port: VeinMatchPort,
  employeeId: string,
  onAgain?: () => void,
  onRetry: () => void | Promise<void> = () => {},
  scope: RequestTokenScope = 'default',
  onOther: (slotId: number) => void = () => {},
): Promise<VeinMatch | null> {
  // 照合と並べて引く (2 回目からは覚えている)
  const enabled = isAuthLogEnabled(scope)
  // 最後の回が「誰にも当たらなかった」ときの撮影 (他人の枠に当たった回はサーバーで確かめない)
  let lastMissShot: Uint8Array | null = null
  let plain = true
  const other = (id: number): null => {
    // モジュールはその枠の覚えにこの指を書いた: 預かり中のその枠の認証ログの件は別の中身を指すので、世代を進めて捨てさせる
    noteVeinSlotWrite(id)
    recordVeinLine(`PC VEIN OTHER ${id}`)
    onOther(id)
    return null
  }
  const readPlain = async (): Promise<VeinMatch | null> => {
    const photo = takeVeinMatchPhoto()
    let id = await port.identify(onAgain)
    // FP11: 指紋互換の層だけが本人の枠に当たった回は通す (一時的、acceptFpHit)
    const ownSlot = id === null ? await acceptFpHit(port, employeeId) : null
    const rescued = ownSlot !== null
    if (rescued) id = ownSlot
    reportVeinMatchEvent(port, 'verify', employeeId, id, scope, rescued, photo)
    if (rescued) return { id: id!, record: null, studyIndex: null, authLog: null }
    if (id === null) {
      recordVeinLine('PC VEIN AUTHLOG SKIP PLAIN_MISS')
      return null
    }
    const entry = (await loadVeinModuleEntries()).find(e => e.moduleId === id)
    if (entry?.employeeId === employeeId && entry.approved) {
      const studyIndex = port.lastMatch?.value?.studyIndex ?? null
      return { id, record: null, studyIndex, authLog: await plainAuthLogItem(port, id, enabled) }
    }
    // 他人の枠に当たった: 本人ではない (乗務員の ID は残さない)
    recordVeinLine('PC VEIN AUTHLOG SKIP PLAIN_OTHER')
    return other(id)
  }
  const readKept = async (): Promise<VeinMatch | null> => {
    const photo = takeVeinMatchPhoto()
    let got = await readKeeping(port, onAgain)
    // FP11: 指紋互換の層だけが本人の枠に当たった回は通す (一時的、acceptFpHit)。撮った記録はモジュールが外したので入れ替えに使わない
    const ownSlot = got.id === null ? await acceptFpHit(port, employeeId) : null
    if (ownSlot !== null) {
      got = { ...got, id: ownSlot, via: 'FP', fpSlot: ownSlot }
      reportVeinMatchEvent(port, 'verify', employeeId, got.id, scope, true, photo)
      scheduleVeinAuthShot(employeeId, got, 'self', scope)
      lastMissShot = null
      return { id: got.id!, record: null }
    }
    reportVeinMatchEvent(port, 'verify', employeeId, got.id, scope, false, photo)
    lastMissShot = null
    if (got.id === null) {
      scheduleVeinAuthShot(employeeId, got, 'none', scope)
      lastMissShot = got.record
      return null
    }
    const entry = (await loadVeinModuleEntries()).find(e => e.moduleId === got.id)
    const self = entry?.employeeId === employeeId && entry.approved
    scheduleVeinAuthShot(employeeId, got, self ? 'self' : 'other', scope)
    if (self) return { id: got.id, record: got.record }
    // 他人の枠に当たった: 撮った記録も捨てる
    return other(got.id)
  }
  const read = async (): Promise<VeinMatch | null> => {
    const first = plain
    plain = false
    return first ? await readPlain() : await readKept()
  }
  const hit = await retryOnVeinMiss(read, hit => hit === null, onRetry)
  if (hit !== null || lastMissShot === null) return hit
  return await verifyOnServer(employeeId, lastMissShot, scope)
}

/**
 * モジュールが誰にも当てなかった撮影を、本人の承認済みの記録とだけサーバーで比べる (1:1、`POST /api/vein/verify-shot`)。
 * 通ればその人の枠で通す (撮った記録はモジュールが外したものなので入れ替えに使わない = record は null)。
 * 結果は `PC VEIN SERVER11 OK|NG|FAILED …` で診断ログに残す。サーバーに届かない・古いサーバーは不一致のまま
 */
async function verifyOnServer(employeeId: string, shot: Uint8Array, scope: RequestTokenScope): Promise<VeinMatch | null> {
  const entry = (await loadVeinModuleEntries()).find(e => e.employeeId === employeeId && e.approved)
  if (!entry) return null
  try {
    const v = await postVeinVerifyShot(employeeId, shot, scope)
    recordVeinLine(`PC VEIN SERVER11 ${v.matched ? 'OK' : 'NG'} ${entry.moduleId} RULE=${v.rule ?? '-'} SCORES=${v.scores?.join(',') ?? '-'}`)
    return v.matched ? { id: entry.moduleId, record: null } : null
  }
  catch (e) {
    recordVeinLine(`PC VEIN SERVER11 FAILED ${entry.moduleId} ${messageOf(e)}`)
    return null
  }
}

/**
 * 本人が決まっていない 1:N の照合 (血圧測定台・キオスクの指だけの入口・運行管理者の入口)。当たった ID (不一致は null) を返し、
 * 不一致は {@link VEIN_NOMATCH_RETRIES} 回までやり直す (やり直す前に `onRetry`)。照合はいつも素の `VEIN IDENTIFY`。
 * 認証ログを送るテナントだけ、承認済みの枠に当たった回を、当たった人の認証ログの件として `onAuthLog` に渡す
 * (照合の後の手入れに「認証ログだけ」の仕事として預ける。覚えから送る。Refs ippoan/alc-app#813)。不一致の回は乗務員が決まらないので送らない。
 * それ以外で、モジュールが照合の撮影を覚えに書いた回 (`lastMatch.learnedSlot`。**不一致の回も** — モジュールは自分で当てた枠の
 * 覚えに書いてから、ファームが不一致に判定し直すことがある) は、書かれた枠の持ち主と枠を `onStudyTouched` に渡す。
 * 呼び手は手入れに預け、覚えのうち持ち主の指でない件を消させる ({@link relearnOnHit}。`onAuthLog` の仕事も同じ手入れをする)。
 * 1:N には照合と別の本人確認が無いので、枠の持ち主を本人とみなして確かめる (他人の枠に当たった扱いはしない)
 */
export async function identifyVeinModuleAnyone(
  port: VeinMatchPort,
  onAgain?: () => void,
  onRetry: () => void | Promise<void> = () => {},
  scope: RequestTokenScope = 'default',
  onAuthLog: (employeeId: string, match: VeinMatch & { authLog: VeinAuthLogItem }) => void = () => {},
  onStudyTouched: (employeeId: string, slotId: number) => void = () => {},
): Promise<number | null> {
  const enabled = isAuthLogEnabled(scope)
  const read = async (): Promise<number | null> => {
    const photo = takeVeinMatchPhoto()
    const id = await port.identify(onAgain)
    reportVeinMatchEvent(port, 'identify', null, id, scope, false, photo)
    const learned = port.lastMatch?.value?.learnedSlot ?? null
    if (id !== null && await enabled) {
      const entry = (await loadVeinModuleEntries()).find(e => e.moduleId === id)
      const authLog = entry?.approved ? await plainAuthLogItem(port, id, enabled) : null
      if (entry && authLog) {
        onAuthLog(entry.employeeId, { id, record: null, studyIndex: authLog.studyIndex, authLog })
        return id
      }
    }
    if (learned !== null) {
      const owner = (await loadVeinModuleEntries()).find(e => e.moduleId === learned)
      if (owner) onStudyTouched(owner.employeeId, learned)
    }
    return id
  }
  return await retryOnVeinMiss(read, id => id === null, onRetry)
}

/** 撮ってから照合する。`KEEP` を知らないファームなら、このページの間は普通の照合 (記録なし) に戻す */
async function readKeeping(port: VeinMatchPort, onAgain?: () => void): Promise<KeepResult> {
  const identifyKeep = port.identifyKeep
  return await keepingOr(identifyKeep && (() => identifyKeep(onAgain)), async () => ({ id: await port.identify(onAgain), record: null }))
}

/** `keepRead` (撮る照合) を使い、`KEEP` を知らないファームなら、このページの間は `plain` (普通の照合) に戻す */
async function keepingOr<T>(keepRead: (() => Promise<T>) | undefined, plain: () => Promise<T>): Promise<T> {
  if (keepRead && !identifyKeepUnsupported) {
    try {
      return await keepRead()
    }
    catch (e) {
      if ((e as Error).message !== VEIN_IDENTIFY_KEEP_UNSUPPORTED) throw e
      identifyKeepUnsupported = true
      recordVeinLine('PC VEIN KEEP UNSUPPORTED')
    }
  }
  return await plain()
}

/**
 * 照合が通った人 (`employeeId`) の枠 (`match.id`) を、同じ置き方で撮った 1 本で入れ替える: サーバーで一番古い 1 本と
 * 入れ替えてこの端末の記録として預け (`…/module/devices/rotate`)、返った記録をその枠に書き戻し、対応表を新しい版にする。
 * 通るたびに入れ替わり、この端末の記録はだんだんこの端末で撮った件になる。**照合の後に裏で走らせる** (約 3 秒。画面は待たない)。
 *
 * 機体が枠を覚えごと読めれば (`VEIN SYNC READ <id> STUDY`)、覚え込みの記録も `study_record` で送る。サーバーは覚えから本人の件を
 * 選び、良くなるときだけ 1 本入れ替える (Refs ippoan/alc-app#817)。入れ替えなかった回 (`refine.replaced` が空) は枠を書き直さない
 * (覚えを残す)。どちらも `PC VEIN REFINE <id> LEARNED=<n> ACCEPTED=<n> REPLACED=<位置|-> PAIRS=<前>-><後>` を残す。
 * 読めない古いファームは今までどおり撮った 1 本だけで送る。
 *
 * 撮った記録が無い回 (素の照合で当たった回) は覚えだけで送る (`record` を省き、サーバーは覚えから選ぶだけ)。覚えも読めなければ何もしない。
 * `read` は手入れが先に読んだ覚え ({@link sendVeinStudyAuthShots}。読み直さない)。
 *
 * 投げない: 預けられなければ枠はそのまま。書き戻しに失敗したら対応表から外す
 * (次の用意がサーバーの記録を書き直す)。枠を書き直した (書きかけで止まった回を含む = 覚えが残っていない・当てにならない) なら
 * true を返す ({@link relearnOnHit} を飛ばす材料)。結果は診断ログ (`PC VEIN RECORD <id> KIND=rotated` / `PC VEIN ROTATE <id> FAILED <理由>`)
 */
export async function rotateVeinModuleRecord(
  port: VeinModulePort,
  match: VeinMatch,
  employeeId: string,
  scope: RequestTokenScope = 'default',
  read?: VeinStudyRead,
): Promise<boolean> {
  const id = match.id
  read ??= await readVeinModuleStudy(port, id)
  const study = read.kind === 'ok' ? read.study : null
  if (!match.record && !study) return false
  let saved: VeinRotateResult
  try {
    saved = await rotateVeinModuleDeviceRecord(employeeId, match.record, scope, study ?? undefined)
  }
  catch (e) {
    recordVeinLine(`PC VEIN ROTATE ${id} FAILED ${messageOf(e)}`)
    return false
  }
  // 入れ替えを止めてあるサーバー (世代): 配っている記録を返しただけなので、枠は書き直さない (覚えを残す)
  if (saved.rotated === false) return false
  // 管理者が本を抜いた記録の間、サーバーは入れ替えずに抜いた記録をそのまま返す (Refs ippoan/alc-app#745)
  const trimmed = saved.record_kind === 'trimmed'
  const refine = study && !trimmed ? saved.refine : undefined
  // 覚えから選んで入れ替えなかった: 配っている記録のままなので書き直さない (覚えを残す)
  if (refine && refine.replaced.length === 0) {
    recordVeinLine(refineLine(id, refine))
    return false
  }
  const entry = (await loadVeinModuleEntries()).find(e => e.employeeId === employeeId)
  // 書き込みが途中で落ちても、古い版を承認済みとして引かないよう先に外す
  await deleteVeinModuleEntry(employeeId)
  noteVeinSlotWrite(id)
  try {
    await port.syncWrite(id, base64ToBytes(saved.record))
  }
  catch (e) {
    recordVeinLine(`PC VEIN ROTATE ${id} FAILED ${messageOf(e)}`)
    // 書きかけで止まった: 枠の中身は分からないが、覚えの確かめはしない (次の用意が書き直す)
    return true
  }
  if (refine) recordVeinLine(refineLine(id, refine))
  else noteVeinModuleRecord(id, trimmed ? 'trimmed' : 'rotated')
  await putVeinModuleEntry({
    employeeId,
    moduleId: id,
    updatedAt: saved.updated_at,
    approved: true,
    registeredDeviceId: entry?.registeredDeviceId ?? null,
    source: trimmed ? 'trimmed' : 'own',
    lastUsedAt: Date.now(),
  })
  return true
}

/**
 * {@link readVeinModuleStudy} の結果。`ok` = 覚えごと読めた、`unsupported` = 口を持たない port・ファーム
 * (`VEIN SYNC READ … STUDY` を知らない)、`failed` = 読み取りの失敗 (RC・READ_FAIL・TIMEOUT・行の崩れ等。`reason` は短い理由)
 */
export type VeinStudyRead =
  | { kind: 'ok', study: Uint8Array }
  | { kind: 'unsupported' }
  | { kind: 'failed', reason: string }

/** 読み取りの失敗の理由を画面・返事に載せる長さに縮める */
const STUDY_FAIL_REASON_MAX = 60

/**
 * 枠 `id` を覚えごと読む。口を持たない port・ファームは `unsupported`、読めなかった回は `failed` (理由付き)。
 * 読めなかった回は `PC VEIN STUDY <id> FAILED <理由>` を残す。遠隔命令 `vein_study_check` (kiosk-remote) と
 * 照合のときの覚えの確かめ ({@link relearnOnHit}) も使う
 */
export async function readVeinModuleStudy(port: VeinModulePort, id: number): Promise<VeinStudyRead> {
  if (!port.syncReadStudy) return { kind: 'unsupported' }
  try {
    const study = await port.syncReadStudy(id)
    return study ? { kind: 'ok', study } : { kind: 'unsupported' }
  }
  catch (e) {
    const reason = messageOf(e)
    recordVeinLine(`PC VEIN STUDY ${id} FAILED ${reason}`)
    return { kind: 'failed', reason: reason.slice(0, STUDY_FAIL_REASON_MAX) }
  }
}

/**
 * {@link relearnOnHit} の結果。`clean` は書き直さなかった (悪い件が無い)、`rewrote` は書き直した
 * (`wrote`: `study` = 確かめに通った件だけ残した / `relearn` = 覚えを全部消した / `none` = 書けなかったが悪い件は無い。
 * `bad` は消した件の数、`kept` は残した件の数、`grown` は本へ移した件の数 (育てたときだけ))、`other` は他人の枠だったので全部消した、`skip` は覚えを読めなかった
 * (`reason` は読み取りの結果)、`no_owner` は枠に持ち主がいない、`failed` は書き直し・確かめの失敗
 */
export type RelearnOnHitOutcome =
  | { kind: 'clean', learned: number }
  | { kind: 'rewrote', wrote: 'study' | 'relearn' | 'none', bad: number, kept: number, grown?: number }
  | { kind: 'other' }
  | { kind: 'skip', reason: string }
  | { kind: 'no_owner' }
  | { kind: 'failed', reason: string }

/**
 * 照合で当たった枠 `slotId` の覚えを、本人 (`employeeId`。免許証などで決まった人) の照合のたびに確かめ、持ち主以外の指が
 * 覚えに入っていれば枠を書き直す (Refs ippoan/alc-app#813)。モジュールは当たるたびに当たった枠の覚えに撮影を足し、覚えだけで
 * 本人として当たる — 合わない件を残しても害しかない。
 *
 * - 枠の持ち主が `employeeId` (本人の枠に当たった): 覚えを読み ({@link readVeinModuleStudy})、サーバーに照らさせる
 *   (`checkVeinModuleStudy`、`keep` 付き)。サーバーは越えた件 (持ち主と厳しい線で合格し、他人と合わない件) を**この端末の履歴**に
 *   足し、この端末で越えた件の新しい 6 件で組んだ覚え込みの記録 (`kept_study`) を返す。書くのは、越えない件があるか
 *   (`mismatch`)、履歴の件数が今の覚えの越えた件数より多い (書き直しで消えた件を戻せる、`restore`) とき:
 *   `kept_study` を覚えごと書ければそれで ({@link relearnVeinModuleSlot} に記録と書く口を渡す)、書けない (0 件・口が無い・
 *   書き込みの失敗) なら `mismatch` だけ覚えを全部消す ({@link relearnVeinModuleSlot})。覚えを読めない古いファームは何もしない
 * - 枠の持ち主が別の人 (他人の枠に当たった): この照合で他人の指が覚えに入ったので、読まずに書き直す (覚えを全部消す)
 *
 * **照合の後に裏で走らせる** (画面は待たない)。`read` は手入れが先に読んだ覚え (読み直さない)。
 * 投げない — 失敗は診断ログ (`PC VEIN RELEARN_ON_HIT <id> FAILED <理由>`) だけ。
 * 結果は `PC VEIN RELEARN_ON_HIT <id> reason=<mismatch|restore> kept=<n> wrote=<study|relearn|none>` /
 * `… reason=other learned=- bad=-` / `… clean learned=<n>` (記録の中身・乗務員の ID は載せない)。
 * 返り値は管理者の「合わない覚えを消す」(`vein_study_prune`) が画面に出す結果 ({@link RelearnOnHitOutcome})
 */
export async function relearnOnHit(port: VeinModulePort, slotId: number, employeeId: string, scope: RequestTokenScope = 'default', preRead?: VeinStudyRead): Promise<RelearnOnHitOutcome> {
  const tag = `PC VEIN RELEARN_ON_HIT ${slotId}`
  try {
    const owner = (await loadVeinModuleEntries()).find(e => e.moduleId === slotId)
    if (!owner) return { kind: 'no_owner' }
    if (owner.employeeId !== employeeId) {
      const outcome = await relearnVeinModuleSlot(port, slotId, scope)
      const reason = 'reason=other learned=- bad=-'
      recordVeinLine(outcome.rewritten ? `${tag} ${reason}` : `${tag} ${reason} FAILED ${outcome.error}`)
      return outcome.rewritten ? { kind: 'other' } : { kind: 'failed', reason: outcome.error }
    }
    const read = preRead ?? await readVeinModuleStudy(port, slotId)
    if (read.kind !== 'ok') {
      recordVeinLine(`${tag} skip=${read.kind}`)
      return { kind: 'skip', reason: read.kind }
    }
    const checked = await checkVeinModuleStudy(employeeId, read.study, scope, { keep: true, slot: slotId })
    const passed = checked.entries.filter(x => x.owner_pass && x.others.length === 0).length
    const bad = checked.entries.length - passed
    const kept = checked.kept ?? 0
    // 育った (サーバーが越えた件を本へ移し、承認済みの新しい世代にした): 枠をその世代で書き直し、移した件は覚えから消す
    // (`kept_study` はもう移した件を含まず、登録部は新しい本)。古いサーバーは付けないので今までどおり
    const grown = checked.grown?.moved.length ?? 0
    if (bad === 0 && kept <= passed && !checked.grown) {
      recordVeinLine(`${tag} clean learned=${checked.learned}`)
      return { kind: 'clean', learned: checked.learned }
    }
    const head = `${tag} reason=${checked.grown ? 'grow' : bad > 0 ? 'mismatch' : 'restore'} kept=${kept}${checked.grown ? ` grown=${grown} gen=${checked.grown.generation}` : ''}`
    const done = (wrote: 'study' | 'relearn' | 'none', keptAfter: number): RelearnOnHitOutcome =>
      checked.grown ? { kind: 'rewrote', wrote, bad, kept: keptAfter, grown } : { kind: 'rewrote', wrote, bad, kept: keptAfter }
    let studyError = ''
    if (checked.kept_study) {
      try {
        const outcome = await relearnVeinModuleSlot(port, slotId, scope, base64ToBytes(checked.kept_study))
        if (outcome.rewritten) {
          recordVeinLine(`${head} wrote=study`)
          return done('study', kept)
        }
        studyError = outcome.error
      }
      catch (e) {
        studyError = messageOf(e)
      }
    }
    const note = studyError ? ` study=${studyError}` : ''
    if (bad === 0 && !checked.grown) {
      recordVeinLine(`${head} wrote=none${note}`)
      return { kind: 'rewrote', wrote: 'none', bad, kept }
    }
    // 覚えが残らない (書けない・残す件が無い): 配っている記録 (育てたなら新しい本) だけを書き直し、覚えは空に戻す
    const outcome = await relearnVeinModuleSlot(port, slotId, scope)
    recordVeinLine(outcome.rewritten ? `${head} wrote=relearn${note}` : `${head} wrote=none${note} FAILED ${outcome.error}`)
    return outcome.rewritten ? done('relearn', 0) : { kind: 'failed', reason: outcome.error }
  }
  catch (e) {
    recordVeinLine(`${tag} FAILED ${messageOf(e)}`)
    return { kind: 'failed', reason: messageOf(e) }
  }
}

/**
 * 照合の後の手入れで、枠 `slotId` (持ち主 `employeeId`) に預けた認証ログの件を送る (Refs ippoan/alc-app#813)。
 * 預けた後に枠が書き直された件は送らない (`PC VEIN AUTHLOG SKIP REWRITTEN <id>`。{@link veinSlotGeneration})。
 * 残りがあれば覚えを 1 回読み ({@link readVeinModuleStudy})、件ごとに `study_record` + `study_index` で送る
 * (`PC VEIN AUTHLOG OK <ms> STUDY <k>` / `PC VEIN AUTHLOG FAILED <理由>`)。読めなければ `PC VEIN AUTHLOG SKIP NO_STUDY`。
 * 送らないテナントは何もしない。返すのは読んだ覚え (入れ替え・覚えの確かめが読み直さないため。読んでいなければ undefined)。投げない
 */
export async function sendVeinStudyAuthShots(
  port: VeinModulePort,
  slotId: number,
  employeeId: string,
  items: readonly VeinAuthLogItem[],
  scope: RequestTokenScope = 'default',
): Promise<VeinStudyRead | undefined> {
  if (!await isAuthLogEnabled(scope)) return undefined
  const live = items.filter((item) => {
    if (item.generation === veinSlotGeneration(slotId)) return true
    recordVeinLine(`PC VEIN AUTHLOG SKIP REWRITTEN ${slotId}`)
    return false
  })
  if (live.length === 0) return undefined
  const read = await readVeinModuleStudy(port, slotId)
  if (read.kind !== 'ok') {
    recordVeinLine('PC VEIN AUTHLOG SKIP NO_STUDY')
    return read
  }
  for (const item of live) {
    const started = performance.now()
    try {
      await postVeinAuthShot({
        employee_id: employeeId,
        study_record: read.study,
        study_index: item.studyIndex,
        module: item.module,
        firmware: item.firmware,
        captured_at: item.captured_at,
      }, scope)
      recordVeinLine(`PC VEIN AUTHLOG OK ${Math.round(performance.now() - started)} STUDY ${item.studyIndex}`)
    }
    catch (e) {
      recordVeinLine(`PC VEIN AUTHLOG FAILED ${messageOf(e)}`)
    }
  }
  return read
}

/** 覚えから選んだ結果の診断の 1 行 (`PC VEIN REFINE <id> LEARNED=<n> ACCEPTED=<n> REPLACED=<位置|-> PAIRS=<前>-><後>`) */
function refineLine(id: number, r: VeinRotateRefine): string {
  const replaced = r.replaced.length ? r.replaced.join(',') : '-'
  return `PC VEIN REFINE ${id} LEARNED=${r.learned} ACCEPTED=${r.accepted} REPLACED=${replaced} PAIRS=${r.before_pairs ?? '-'}->${r.after_pairs ?? '-'}`
}

/**
 * モジュールが返した ID (`VEIN IDENTIFY`、不一致は null) から乗務員を引く。
 * 対応表に無い ID は不一致、承認待ちの ID は `pending` (本人確認にはしない)。社員の情報はオンラインは
 * `GET /api/employees/{id}`、ネットワークで失敗したら `getEmployees()` (Service Worker のキャッシュ) から引く。
 * `scope` はどの鍵で引くか (`syncVeinTemplates` と同じ)
 */
export async function identifyVeinModuleEmployee(moduleId: number | null, scope: RequestTokenScope = 'default'): Promise<VeinIdentifyOutcome> {
  if (moduleId === null) return { kind: 'miss' }
  try {
    const entry = (await loadVeinModuleEntries()).find(e => e.moduleId === moduleId)
    if (!entry) return { kind: 'miss' }
    await touchVeinModuleEntry(entry)
    if (!entry.approved) {
      // 名前は飾り (「○○さんは未承認」)。引けなくても未承認であることは伝える
      const pending = await findEmployee(entry.employeeId, scope).catch(() => undefined)
      return { kind: 'pending', employeeId: entry.employeeId, name: pending?.name ?? null }
    }
    const employee = await findEmployee(entry.employeeId, scope)
    if (!employee) {
      return { kind: 'error', message: '指静脈は一致しましたが、乗務員の情報が手元にありません。NFC か社員番号で進んでください' }
    }
    return { kind: 'hit', employee }
  }
  catch (e) {
    return { kind: 'error', message: `指静脈の照合に失敗しました: ${messageOf(e)}` }
  }
}

/** このページの間に引いた社員 (照合で当たった人)。2 回目からはサーバーを待たずに使い、裏で引き直す */
const employeeCache = new Map<string, ApiEmployee>()

/** @internal テスト用: 引いた社員の記憶を捨てる */
export function resetVeinEmployeeCache(): void {
  employeeCache.clear()
}

/**
 * 社員を引く。このページで一度引いた人は待たずに返し、裏で `GET /api/employees/{id}` を引き直して記憶を新しくする
 * (照合の後にサーバーを待たないため)。初めての人はオンラインは `GET /api/employees/{id}`、
 * ネットワークの失敗は `getEmployees()` (キャッシュ) から
 */
async function findEmployee(employeeId: string, scope: RequestTokenScope): Promise<ApiEmployee | undefined> {
  const cached = employeeCache.get(employeeId)
  if (cached) {
    void getEmployeeById(employeeId, scope).then((e) => { if (e) employeeCache.set(employeeId, e) }, () => {})
    return cached
  }
  const found = await fetchEmployee(employeeId, scope)
  if (found) employeeCache.set(employeeId, found)
  return found
}

/**
 * 免許証・社員番号で本人が決まった時点で、照合の後に引く社員 ({@link identifyVeinModuleEmployee}) を先に引いておく
 * (照合の後にサーバーを待たないため。Refs ippoan/alc-app#813)。投げない
 */
export function warmVeinEmployee(employeeId: string, scope: RequestTokenScope = 'default'): void {
  findEmployee(employeeId, scope).catch(() => {})
}

async function fetchEmployee(employeeId: string, scope: RequestTokenScope): Promise<ApiEmployee | undefined> {
  try {
    return await getEmployeeById(employeeId, scope)
  }
  catch (e) {
    if (!(e instanceof TypeError)) throw e
    return (await getEmployees(scope)).find(emp => emp.id === employeeId)
  }
}

/**
 * 本人が決まった人が、この端末で管理者に一時除外されている (Refs ippoan/alc-app#745)。前に登録した記録が別の人の指と
 * 合ってしまい、その人の登録を止めたため。登録し直すと除外は外れる。{@link prepareVeinModuleRecord} が投げる
 */
export class VeinModuleExcludedError extends Error {
  constructor(readonly employeeId: string) {
    super('VEIN_EXCLUDED')
    this.name = 'VeinModuleExcludedError'
  }
}

/** 対応表の 1 人をモジュールの枠ごと消す (枠を消してから表を消す。枠が消せなければ投げ、表は残す) */
async function clearVeinModuleEntry(port: VeinModulePort, entry: VeinModuleEntry): Promise<void> {
  noteVeinSlotWrite(entry.moduleId)
  await port.syncClear(entry.moduleId)
  await deleteVeinModuleEntry(entry.employeeId)
}

/**
 * 免許証・社員番号で本人が決まった乗務員の記録を、この端末のモジュールに用意して ID を返す
 * (Refs ippoan/alc-app#436: 端末に無ければ DB から取ってきて書く)。その 1 人の記録だけをサーバーから取って版を
 * 確かめ (Refs ippoan/alc-app-s3#352)、手元の対応表と版が同じならそのまま、違えば (無ければ) 書き直す。
 * 枠が埋まっていたら、一番長く使っていない人の枠を譲らせる。サーバーに承認済みの記録が無ければ null。
 * サーバーに届かないときは、手元の対応表に承認済みで在ればその ID を使う。
 * 書き込みの失敗は投げる (呼び手が顔認証などへ逃がす)。`scope` はどの鍵で取るか
 */
export async function prepareVeinModuleRecord(port: VeinModulePort, employeeId: string, scope: RequestTokenScope = 'default'): Promise<number | null> {
  const entries = await loadVeinModuleEntries()
  const own = entries.find(e => e.employeeId === employeeId)
  let template: ApiVeinModuleRecord | undefined
  try {
    const got = await getVeinModuleTemplateOrExclusion(employeeId, { scope })
    if (got.excluded) {
      // 管理者がこの端末でこの人を外した: 手元の枠を消して、登録し直しを促す (呼び手が理由を出す)
      // 消せなくても (次の同期が消す) 除外は伝える
      if (own) await clearVeinModuleEntry(port, own).catch(err => console.warn('[vein] 除外された人をモジュールから消せませんでした:', err))
      throw new VeinModuleExcludedError(employeeId)
    }
    if (got.trimmed) trimmedEmployeeIds.add(employeeId)
    else trimmedEmployeeIds.delete(employeeId)
    template = got.template
  }
  catch (e) {
    if (!(e instanceof TypeError)) throw e
    if (!own?.approved) return null
    await touchVeinModuleEntry(own)
    return own.moduleId
  }
  if (!template) return null
  // その場の記録 (native) は、同じ版でも混ぜた記録とは中身が違う: 設定が native なら残し、mixed なら書き直す
  if (own?.approved && (keepsOwnRecordOver(own, template) || (own.updatedAt === template.updated_at && !own.native))) {
    // 出どころを持たない古い対応表にも残す (どの端末の記録を置いているかの診断用)
    await touchVeinModuleEntry(own.native ? own : { ...own, source: serverRecordKind(template) })
    return own.moduleId
  }
  const slot = allocateOrEvictVeinModuleId(entries, employeeId)
  if (slot === null) throw new Error('モジュールの ID が空いていません (10〜100)')
  // 書き込みが途中で落ちても、古い版・譲らせた人を承認済みとして引かないよう先に外す
  if (own) await deleteVeinModuleEntry(employeeId)
  if (slot.evicted) await deleteVeinModuleEntry(slot.evicted.employeeId)
  await writeVeinModuleServerRecord(port, slot.id, template, scope)
  return slot.id
}

/**
 * サーバーの承認済みの記録 `template` を枠 `id` に書き、対応表にその人の承認済みとして入れる (1 人分の用意と、
 * 登録で「今の記録を残す」を選んだときの書き戻し。Refs ippoan/alc-app-s3#390)。書き込みの失敗は投げる
 */
export async function writeVeinModuleServerRecord(port: Pick<VeinModulePort, 'syncWrite'>, id: number, template: ApiVeinModuleRecord, scope: RequestTokenScope = 'default'): Promise<void> {
  await port.syncWrite(id, base64ToBytes(template.record))
  reportVeinSyncWrite(template, id, scope)
  noteVeinModuleRecord(id, serverRecordKind(template))
  await putVeinModuleEntry({
    employeeId: template.employee_id,
    moduleId: id,
    updatedAt: template.updated_at,
    approved: true,
    registeredDeviceId: template.registered_device_id ?? null,
    source: serverRecordKind(template),
    lastUsedAt: Date.now(),
    generation: template.generation,
  })
}

/** {@link relearnVeinModuleSlot} の結果。書けなかった理由は `error` (`no_owner` / `no_record` / 覚えごと書く口を持たない `unsupported`) */
export type VeinRelearnResetOutcome =
  | { rewritten: true, employeeId: string }
  | { rewritten: false, error: 'no_owner' | 'no_record' | 'unsupported', employeeId?: string }

/**
 * 枠 `id` の覚えを消す (Refs ippoan/alc-app#813)。モジュールは照合で当たるたびに当たった枠の覚えに撮影を足し、
 * 覚えだけで本人として当たる。枠を書き直すと覚えは 0 に戻るので、**対応表のその枠の持ち主の記録**を
 * {@link prepareVeinModuleRecord} と同じ取り方 (`getVeinModuleTemplateOrExclusion`) で
 * サーバーから取り、`syncWrite` で**同じ枠**に書き直す。枠の番号も持ち主も変えない (対応表は版・出どころだけ新しくする)。
 * 持ち主がいなければ `no_owner`、承認済みの記録が取れない (この端末で除外中を含む) なら `no_record` で何も書かない。
 * 書き込み・取得の失敗は投げる。診断ログに `PC VEIN RELEARN_RESET <id>` を 1 行 (記録の中身・乗務員の ID は載せない)。
 *
 * `study` (覚え込みの記録。登録部は配っている記録と同じ) を渡すと、配っている記録の代わりに `syncWriteStudy` で覚えごと書く
 * ({@link relearnOnHit})。対応表の扱い (書きかけ対策・書き終えた後の版) は同じで、版は配っている記録の版のまま。口を持たない
 * port・ファームは `unsupported` で何も書かない (`PC VEIN RELEARN_RESET` は全部消すときだけ)
 */
export async function relearnVeinModuleSlot(port: VeinModulePort, id: number, scope: RequestTokenScope = 'default', study?: Uint8Array): Promise<VeinRelearnResetOutcome> {
  const owner = (await loadVeinModuleEntries()).find(e => e.moduleId === id)
  if (!owner) return { rewritten: false, error: 'no_owner' }
  const got = await getVeinModuleTemplateOrExclusion(owner.employeeId, { scope })
  const template = got.excluded ? undefined : got.template
  if (!template) return { rewritten: false, error: 'no_record', employeeId: owner.employeeId }
  const unsupported = { rewritten: false, error: 'unsupported', employeeId: owner.employeeId } as const
  let write: () => Promise<boolean>
  if (!study) {
    recordVeinLine(`PC VEIN RELEARN_RESET ${id}`)
    write = async () => {
      await port.syncWrite(id, base64ToBytes(template.record))
      reportVeinSyncWrite(template, id, scope)
      return true
    }
  }
  else if (port.syncWriteStudy) {
    const writeStudy = port.syncWriteStudy
    write = () => writeStudy(id, study)
  }
  else {
    return unsupported
  }
  const { native: _native, recordHash: _recordHash, ...rest } = owner
  noteVeinSlotWrite(id)
  try {
    if (!await write()) return unsupported
  }
  catch (e) {
    // 書きかけの枠を「版が同じ」で残さない: 版を空にして、次の同期・用意が同じ枠に書き直すようにする
    await putVeinModuleEntry({ ...rest, updatedAt: '' }).catch(() => {})
    throw e
  }
  noteVeinModuleRecord(id, serverRecordKind(template))
  // 書き直した記録はサーバーの記録 (その場で撮った記録ではない)。持ち主・枠・承認・最後に使った時刻はそのまま
  await putVeinModuleEntry({
    ...rest,
    updatedAt: template.updated_at,
    registeredDeviceId: template.registered_device_id ?? null,
    source: serverRecordKind(template),
    generation: template.generation,
  })
  return { rewritten: true, employeeId: owner.employeeId }
}

/** 配られた記録の hash (alc-vein-worker の `record_hash` と同じ式): base64 の文字列の SHA-256 の先頭 6 バイトの 16 進 12 文字 */
export async function veinRecordHash(record: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(record)))
  return Array.from(digest.slice(0, 6), b => b.toString(16).padStart(2, '0')).join('')
}

/**
 * 枠に書き直したことをサーバーへ報告する (管理者の人ごとのタブが「各端末に届いたか」を見る元。Refs ippoan/alc-app#745)。
 * 待たずに投げ、失敗はログ 1 行だけ (同期を止めない)。送るのは hash と版・枠・時刻だけで、記録は送らない
 */
function reportVeinSyncWrite(t: ApiVeinModuleRecord, slot: number, scope: RequestTokenScope | undefined): void {
  void sendVeinSyncReport({ employeeId: t.employee_id, slot, updatedAt: t.updated_at, hash: () => veinRecordHash(t.record) }, new Date().toISOString(), scope, false)
}

/** 報告 1 件の中身。`hash` は端末の枠に置いた記録の hash (配った記録なら `veinRecordHash(t.record)`、その場の記録なら対応表に持たせた値) */
interface VeinSyncReportItem {
  employeeId: string
  slot: number
  /** 端末が持つ記録の版 */
  updatedAt: string
  hash: () => Promise<string>
}

/** バイト列の記録 (その場で撮った記録) の hash。サーバーへ送った base64 の文字列と同じ式で数える */
export function veinBytesHash(record: Uint8Array): Promise<string> {
  let binary = ''
  for (const b of record) binary += String.fromCharCode(b)
  return veinRecordHash(btoa(binary))
}

/**
 * この端末で撮って枠に書いた記録 (登録・取り直し・足す) を、書いた直後に報告する。待たずに投げ、失敗はログ 1 行だけ。
 * `recordHash` は {@link veinBytesHash}。同じ値を対応表 (`recordHash`) にも持たせ、以後の同期の報告に使う
 */
export function reportVeinEnrolledRecord(employeeId: string, slot: number, recordHash: string, updatedAt: string, scope: RequestTokenScope | undefined): void {
  void sendVeinSyncReport({ employeeId, slot, updatedAt, hash: () => Promise.resolve(recordHash) }, new Date().toISOString(), scope, false)
}

/** 報告を 1 件送る (`skipIfReported` なら同じ hash を報告済みのとき送らない)。送れたときだけ「報告済み」を覚える (失敗は握りつぶし、次の同期で送り直す)。**投げない** */
async function sendVeinSyncReport(item: VeinSyncReportItem, writtenAt: string, scope: RequestTokenScope | undefined, skipIfReported: boolean): Promise<void> {
  try {
    const hash = await item.hash()
    if (skipIfReported && readVeinSyncReported(scope)[item.employeeId] === hash) return
    await postVeinDeviceSyncReport({ employee_id: item.employeeId, slot: item.slot, record_hash: hash, record_updated_at: item.updatedAt, written_at: writtenAt }, scope)
    markVeinSyncReported(item.employeeId, hash, scope)
  }
  catch (e) {
    console.warn('[vein] 書き直しの報告を送れませんでした (同期は続ける):', e)
  }
}

/** 最後に報告した (乗務員 → hash) を持つ localStorage の鍵。端末の鍵の種類 (scope) ごとに別の端末なので分ける */
const SYNC_REPORTED_KEY = 'alc-vein-sync-reported'

function readVeinSyncReported(scope: RequestTokenScope | undefined): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(`${SYNC_REPORTED_KEY}:${scope ?? 'default'}`) ?? '{}')
    return parsed && typeof parsed === 'object' ? parsed as Record<string, string> : {}
  }
  catch {
    return {}
  }
}

function markVeinSyncReported(employeeId: string, hash: string, scope: RequestTokenScope | undefined): void {
  try {
    localStorage.setItem(`${SYNC_REPORTED_KEY}:${scope ?? 'default'}`, JSON.stringify({ ...readVeinSyncReported(scope), [employeeId]: hash }))
  }
  catch {
    // 覚えられなくても続ける (次の同期でもう一度送るだけ)
  }
}

/**
 * 同期で書き直しが要らなかった人 (端末の版 = サーバーの版) の報告。管理画面の「人 x 端末」が「報告なし」のまま残らないようにする。
 * すでに同じ hash を報告済みなら送らない。照合・書き込みの邪魔をしないよう、同期が終わったあとに 1 件ずつ順に送る (待たない)。
 * 対応表に書いた時刻は無いので `written_at` は記録の版を使う
 */
function reportVeinSyncUnchanged(items: VeinSyncReportItem[], scope: RequestTokenScope | undefined): void {
  if (items.length === 0) return
  void (async () => {
    for (const item of items) await sendVeinSyncReport(item, item.updatedAt, scope, true)
  })()
}

let lastModuleSyncedAt: number | null = null
let moduleSyncing = false

/**
 * サーバーの承認済みの記録と端末のモジュールを揃える。モジュールがつながっているときだけ動く
 * (呼ぶかどうかは呼び手が `usesVeinModule` で決める)。`ifOlderThanMs` を渡すと、前回の同期からその時間がたっていなければ何もしない。
 *
 * 1 人ずつ書く・消す。1 人の失敗はその人を飛ばして続ける (次の同期で取り直す)。**投げない**
 * (今の `syncVeinTemplates` と同じ流儀)。最後まで回ったら true
 */
export async function syncVeinModule(port: VeinModulePort, opts: { ifOlderThanMs?: number; scope?: RequestTokenScope } = {}): Promise<boolean> {
  if (!port.isConnected.value || moduleSyncing) return false
  if (opts.ifOlderThanMs !== undefined && lastModuleSyncedAt !== null && Date.now() - lastModuleSyncedAt < opts.ifOlderThanMs) {
    return false
  }
  moduleSyncing = true
  const stat = { written: 0, cleared: 0, unchanged: 0, full: 0, failed: 0 }
  const sameVersion: VeinSyncReportItem[] = []
  try {
    const { templates, excluded_employee_ids: excludedIds = [], trimmed_employee_ids: trimmedIds = [] } = await getVeinModuleTemplates(opts.scope)
    trimmedEmployeeIds.clear()
    for (const id of trimmedIds) trimmedEmployeeIds.add(id)
    const entries = new Map((await loadVeinModuleEntries()).map(e => [e.employeeId, e]))
    const listed = new Set(templates.map(t => t.employee_id))

    // 管理者がこの端末で外した人 (Refs ippoan/alc-app#745): 承認状態・その場の記録かに関係なく枠を消す。
    // 記録が別の人の指と合ってしまうので、残すとその人の登録が止まり続ける
    for (const employeeId of excludedIds) {
      const entry = entries.get(employeeId)
      if (!entry) continue
      try {
        await clearVeinModuleEntry(port, entry)
        entries.delete(employeeId)
        stat.cleared += 1
      }
      catch (e) {
        stat.failed += 1
        console.warn('[vein] 除外された人をモジュールから消せませんでした (次の同期で取り直す):', e)
      }
    }

    // 一覧から消えた (承認の取り消し・削除・退職) 乗務員をモジュールから消す。承認待ちは一覧に
    // 載らないので残す (この端末で登録して承認を待っている人)
    //
    // その場で撮った記録 (native) の人は、別の端末で登録し直して承認待ちになっただけなら消さない
    // (Refs ippoan/alc-app-s3#352)。その場の記録はモジュールの中で登録したので、静脈 (FV) と指紋互換 (FP) の
    // 両方を持つが、外へ読み出して書き戻せるのは FV だけ。一度消すと FP が戻らず、同じ記録を書き直しても
    // 通りにくくなる (2026-11-06、開発端末で 10 回中 7 回落ちた)。承認待ちかを確かめられないときも残す
    let pending: Promise<Set<string> | null> | null = null
    const pendingIds = () => (pending ??= getPendingVeinModuleTemplates(opts.scope)
      .then(list => new Set(list.map(p => p.employee_id)))
      .catch(() => null))
    for (const entry of [...entries.values()]) {
      if (!entry.approved || listed.has(entry.employeeId)) continue
      if (keepsOnSpotRecord(entry)) {
        const ids = await pendingIds()
        if (ids === null || ids.has(entry.employeeId)) {
          stat.unchanged += 1
          continue
        }
      }
      try {
        await clearVeinModuleEntry(port, entry)
        entries.delete(entry.employeeId)
        stat.cleared += 1
      }
      catch (e) {
        stat.failed += 1
        console.warn('[vein] モジュールから消せませんでした (次の同期で取り直す):', e)
      }
    }

    for (const t of templates) {
      const current = entries.get(t.employee_id)
      // この端末で登録した承認待ちの世代 (`pending_own`): 照合には使わないので、枠は書き直さない。手元の記録が同じ版なら承認待ちのまま
      // 持ち続け (登録した端末が自分の記録を失わない)、違うなら手元の承認済みの記録を残す。承認されると、同じ版が承認済みで配られ、
      // 下の分岐が承認済みにする。承認待ちを承認済みと取り違えない (Refs ippoan/alc-app#745)
      if (t.generation_state === 'pending_own') {
        stat.unchanged += 1
        continue
      }
      // この端末で足した指を「その場で撮った記録」のまま使う設定: サーバーの版が変わっても書き換えない
      // (管理者が本を抜いた記録は除く — 書き直して紛れた本を端末から消す)
      if (current && keepsOwnRecordOver(current, t)) {
        // この端末で登録した記録が承認された (サーバーが配る版が、この端末で登録した版と同じ): 対応表も承認済みにする。
        // 版が違う (この端末の分は承認待ちで、サーバーは別の承認済みの記録を配っている) なら承認待ちのまま
        if (!current.approved && current.updatedAt === t.updated_at) {
          await putVeinModuleEntry({ ...current, approved: true, registeredDeviceId: t.registered_device_id ?? null, generation: t.generation })
        }
        // 書き直さないので、端末が実際に持っている記録 (書いたときに対応表へ持たせた hash) を報告する。サーバーが配る記録と
        // 違えば管理画面は本当に違うと見せる。hash の無い古い対応表は報告しない (枠を読むと照合の邪魔になる)
        // hash の無い古い対応表でも、版がサーバーの配る版と同じなら、端末が預けてサーバーが配っている記録と同じなので配った記録の hash を報告する
        const held = current.recordHash
        if (held) sameVersion.push({ employeeId: t.employee_id, slot: current.moduleId, updatedAt: current.updatedAt, hash: () => Promise.resolve(held) })
        else if (current.updatedAt === t.updated_at) sameVersion.push({ employeeId: t.employee_id, slot: current.moduleId, updatedAt: current.updatedAt, hash: () => veinRecordHash(t.record) })
        stat.unchanged += 1
        continue
      }
      // native の記録は版が同じでも混ぜた記録とは中身が違うので、設定が mixed なら書き直す (下へ進む)
      if (current?.updatedAt === t.updated_at && !current.native) {
        // この端末で登録した記録が承認された: モジュールには既に在る。登録した端末もサーバーの値に合わせる
        const registeredDeviceId = t.registered_device_id ?? null
        if (!current.approved || (current.registeredDeviceId ?? null) !== registeredDeviceId) {
          await putVeinModuleEntry({ ...current, approved: true, registeredDeviceId, generation: t.generation })
        }
        sameVersion.push({ employeeId: t.employee_id, slot: current.moduleId, updatedAt: t.updated_at, hash: () => veinRecordHash(t.record) })
        stat.unchanged += 1
        continue
      }
      const id = allocateVeinModuleId([...entries.values()], t.employee_id)
      // 枠が埋まっている: 書かずに飛ばす (免許証・社員番号で決まったときに prepareVeinModuleRecord が枠を譲らせて書く)
      if (id === null) {
        stat.full += 1
        continue
      }
      try {
        // 書き込みが途中で落ちても、古い版を承認済みとして引かないよう先に外す
        if (current) await deleteVeinModuleEntry(current.employeeId)
        entries.delete(t.employee_id)
        await port.syncWrite(id, base64ToBytes(t.record))
        reportVeinSyncWrite(t, id, opts.scope)
        noteVeinModuleRecord(id, serverRecordKind(t))
        const entry = {
          employeeId: t.employee_id,
          moduleId: id,
          updatedAt: t.updated_at,
          approved: true,
          registeredDeviceId: t.registered_device_id ?? null,
          source: serverRecordKind(t),
          lastUsedAt: current?.lastUsedAt,
          generation: t.generation,
        }
        await putVeinModuleEntry(entry)
        entries.set(t.employee_id, entry)
        stat.written += 1
      }
      catch (e) {
        stat.failed += 1
        console.warn('[vein] モジュールへ書けませんでした (次の同期で取り直す):', e)
      }
    }
    lastModuleSyncedAt = Date.now()
    reportVeinSyncUnchanged(sameVersion, opts.scope)
    console.info(`[vein] モジュール同期 完了 書き込み=${stat.written} 消去=${stat.cleared} 変更なし=${stat.unchanged} 枠なし=${stat.full} 失敗=${stat.failed} 対象=${templates.length}`)
    return true
  }
  catch (e) {
    console.warn('[vein] モジュールの同期に失敗:', e)
    return false
  }
  finally {
    moduleSyncing = false
  }
}
