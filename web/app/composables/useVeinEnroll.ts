/**
 * 指静脈の登録手順 (Refs ippoan/vein-match#20)。顔登録画面 (`pages/register.vue`) と
 * 血圧測定タブの指静脈登録 (`components/VeinRegistration.vue`) が同じ手順を使う。
 *
 * 端末は Vein Station (kind `timecard` の vein build)。CoreS3/警告デバイス/測定台と
 * 同じ調停 (useSerialArbiter) を通るので、ここでは接続だけ持てば足りる — ポートの探索・
 * `DEVICE timecard` の判定は arbiter 側。unmount で release/disconnect しないのは
 * NfcStatus.vue と同じ理由 (Refs ippoan/rust-alc-api#644): 画面遷移のたびに開き直すと
 * ESP32-S3 を再起動させうる。
 *
 * 手順は「案内 PLACE → 1 回目 → 案内 AGAIN → 2 回目 → 保存 → 案内 ENROLLED」(chara の経路)。
 * 失敗したら案内 FAILED を鳴らし、理由を `error` に出す。
 *
 * **`usesVeinModule` が真の端末 (今はすべて) は、照合をモジュールに任せる経路で登録する** (M-b、
 * Refs ippoan/alc-app#436): 案内 PLACE → モジュールの ID (その人の ID、無ければ 10〜100 の空き) に
 * `VEIN ENROLL <id> 1` で 1 枚ずつ撮り、撮るごとに本人の他の枚・他の人の記録と採点して悪い枚を抜く
 * (`utils/vein-enroll-score.ts`。Refs ippoan/alc-app#745)。良い枚が 6 枚そろったら 1 つの記録に組み直し、モジュールへ書き、
 * サーバーへ預ける → 手元の対応表に「承認待ち」で入れる → 案内 ENROLLED。撮るのは合計 10 回まで (そろわなければ失敗)。
 * 6 枚がそろったら組み、確かめの照合を 1 回ずつ撮る (記録に入れない)。新しい記録が {@link VEIN_ENROLL_CONFIRM_STREAK} 回続けて
 * 合格したら終える。外れたらその撮影を 6 つの位置それぞれに入れて組み直し (記録に入れていない確かめの撮影で測り、組み直す前より
 * 悪くならなければ入れる)、数え直す。撮る総数の上限に届いても続けて合格しなければ、今の記録 (承認済み。あれば) と新しい記録の
 * 照合を出して「それでも登録する」「今の記録を残す」を選ばせる (`strictChoice` / `chooseStrict`。`baselineCompare` が結果の画面の
 * 1 行。Refs ippoan/alc-app-s3#390)。
 *
 * **登録のたびに、読み取りの前に同意を取る** (点呼の告示が求める事前の同意。`utils/biometric-consent`)。画面は
 * `consented` が偽の間は同意の画面 (`BiometricConsent`) を出し、同意したら `agreeConsent` を呼ぶ。`enroll` は
 * 同意していなければ何もしない。同意した版は登録の要求に載せ、サーバーが登録ごとに記録する。`reset` で同意も外す。
 */

import { bytesToBase64, getEmployeeById, getVeinModuleTemplateOrExclusion, getVeinModuleTemplates, postVeinEnrollCollision, postVeinEnrollReport, putVeinModuleRecord, putVeinTemplate, apiErrorCode, apiErrorMessage, type ApiVeinModuleRecord, type RequestTokenScope, type VeinEnrollCollisionSent, type VeinEnrollReport, type VeinEnrollReportRival, type VeinModuleRegistered } from '~/utils/api'
import { deleteVeinModuleEntry, loadVeinModuleEntries, putVeinModuleEntry, type VeinModuleEntry } from '~/utils/vein-db'
import { allocateOrEvictVeinModuleId, base64ToBytes, forgetVeinRecordTrimmed, noteVeinEnrollApproval, noteVeinEnrollNear, noteVeinModuleRecord, reportVeinEnrolledRecord, usesVeinModule, veinBytesHash, VEIN_IDENTIFY_KEEP_UNSUPPORTED, writeVeinModuleServerRecord } from '~/utils/vein-module'
import { VEIN_RC_REPLACE, VEIN_RECORD_BROKEN, VEIN_REPLACE_FINGER_NOTICE } from '~/composables/useVeinSerial'
import { veinEnrollLevel } from '~/utils/vein-security-level'
import { readVeinEnrollLine } from '~/utils/vein-enroll-line'
import { composeVeinEnrollRecord, rebuildVeinEnrollRecord, screenVeinEnrollOthers, veinEnrollJudgeLog, VEIN_ENROLL_CONFIRM_FAIL_LIMIT, VEIN_ENROLL_CONFIRM_STREAK, VEIN_ENROLL_FIRST_BATCH, VEIN_ENROLL_KEEP, VEIN_ENROLL_MAX_SHOTS, VEIN_ENROLL_TOTAL_SHOTS_MAX, VEIN_ENROLL_TOTAL_TRIES_MAX, VeinEnrollScorer, type VeinEnrollCompare, type VeinEnrollOther, type VeinEnrollOtherScore, type VeinEnrollRecordJudge, type VeinEnrollRemoved, type VeinEnrollShot } from '~/utils/vein-enroll-score'
import { loadVeinWasm } from '~/utils/vein-match'
import { KIOSK_REMOTE_LOG_REASON } from '~/utils/kiosk-remote'
import { appendDiag } from '~/utils/serialDiagLog'
import { recordVeinLine } from '~/utils/vein-line-log'
import { enqueueVeinTend } from '~/utils/vein-tend-queue'
import { failureStatus } from '~/utils/employee-lookup-messages'
import { BIOMETRIC_CONSENT_VERSION } from '~/utils/biometric-consent'

/** モジュールの ID が空いていない / サーバーの上限 (409) */
export const VEIN_ENROLL_FULL_MESSAGE = 'これ以上登録できません'
/** 置き直しの照合が外れた (`ERR VEIN RETAKE`)。自動では繰り返さない */
export const VEIN_ENROLL_RETAKE_MESSAGE = 'もう一度、最初から登録してください'
/** 他の人の記録を取れなかった (採点できないので撮り始めない) */
export const VEIN_ENROLL_OTHERS_UNAVAILABLE_MESSAGE = '他の人の記録を取れなかったので、登録を始められません。通信を確かめて、もう一度登録してください'
/** 最大回数まで撮っても、本人の指として合う枚が足りなかった */
export const VEIN_ENROLL_NOT_ENOUGH_MESSAGE = `${VEIN_ENROLL_MAX_SHOTS} 回撮っても、合う指の撮影が ${VEIN_ENROLL_KEEP} 枚そろいませんでした。指を奥までまっすぐ置き、毎回同じ置き方で、もう一度最初から登録してください`
/** 同じ、他の人と似た撮影が混ざっていた */
export const VEIN_ENROLL_NEAR_OTHER_MESSAGE = `${VEIN_ENROLL_MAX_SHOTS} 回撮っても、他の人と似ていない指の撮影が ${VEIN_ENROLL_KEEP} 枚そろいませんでした。管理者に相談してください`
/**
 * 登録の失敗の文言の最後に付ける案内 (失敗の種類を問わない。重複 RC=0A も)。指が太く写りが薄い人は
 * 人差し指・中指で重複検査に止められ続け、薬指で通った。`veinErrorMessage` には入れない (追加の端末でも使うため)。
 * Refs ippoan/alc-app#953
 */
export const VEIN_ENROLL_RETRY_HINT = '通らないときは薬指で登録してください'

/** 置き直しの合図 (`EVT VEIN FINGER`) を待つ上限 (ミリ秒)。来なければその回も撮れなかったと数える */
export const VEIN_ENROLL_FINGER_WAIT_MS = 15_000
/** ファームが指の見張りを非対応と名乗ったとき (`EVT VEIN FINGER UNSUPPORTED`)、合図の代わりに待つ時間 (ミリ秒) */
export const VEIN_ENROLL_FINGER_WAIT_UNSUPPORTED_MS = 3_000
/** 撮れなかった回がこの回数続いたら登録を止める (撮れた回で数え直す) */
export const VEIN_ENROLL_NO_CAPTURE_LIMIT = 3
/** 撮れなかった回が続いて止めたときの文言 */
export const VEIN_ENROLL_NO_CAPTURE_MESSAGE = '指が読み取れません。別の指 (中指か薬指) を、指先が奥に当たるまで入れて、登録し直してください'
/** 確かめの照合が続けて不合格で止めたときの文言 ({@link VEIN_ENROLL_CONFIRM_FAIL_LIMIT}) */
export const VEIN_ENROLL_CONFIRM_FAIL_MESSAGE = '指の置き方が毎回少し違うため、登録を確かめられませんでした。指の付け根まで奥に、まっすぐ置き直して、最初からやり直してください。'
/** ほかの画面の登録が走っている間に登録を押した (同時に 1 つだけ) */
export const VEIN_ENROLL_BUSY_MESSAGE = 'ほかの画面で登録の途中です。終わってから、もう一度登録してください'

/** 置き直しを待ってから撮る撮れなかった理由 (`NO_FINGER`・`RC=11`・`RC=09`) */
function needsReplace(reason: string): boolean {
  return reason === 'NO_FINGER' || VEIN_RC_REPLACE.test(reason)
}

/**
 * 走っている登録の番号 (画面をまたいで 1 つだけ。部品を閉じても登録は終わりまで走るので、開き直した画面の 2 つ目を止める。
 * Refs ippoan/alc-app-s3#390)
 */
let activeEnrollRun: string | null = null

/** 撮れなかった回の続き具合 (置き直しを待つか・続けて撮れなかった回数) */
interface ReplaceState {
  wait: boolean
  misses: number
}

/** 撮れた (または置き直しの要らない失敗だった) ので、次はふだんどおり撮り、撮れなかった回を数え直す */
function resetReplace(replace: ReplaceState): void {
  replace.wait = false
  replace.misses = 0
}

/** 抜いた枚の記録 (`PC VEIN ENROLL SCORE` の `bad=`): `<撮った順>:self` / `<撮った順>:other:<相手の枠>` を , でつなぐ。無ければ - */
function badList(removed: readonly VeinEnrollRemoved[]): string {
  return removed.length === 0 ? '-' : removed.map(r => r.reason === 'other' ? `${r.id}:other:${r.slot}` : `${r.id}:self`).join(',')
}

/** 1 枚撮るごとの採点の行 (登録の番号・残っている枚数・今回抜いた枚・ここまでに撮った回数)。氏名・乗務員の id は書かない */
function scoreLine(run: string, kept: number, removed: readonly VeinEnrollRemoved[], total: number): string {
  return `PC VEIN ENROLL SCORE run=${run} n=${kept} bad=${badList(removed)} total=${total}`
}

/** 撮影の明るさ (`VEIN CAPLOG` の最後の Gray) がこれ未満なら暗い (静脈が写らない回は 20〜30 台。撮れる回は 39〜120 — 39〜41 は 2026-12-11 の測定台 1 回の登録 6 枚がすべて合格した実測。36〜38 は実測なし) */
export const VEIN_BRIGHTNESS_DARK_BELOW = 35
/** これを超えたら明るすぎる (指が窓を覆いきれず外の光が入る回は 180〜250) */
export const VEIN_BRIGHTNESS_BRIGHT_ABOVE = 170

/** 撮影の明るさの段階 */
export type VeinBrightnessLevel = 'dark' | 'ok' | 'bright'

/** 撮影の明るさ (Gray) → 段階 */
export function veinBrightnessLevel(gray: number): VeinBrightnessLevel {
  if (gray < VEIN_BRIGHTNESS_DARK_BELOW) return 'dark'
  if (gray > VEIN_BRIGHTNESS_BRIGHT_ABOVE) return 'bright'
  return 'ok'
}

/** 段階ごとの画面の文言 (置き方の案内) */
export const VEIN_BRIGHTNESS_TEXT: Record<VeinBrightnessLevel, string> = {
  dark: '暗い — 押しつけすぎず、指の力を抜いて置いてください',
  ok: 'ちょうどよい',
  bright: '明るすぎる — 指を奥まで入れて、窓をすき間なく覆ってください',
}

/** 重複 (`RC=0A`) で止まった後、相手を確かめるために同じ指を読み直す案内 */
export const VEIN_ENROLL_COLLISION_RETRY_NOTICE = '同じ指をもう一度置いてください'

/**
 * 重複の相手が分かったときの文言 (Refs ippoan/alc-app#745)。`name` は相手の氏名 (引けなければ null)、
 * `noRecipients` は知らせる管理者が居なかった (`reason: no_recipients`)
 */
export function veinEnrollCollisionMessage(name: string | null, noRecipients: boolean): string {
  const who = name ? `${name} さん` : '別の人'
  const told = noRecipients ? '管理者に連絡してください' : '管理者に知らせました'
  return `${who}の登録と一致したため登録できませんでした。${told}。管理者が対応したら、もう一度登録してください`
}

/**
 * モジュールが返した理由のコード (`RC=<hex2>`) のうち、意味が分かっているもの → 画面の文言。
 * 11 / 09 は照合の撮り直しの理由 (`EVT VEIN AGAIN <理由>`) と同じコード
 */
const VEIN_RC_MESSAGES: Record<string, string> = {
  '11': '静脈が写りませんでした。指を奥までまっすぐ置き、動かさずに、もう一度登録してください',
  '09': '途中で違う指が置かれました。同じ指で、もう一度最初から登録してください',
  // 登録しようとした指が、既に別の ID に登録されている (ファームの重複検査。Refs ippoan/alc-app#558)
  '0A': 'この指は、この端末にすでに別の登録があります。別の人として登録されていないか、指を確かめてください',
}

/** ERR VEIN の理由 (useVeinSerial が message に載せる) / 422 の message (apiErrorMessage) を拾う */
export function veinErrorMessage(e: unknown): string {
  const api = apiErrorMessage(e)
  if (api) return api
  const raw = e instanceof Error ? e.message : '指静脈登録エラー'
  const rc = /^RC=([0-9A-Fa-f]{2})$/.exec(raw)?.[1]?.toUpperCase()
  // 調べるときのためにコードは残す
  return rc && VEIN_RC_MESSAGES[rc] ? `${VEIN_RC_MESSAGES[rc]} (RC=${rc})` : raw
}

/** 登録の途中経過 (終わりの結果のメール `POST /api/vein/enroll-reports` の材料。登録 1 回ごとに作り直す) */
interface EnrollTrail {
  /**
   * 登録 1 回ごとの番号 (UUID)。この回の `PC VEIN ENROLL <種類>` の行すべてに `run=` で入れ、結果の報告の `run_id` にも載せる。
   * 報告 (サーバーが失敗を 24 時間置く) と機体ログの行を結ぶため (Refs ippoan/alc-app-s3#390)
   */
  runId: string
  captured: number
  kept: number
  /** 比べる相手から外した人数 (開始時の検査の前は null) */
  skipped: number | null
  /** 失敗の理由 (採点で止めた失敗と重複の失敗だけ。それ以外は Error の文言) */
  reason: string | null
  removed: Map<number, VeinEnrollRemoved>
  near: { shot: number; score: VeinEnrollOtherScore }[]
  /** この回に撮った枚の記録 (抜いた枚も。撮った順)。失敗の報告の `shot_images` にだけ載せる。ログ・画面には出さない */
  images: { n: number; shot: string }[]
}

const newTrail = (): EnrollTrail => ({ runId: crypto.randomUUID(), captured: 0, kept: 0, skipped: null, reason: null, removed: new Map(), near: [], images: [] })

/** メールに載せる参考 (NEAR) の上限 (サーバーの上限 100 の内) */
const REPORT_NEAR_MAX = 50
/** 失敗の報告に載せる撮った枚の上限 (撮る総数の上限と同じ。サーバーの枚ごとの判定の上限 20 の内) */
export const REPORT_SHOT_IMAGES_MAX = VEIN_ENROLL_TOTAL_SHOTS_MAX

/** 確かめの照合が続けて合格せず選ばせたまま返事が無ければ、登録しないで止める (ミリ秒) */
export const VEIN_ENROLL_CHOICE_TIMEOUT_MS = 60_000
/** 選ばせたまま返事が無く止めたときの文言 */
export const VEIN_ENROLL_CHOICE_TIMEOUT_MESSAGE = '選ぶ時間が過ぎたので登録しませんでした。もう一度最初から登録してください'

/** 「今の記録を残す」を選んで登録しなかったときの文言 (Refs ippoan/alc-app-s3#390) */
export const VEIN_ENROLL_KEEP_OLD_MESSAGE = '今の記録のまま残しました。新しい登録はしていません'

/** 画面で選ばせたときの返事 (`keep_old` は今の記録があるときだけ) */
export type VeinEnrollChoice = 'retry' | 'register' | 'keep_old'

/**
 * 画面で選ばせる中身 (確かめの照合が撮る総数の上限までに続けて合格しなかったとき)。`compare` は記録に入れていない確かめの撮影での
 * 今の記録 (無ければ null。null なら「今の記録を残す」は出さない) と新しい記録の判定。`canRetry` はまだ撮れる (撮る総数・置く回数の
 * 上限に届いていない) とき
 */
export interface VeinEnrollStrictChoice {
  canRetry: boolean
  compare: VeinEnrollCompare
}

/** 6 枚がそろった後の確かめの間の値 (記録に入れる枚・撮った数・置いた回数 (撮影の失敗も)・記録に入れていない確かめの撮影・撮った確かめの撮影の数) */
interface ConfirmState {
  kept: VeinEnrollShot[]
  captured: number
  tries: number
  checks: VeinEnrollShot[]
  confirms: number
  /** 撮れなかった回の続き具合 (6 枚を撮る間から引き継ぐ) */
  replace: ReplaceState
}

/** 相手の点数 (乗務員 id が無い相手は載せない = null) */
function reportRival(employeeId: string | undefined, scores: readonly number[] | undefined, coarse: number | null | undefined): VeinEnrollReportRival | null {
  if (!employeeId || !scores) return null
  return { employee_id: employeeId, scores: [scores[0]!, scores[1]!, scores[2]!], coarse: coarse ?? null }
}

/** 途中経過から結果のメールの本文を組む (`failure` が null なら成功) */
function buildEnrollReport(employeeId: string, trail: EnrollTrail, failure: { error: unknown } | null, outcome: VeinEnrollReport['outcome'] | null): VeinEnrollReport {
  const report: VeinEnrollReport = { result: failure === null ? 'success' : 'failure', employee_id: employeeId, run_id: trail.runId }
  if (failure !== null) {
    report.reason = trail.reason ?? (failure.error instanceof Error ? failure.error.message : String(failure.error)).replace(/\s*[\r\n]+\s*/g, ' ').slice(0, 64)
    // 失敗の理由を後から確かめるため、撮った枚を全部 (抜いた枚も) 添える。成功のときは送らない
    report.shot_images = trail.images.slice(0, REPORT_SHOT_IMAGES_MAX)
  }
  if (trail.captured > 0) {
    report.shots = trail.captured
    report.kept = trail.kept
    report.line = readVeinEnrollLine()
    report.shot_results = Array.from({ length: trail.captured }, (_, i) => {
      const n = i + 1
      const gone = trail.removed.get(n)
      if (!gone) return { n, verdict: 'ok' as const }
      if (gone.reason === 'self') return { n, verdict: 'self' as const }
      const rival = reportRival(gone.employeeId, gone.scores, gone.coarse)
      // 相手の乗務員 id が無い (loadOthers は必ず付ける) ときは、メールに出せないので「自分の他の枚と合わない」に倒す
      return rival ? { n, verdict: 'other' as const, rival } : { n, verdict: 'self' as const }
    })
    report.near = trail.near.flatMap(({ shot, score }) => {
      const rival = reportRival(score.employeeId, score.scores, score.coarse)
      return rival ? [{ shot, ...rival }] : []
    }).slice(0, REPORT_NEAR_MAX)
  }
  if (trail.skipped !== null) report.others_skipped = trail.skipped
  if (failure === null && outcome) report.outcome = outcome
  return report
}

/** `scope`: 送る鍵 (運行管理者席の画面は `'manager-device'`。省略は今までどおり) */
export function useVeinEnroll(opts: { scope?: RequestTokenScope } = {}) {
  const scope = opts.scope ?? 'default'
  const veinSerial = useVeinSerial()
  const securityLevel = useVeinSecurityLevel()
  const registering = ref(false)
  const error = ref<string | null>(null)
  const registered = ref(false)
  /**
   * 登録の扱い (モジュールに登録したとき。Refs ippoan/alc-app-s3#352)。`pending` = 乗務員の記録として承認待ち /
   * `auto_approved` = 承認済みの記録と合い、この端末の記録として自動で承認 / `device_pending` = この端末の分だけ承認待ち
   * (ほかの端末では今までの承認済みの記録のまま使える)。chara の登録・まだ登録していないときは null
   */
  const outcome = ref<'pending' | 'auto_approved' | 'device_pending' | null>(null)
  /** 登録の途中の案内 (置き直し)。終わったら null */
  const notice = ref<string | null>(null)
  /** 今の人が同意の画面で同意したか (`reset` で外す) */
  const consented = ref(false)
  /** 重複 (`RC=0A`) で止まった登録の Error。文言に相手の氏名が入るので、機体ログには文言を書かない */
  const collisions = new WeakSet<Error>()
  /**
   * 1 回の撮影だけの失敗 (`NO_FINGER`・`RC=<hex>`・相手の分からない `RC=0A`)。登録は止めず、そろった枚を残して次を撮る
   * (合計 {@link VEIN_ENROLL_MAX_SHOTS} 回まで。失敗の案内音は鳴らさない)
   */
  const shotMisses = new WeakSet<Error>()
  /** 採点で止めた登録の Error (`PC VEIN ENROLL FAIL` を別に残すので、`FAILED` の行は重ねない) */
  const scoreFailures = new WeakSet<Error>()
  /** 撮った枚ごとの判定 (登録の間だけ。画面が ○/× を出す)。`state`: ok = 本人の他の枚と合う / pending = まだ決められない / ng = 抜いた (`reason`) / check = 照合の撮影 (記録に入れていない) */
  const shots = ref<{ n: number; state: 'ok' | 'ng' | 'pending' | 'check'; reason: 'self' | 'other' | null }[]>([])
  /** あと何枚で足りるか (残した枚が {@link VEIN_ENROLL_KEEP} 枚そろうまで) */
  const remaining = ref(VEIN_ENROLL_KEEP)
  /** 直前の 1 回の撮影の明るさ (撮れなかった回も。ファームが `VEIN CAPLOG` を出さなければ null) */
  const brightness = ref<{ gray: number; level: VeinBrightnessLevel } | null>(null)
  /** 確かめの照合が続けて合格しなかったときに選ばせている間だけ値がある (画面が「それでも登録する」「今の記録を残す」を出す) */
  const strictChoice = ref<VeinEnrollStrictChoice | null>(null)
  /** 選ばせている間の返事の受け口 (`reject` は中断。{@link abortStrictChoice}) */
  let pendingChoice: { resolve: (choice: VeinEnrollChoice) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout>; trail: EnrollTrail } | null = null
  /** 選ばせている間に画面を変えた・離れたので止めた登録の Error (画面に失敗の文言を出さない) */
  const silentAborts = new WeakSet<Error>()
  /** 「今の記録を残す」で止めた登録の Error (枠は今の記録に書き戻してあるので空けない。失敗の案内音・薬指の案内は出さない) */
  const keptOld = new WeakSet<Error>()
  /** 止める前に今の記録を枠へ書き戻した登録の Error (枠を空けない。「今の記録を残す」と、確かめの不合格続きで止めたとき) */
  const restoredOld = new WeakSet<Error>()
  /** 登録の終わりの、記録に入れていない確かめの撮影での今の記録 (無ければ null) と新しい記録の照合 (結果の画面の 1 行) */
  const baselineCompare = ref<VeinEnrollCompare | null>(null)
  /** 確かめの照合の間だけ値がある: 新しい記録が続けて合格した回数 (画面が「確かめ k/3」を出す) */
  const confirmStreak = ref<number | null>(null)

  onMounted(() => veinSerial.connect())
  // 選ばせたまま画面を離れたら、待ちを解いて登録しないで止める (登録の間だけの厳しさも戻す)
  onBeforeUnmount(() => abortStrictChoice('unmount'))

  /** ボタンを押せない理由。`null` なら押せる */
  const disabledReason = computed<string | null>(() => {
    if (!veinSerial.isSupported) return 'この端末は WebSerial に対応していません'
    if (!veinSerial.isConnected.value) return 'Vein Station (指静脈読み取り端末) が接続されていません'
    return null
  })

  /**
   * 登録の間だけモジュールを厳しくする設定か (「登録のときだけ 2」。Refs ippoan/alc-app#745)。真のとき画面は
   * ふだんの厳しさ (1) で登録する口も出す (2 で登録できない人のため)
   */
  const strictEnroll = computed(() => usesVeinModule() && veinEnrollLevel(securityLevel.setting.value) !== null)

  /** `opts.loose`: 登録の間も厳しくせず、ふだんの厳しさのまま登録する */
  async function enroll(employeeId: string, opts: { loose?: boolean } = {}): Promise<void> {
    if (!consented.value || disabledReason.value || registering.value) return
    if (activeEnrollRun !== null) {
      recordVeinLine(`PC VEIN ENROLL BUSY run=${activeEnrollRun}`)
      error.value = VEIN_ENROLL_BUSY_MESSAGE
      return
    }
    registering.value = true
    error.value = null
    outcome.value = null
    brightness.value = null
    baselineCompare.value = null
    const trail = newTrail()
    activeEnrollRun = trail.runId
    try {
      // 登録の間だけモジュールを厳しくする (設定が「登録のときだけ 2」のとき。Refs ippoan/alc-app#745)
      if (usesVeinModule()) await (opts.loose ? enrollToModule(employeeId, trail) : securityLevel.duringEnroll(() => enrollToModule(employeeId, trail)))
      else await enrollChara(employeeId)
      await veinSerial.say('ENROLLED')
      registered.value = true
      reportEnroll(employeeId, trail, null)
      // 成功の画面は待たせない (失敗は従来どおり終わりまで待つ)
      void uploadVeinLog()
    } catch (e) {
      // 重複の文言は相手の氏名を含むので、理由は印だけにする
      if (collisions.has(e as Error)) trail.reason = 'collision'
      reportEnroll(employeeId, trail, { error: e })
      if (keptOld.has(e as Error)) error.value = VEIN_ENROLL_KEEP_OLD_MESSAGE
      else if (!silentAborts.has(e as Error)) error.value = `${veinErrorMessage(e)}\n${VEIN_ENROLL_RETRY_HINT}`
      // 画面の文言は次の操作で消えるので、調べられるよう残す (氏名・社員 id・記録の中身は出さない)。
      // 診断ログ (`alc_serial_diag`) は現場の PC の localStorage で、後から読める
      const status = failureStatus(e) ?? '-'
      const code = apiErrorCode(e) ?? '-'
      const msg = `[vein] 登録に失敗: ${e instanceof Error ? e.message : String(e)}`
      console.warn(`${msg} (status=${status} code=${code})`)
      appendDiag(msg)
      // 機体ログ (R2 の device-log) にも理由を残す (Refs ippoan/alc-app#813)。重複 (0A) の文言は相手の氏名を含むので
      // 文言の代わりに `RC=0A` とだけ書く
      const detail = collisions.has(e as Error) ? 'RC=0A' : (e instanceof Error ? e.message : String(e)).replace(/\s*[\r\n]+\s*/g, ' ').slice(0, 160)
      if (!scoreFailures.has(e as Error)) recordVeinLine(`PC VEIN ENROLL FAILED run=${trail.runId} STATUS=${status} CODE=${code} ${detail}`)
      if (!keptOld.has(e as Error)) {
        try { await veinSerial.say('FAILED') } catch { /* 案内の失敗は握り潰す (登録失敗の表示が主) */ }
      }
      // 機体を使う段は終わったので、上げる間に次の登録を止めない
      activeEnrollRun = null
      // 失敗はどんな理由でも、溜めた指静脈の行を R2 の device-log へすぐ上げる (後から読めるように)
      await uploadVeinLog()
    } finally {
      notice.value = null
      confirmStreak.value = null
      registering.value = false
      // 失敗の後は上げる前に外してある (その間に始まった次の登録の印は消さない)
      if (activeEnrollRun === trail.runId) activeEnrollRun = null
    }
  }

  /**
   * 溜めた指静脈の行を R2 の device-log へすぐ上げる (成功・失敗とも。後から読めるように)。Vein Station が無ければ飛ばす。
   * 上げられなくても登録の成否は変えない。遅く読むのは、この composable の読み込みで useVeinLogUpload の auto-import が
   * 先に解決されないようにするため
   */
  async function uploadVeinLog(): Promise<void> {
    if (!veinSerial.isConnected.value) return
    try {
      await (await import('~/composables/useVeinLogUpload')).useVeinLogUpload().upload(KIOSK_REMOTE_LOG_REASON)
    }
    catch (e) {
      recordVeinLine(`PC VEIN LOGUPLOAD FAILED ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  /**
   * 登録の終わりの結果 (成功・失敗とも) を管理者へメールで知らせる ({@link postVeinEnrollReport})。**待たない・投げない**
   * (登録を遅らせない。失敗・古いサーバーの 404 は診断ログ `PC VEIN ENROLLREPORT FAILED <理由>` だけ。reportVeinMatchEvent と同じ流儀)
   */
  function reportEnroll(employeeId: string, trail: EnrollTrail, failure: { error: unknown } | null): void {
    void (async () => {
      try {
        await postVeinEnrollReport(buildEnrollReport(employeeId, trail, failure, outcome.value), scope)
      }
      catch (e) {
        recordVeinLine(`PC VEIN ENROLLREPORT FAILED run=${trail.runId} ${(e instanceof Error ? e.message : String(e)).replace(/\s*[\r\n]+\s*/g, ' ').slice(0, 120)}`)
      }
    })()
  }

  /** 今の経路: 特徴量を 2 回読んでサーバーへ */
  async function enrollChara(employeeId: string): Promise<void> {
    await veinSerial.say('PLACE')
    const first = await veinSerial.capture()
    await veinSerial.say('AGAIN')
    const second = await veinSerial.capture()
    await putVeinTemplate(employeeId, [first, second], BIOMETRIC_CONSENT_VERSION, scope)
  }

  /**
   * 他の人の承認済みの記録を全員分取る (登録の間だけメモリに持つ。保存しない)。本人の記録は除く (登録し直し)。
   * `slotOf` は乗務員 id → モジュールの枠 (ログに書く相手の枠。対応表に無ければ null)
   */
  async function loadOthers(employeeId: string, slotOf: ReadonlyMap<string, number>, trail: EnrollTrail): Promise<VeinEnrollOther[]> {
    let templates
    try {
      templates = (await getVeinModuleTemplates(scope)).templates
    }
    catch (e) {
      recordVeinLine(`PC VEIN ENROLL FAIL run=${trail.runId} reason=others_unavailable`)
      trail.reason = 'others_unavailable'
      throw scoreFailure(VEIN_ENROLL_OTHERS_UNAVAILABLE_MESSAGE, e)
    }
    return templates
      .filter(t => t.employee_id !== employeeId)
      .map(t => ({ slot: slotOf.get(t.employee_id) ?? null, emp: t.employee_id.slice(0, 8), employeeId: t.employee_id, record: base64ToBytes(t.record) }))
  }

  /** 採点で止めた失敗の Error (機体ログには `PC VEIN ENROLL FAIL` を別に残すので、`FAILED` の行は重ねない) */
  function scoreFailure(message: string, cause?: unknown): Error {
    const err = new Error(message, { cause })
    scoreFailures.add(err)
    return err
  }

  /**
   * 撮った枚の見え方を作り直す (抜いた枚は × と理由、残した枚は本人の他の枚と合えば ○、まだなら判定待ち、
   * 記録に入れていない照合の撮影 (`checks`) は「確認の撮影」)
   */
  function showShots(captured: number, kept: readonly VeinEnrollShot[], scorer: VeinEnrollScorer, removed: ReadonlyMap<number, VeinEnrollRemoved>, checks: readonly VeinEnrollShot[]): void {
    const verdicts = new Map(scorer.judge(kept, false).map(v => [v.id, v]))
    shots.value = Array.from({ length: captured }, (_, i) => {
      const n = i + 1
      const gone = removed.get(n)
      if (gone) return { n, state: 'ng', reason: gone.reason }
      if (checks.some(c => c.id === n)) return { n, state: 'check', reason: null }
      return { n, state: verdicts.get(n)?.self === 'ok' ? 'ok' : 'pending', reason: null }
    })
    remaining.value = Math.max(0, VEIN_ENROLL_KEEP - kept.length)
  }

  /**
   * モジュールの経路: 1 枚ずつ `VEIN ENROLL <id> 1` で撮って採点し、良い枚が {@link VEIN_ENROLL_KEEP} 枚そろったら 1 つの記録に
   * 組み直してモジュールへ書き、サーバーへ預け、対応表に承認待ちで入れる (Refs ippoan/alc-app#745)。撮るのは合計
   * {@link VEIN_ENROLL_MAX_SHOTS} 回まで。そろわなければ失敗 (何も預けない)
   */
  async function enrollToModule(employeeId: string, trail: EnrollTrail): Promise<void> {
    // 枠が埋まっていたら一番長く使っていない人の枠を譲らせる (その人は次に来たときに書き直す)
    const entries = await loadVeinModuleEntries()
    const slot = allocateOrEvictVeinModuleId(entries, employeeId)
    if (slot === null) throw new Error(VEIN_ENROLL_FULL_MESSAGE)
    const id = slot.id
    // 他の人の記録と wasm は撮り始める前に用意する (取れなければ、今ある本人の記録を外さず何も始めない)
    const loaded = await loadOthers(employeeId, new Map(entries.map(e => [e.employeeId, e.moduleId])), trail)
    await loadVeinWasm()
    // 登録し直しが要る人 (記録の中で合わない本が 3 本以上) は、誰の指にも合ってしまうので比べる相手から外す。開始時に 1 回だけ
    notice.value = '準備中…'
    await new Promise(resolve => setTimeout(resolve, 0))
    const { kept: others, skipped } = screenVeinEnrollOthers(loaded)
    notice.value = null
    recordVeinLine(`PC VEIN ENROLL OTHERS run=${trail.runId} kept=${others.length} skipped=${skipped}`)
    trail.skipped = skipped
    const scorer = new VeinEnrollScorer(others, readVeinEnrollLine())
    // 今の記録 (承認済み) は、登録の終わりに照合が今より良くなるかを比べる基準 (Refs ippoan/alc-app-s3#390)
    const baseline = await loadBaseline(employeeId)
    // 登録し直しはモジュールの記録が置き換わる。承認前の記録を承認済みとして引かないよう先に外す
    await deleteVeinModuleEntry(employeeId)
    if (slot.evicted) await deleteVeinModuleEntry(slot.evicted.employeeId)
    shots.value = []
    remaining.value = VEIN_ENROLL_KEEP
    let kept: VeinEnrollShot[] = []
    let record: Uint8Array
    try {
      const removedAll = trail.removed
      let captured = 0
      // 撮影の失敗 ({@link shotMisses}) も含めて置いた回数。上限はこちらで数える
      let tries = 0
      const replace: ReplaceState = { wait: false, misses: 0 }
      while (kept.length < VEIN_ENROLL_KEEP) {
        if (tries >= VEIN_ENROLL_MAX_SHOTS) throw notEnoughGood(kept.length, tries, removedAll, trail)
        const n = captured + 1
        tries++
        const miss = (reason: string) => recordVeinLine(`PC VEIN ENROLL MISS run=${trail.runId} try=${tries} kept=${kept.length} reason=${reason}`)
        if (!await beforeShot(replace, n, tries === 1, trail)) {
          miss('NO_FINGER_WAIT')
          countReplaceMiss(replace, kept.length, tries, trail)
          continue
        }
        let shot: VeinEnrollShot
        try {
          shot = await captureShot(id, n, employeeId, entries, trail)
        }
        catch (e) {
          if (!shotMisses.has(e as Error)) throw e
          miss((e as Error).message)
          noteShotMiss(replace, e as Error, kept.length, tries, trail)
          continue
        }
        resetReplace(replace)
        captured = n
        trail.captured = n
        trail.images.push({ n, shot: bytesToBase64(shot.record) })
        kept.push(shot)
        // 他の人に合う枚は撮った時点で抜く。本人どうしの比較で抜くのは、最初の枚数を撮ってから
        const pruned = scorer.prune(kept, captured >= VEIN_ENROLL_FIRST_BATCH)
        kept = pruned.kept
        for (const r of pruned.removed) removedAll.set(r.id, r)
        trail.kept = kept.length
        recordVeinLine(scoreLine(trail.runId, kept.length, pruned.removed, captured))
        // 誰と似ていたか (氏名は書かない。乗務員 id の頭で日報・管理画面から引ける)
        for (const r of pruned.removed) {
          if (r.reason === 'other') recordVeinLine(`PC VEIN ENROLL OTHER run=${trail.runId} shot=${r.id} slot=${r.slot} emp=${r.emp} scores=${r.scores?.join(',')} coarse=${r.coarse} rule=${readVeinEnrollLine()}`)
        }
        // 厳しい線には届かなかったが規則は越えた相手 (参考。抜かない)
        for (const near of scorer.nearOthers(n)) {
          recordVeinLine(`PC VEIN ENROLL NEAR run=${trail.runId} shot=${n} emp=${near.emp} scores=${near.scores.join(',')} coarse=${near.coarse ?? '-'}`)
          trail.near.push({ shot: n, score: near })
        }
        showShots(captured, kept, scorer, removedAll, [])
      }
      // 組んで、記録に入れない確かめの照合で 3 回続けて合格するまで確かめる (外れたら組み直す。Refs ippoan/alc-app-s3#390)
      const state: ConfirmState = { kept, captured, tries, checks: [], confirms: 0, replace }
      record = await confirmRecord(state, id, employeeId, entries, baseline, trail, scorer)
      for (const c of state.checks) trail.removed.set(c.id, { id: c.id, reason: 'self' })
      kept = state.kept
      captured = state.captured
      notice.value = null
      // 組んだ記録をモジュールへ書く (撮った最後の 1 枚が枠に残っているので、置き換える)
      await veinSerial.syncWrite(id, record)
      recordVeinLine(`PC VEIN ENROLL DONE run=${trail.runId} kept=${kept.length} shots=${captured} LINE=${readVeinEnrollLine()}`)
    }
    catch (e) {
      // 途中の 1 枚だけの記録・書きかけの記録はモジュールに残さない (消せなくても照合は対応表で外れる)。
      // 今の記録を書き戻して止めた (「今の記録を残す」・確かめの不合格続き) ときは空けない
      if (!restoredOld.has(e as Error)) await veinSerial.syncClear(id).catch(() => {})
      throw e
    }
    let saved: VeinModuleRegistered
    try {
      saved = await putVeinModuleRecord(employeeId, record, BIOMETRIC_CONSENT_VERSION, scope)
    }
    catch (e) {
      // サーバーが預からなかった記録はモジュールに残さない (消せなくても照合は対応表で外れる)
      await veinSerial.syncClear(id).catch(() => {})
      if (apiErrorCode(e) === 'too_many_module_records') throw new Error(VEIN_ENROLL_FULL_MESSAGE)
      throw e
    }
    // 自動承認ならすぐ本人確認に使える。この端末で撮った枚から組んだ記録なので native
    // (同期が書き直して、この端末の撮った枚を他の端末の記録に置き換えないための印。Refs ippoan/alc-app-s3#352)
    const approved = saved.approved === true
    // 枠に書いた記録の hash も残し、同期が「端末が持っている記録」として報告できるようにする。書いた直後にも報告する
    const recordHash = await veinBytesHash(record)
    await putVeinModuleEntry({ employeeId, moduleId: id, updatedAt: saved.updated_at, approved, native: true, recordHash, generation: saved.generation })
    noteVeinModuleRecord(id, 'native')
    reportVeinEnrolledRecord(employeeId, id, recordHash, saved.updated_at, scope)
    // 登録し直したので、管理者が本を抜いた記録はサーバーでも外れる。登録し直しの案内も止める (Refs ippoan/alc-app#745)
    forgetVeinRecordTrimmed(employeeId)
    void noteVeinEnrollNear(id, saved.near, trail.runId)
    noteVeinEnrollApproval(id, saved, trail.runId)
    outcome.value = !saved.device_record ? 'pending' : approved ? 'auto_approved' : 'device_pending'
  }

  /**
   * 6 枚で組んだ記録を、確かめの照合 (1 回ずつ撮り、記録に入れない) で確かめる (Refs ippoan/alc-app-s3#390)。撮影ごとに新しい記録
   * (と今の記録) を記録全体として厳しい線で判定し、新しい記録が {@link VEIN_ENROLL_CONFIRM_STREAK} 回続けて合格したら組んだ記録を返す。
   * 外れたら、その撮影を候補に組み直す ({@link rebuildVeinEnrollRecord}。測りは記録に入れていない他の確かめの撮影)。入れても入れなくても
   * 数え直す。撮る総数・置く回数の上限に届いたら選ばせる ({@link chooseAtLimit})。新しい記録が {@link VEIN_ENROLL_CONFIRM_FAIL_LIMIT}
   * 回続けて不合格なら (組み直しが採られたら数え直す) 上限まで撮らずに止める ({@link stopConfirmFail})
   */
  async function confirmRecord(state: ConfirmState, id: number, employeeId: string, entries: readonly VeinModuleEntry[], baseline: Awaited<ReturnType<typeof loadBaseline>>, trail: EnrollTrail, scorer: VeinEnrollScorer): Promise<Uint8Array> {
    let record = await composeVeinEnrollRecord(state.kept)
    let streak = 0
    let failStreak = 0
    confirmStreak.value = 0
    while (streak < VEIN_ENROLL_CONFIRM_STREAK) {
      if (!canTakeMore(state)) return await chooseAtLimit(state, id, record, baseline, trail, scorer)
      const n = state.captured + 1
      state.tries++
      const miss = (reason: string) => recordVeinLine(`PC VEIN ENROLL MISS run=${trail.runId} confirm=${state.confirms + 1} kept=${state.kept.length} reason=${reason}`)
      if (!await beforeShot(state.replace, n, false, trail)) {
        miss('NO_FINGER_WAIT')
        countReplaceMiss(state.replace, state.kept.length, state.tries, trail)
        continue
      }
      let shot: VeinEnrollShot
      try {
        shot = await captureShot(id, n, employeeId, entries, trail)
      }
      catch (e) {
        if (!shotMisses.has(e as Error)) throw e
        miss((e as Error).message)
        noteShotMiss(state.replace, e as Error, state.kept.length, state.tries, trail)
        continue
      }
      resetReplace(state.replace)
      state.captured = n
      state.confirms++
      trail.captured = n
      trail.images.push({ n, shot: bytesToBase64(shot.record) })
      const next = scorer.judgeRecord(record, [shot])
      const pass = next.passes === 1
      streak = pass ? streak + 1 : 0
      const shotLog = (j: VeinEnrollRecordJudge) => `${j.passes === 1 ? 'pass' : 'fail'}:${j.worst ?? '-'}`
      recordVeinLine(`PC VEIN ENROLL CONFIRM run=${trail.runId} shot=${n} new=${shotLog(next)} old=${baseline === null ? '-' : shotLog(scorer.judgeRecord(baseline.bytes, [shot]))} streak=${streak}`)
      if (!pass) {
        // 外れた撮影を候補に組み直す。測りは記録に入れていない他の確かめの撮影 (この撮影は除く)
        const rebuilt = await rebuildVeinEnrollRecord(scorer, state.kept, shot, state.checks, record)
        const best = rebuilt.best
        const judged = best === null ? '' : ` new=${veinEnrollJudgeLog(best.judge)}`
        recordVeinLine(`PC VEIN ENROLL SWAP run=${trail.runId} shot=${n} replace=${rebuilt.chosen ? best!.replaced : '-'} cur=${veinEnrollJudgeLog(rebuilt.current)}${judged}${rebuilt.reject === null ? '' : ` reason=${rebuilt.reject}`}`)
        if (rebuilt.chosen) {
          state.kept = best!.kept
          record = best!.record
          trail.removed.set(best!.replaced, { id: best!.replaced, reason: 'self' })
          // 記録が変わったので、続けての不合格は数え直す
          failStreak = 0
        }
        else {
          state.checks.push(shot)
          failStreak++
        }
      }
      else {
        state.checks.push(shot)
        failStreak = 0
      }
      confirmStreak.value = streak
      showShots(n, state.kept, scorer, trail.removed, state.checks)
      if (failStreak >= VEIN_ENROLL_CONFIRM_FAIL_LIMIT) await stopConfirmFail(state, id, baseline, trail)
    }
    const cmp = finishCompare(state, record, baseline, trail, scorer)
    baselineLine(cmp, 'new', state, trail)
    baselineCompare.value = cmp
    return record
  }

  /**
   * 確かめの終わりに、記録に入れていない確かめの撮影の全部で今の記録 (無ければ null) と新しい記録を判定する。各枚の中央値も
   * `PC VEIN ENROLL CHECK` に残す (測りとして)
   */
  function finishCompare(state: ConfirmState, record: Uint8Array, baseline: Awaited<ReturnType<typeof loadBaseline>>, trail: EnrollTrail, scorer: VeinEnrollScorer): VeinEnrollCompare {
    notice.value = null
    const medians = scorer.checkMedians(state.kept, state.checks)
    recordVeinLine(`PC VEIN ENROLL CHECK run=${trail.runId} med=${state.kept.map(s => `${s.id}:${medians.get(s.id) ?? '-'}`).join(',')}`)
    return { old: baseline === null ? null : scorer.judgeRecord(baseline.bytes, state.checks), next: scorer.judgeRecord(record, state.checks) }
  }

  /** 確かめの終わりの行 (`PC VEIN ENROLL BASELINE`。今の記録が無ければ old=-) */
  function baselineLine(cmp: VeinEnrollCompare, pick: 'new' | 'old' | 'none', state: ConfirmState, trail: EnrollTrail): void {
    recordVeinLine(`PC VEIN ENROLL BASELINE run=${trail.runId} old=${cmp.old === null ? '-' : veinEnrollJudgeLog(cmp.old)} new=${veinEnrollJudgeLog(cmp.next)} pick=${pick} confirm=${state.confirms}`)
  }

  /**
   * 撮る総数・置く回数の上限に届いても続けて合格しなかった: 今の記録と新しい記録の照合を出して選ばせる。「それでも登録する」なら
   * 新しい記録を返す。「今の記録を残す」なら今の記録を枠に書き戻して止める (組んだ記録は預けない)
   */
  async function chooseAtLimit(state: ConfirmState, id: number, record: Uint8Array, baseline: Awaited<ReturnType<typeof loadBaseline>>, trail: EnrollTrail, scorer: VeinEnrollScorer): Promise<Uint8Array> {
    const cmp = finishCompare(state, record, baseline, trail, scorer)
    const choice = await askStrictChoice({ canRetry: canTakeMore(state), compare: cmp }, trail)
    baselineLine(cmp, choice === 'keep_old' ? 'old' : 'none', state, trail)
    baselineCompare.value = cmp
    if (choice !== 'keep_old') return record
    trail.reason = 'keep_old'
    const err = scoreFailure(VEIN_ENROLL_KEEP_OLD_MESSAGE)
    keptOld.add(err)
    await restoreBaseline(id, baseline!, err)
    throw err
  }

  /**
   * 確かめの照合が {@link VEIN_ENROLL_CONFIRM_FAIL_LIMIT} 回続けて不合格: 登録しないで止める。今の記録がある人 (登録し直し) は
   * 今の記録を枠に書き戻して残す。無い人 (初めての登録) は撮れなかったときと同じく枠を空けて終わる
   */
  async function stopConfirmFail(state: ConfirmState, id: number, baseline: Awaited<ReturnType<typeof loadBaseline>>, trail: EnrollTrail): Promise<never> {
    recordVeinLine(`PC VEIN ENROLL FAIL run=${trail.runId} reason=confirm_fail kept=${state.kept.length} total=${state.tries} kept_old=${baseline === null ? 0 : 1}`)
    trail.reason = 'confirm_fail'
    const err = scoreFailure(VEIN_ENROLL_CONFIRM_FAIL_MESSAGE)
    if (baseline !== null) await restoreBaseline(id, baseline, err)
    throw err
  }

  /**
   * 撮った最後の 1 枚が枠に残っているので、今の記録を枠に書き戻す (対応表も承認済みで入れ直す)。`err` で止めるときに枠を空けない印を付ける
   */
  async function restoreBaseline(id: number, baseline: NonNullable<Awaited<ReturnType<typeof loadBaseline>>>, err: Error): Promise<void> {
    await writeVeinModuleServerRecord(veinSerial, id, baseline.template, scope)
    restoredOld.add(err)
  }

  /**
   * その人の承認済みの今の記録 (この端末に配られている記録。1 人分の用意と同じ取り方)。初回・この端末で除外中・取れないときは
   * null (比べない。今までどおり)
   */
  async function loadBaseline(employeeId: string): Promise<{ template: ApiVeinModuleRecord; bytes: Uint8Array } | null> {
    try {
      const got = await getVeinModuleTemplateOrExclusion(employeeId, { scope })
      return got.template && !got.excluded ? { template: got.template, bytes: base64ToBytes(got.template.record) } : null
    }
    catch {
      return null
    }
  }

  /** まだ照合の撮影を撮れるか (撮る総数 {@link VEIN_ENROLL_TOTAL_SHOTS_MAX}・置く回数 {@link VEIN_ENROLL_TOTAL_TRIES_MAX} の上限に届いていない) */
  function canTakeMore(state: ConfirmState): boolean {
    return state.captured < VEIN_ENROLL_TOTAL_SHOTS_MAX && state.tries < VEIN_ENROLL_TOTAL_TRIES_MAX
  }

  /**
   * 確かめの照合が続けて合格しなかったときに画面で選ばせ、返事を待つ ({@link chooseStrict})。返事は `PC VEIN ENROLL CHOICE` に残す。
   * {@link VEIN_ENROLL_CHOICE_TIMEOUT_MS} の間に返事が無い・reset・画面を離れたときは登録しないで止める ({@link abortStrictChoice})
   */
  async function askStrictChoice(ask: VeinEnrollStrictChoice, trail: EnrollTrail): Promise<VeinEnrollChoice> {
    const choice = await new Promise<VeinEnrollChoice>((resolve, reject) => {
      pendingChoice = { resolve, reject, timer: setTimeout(() => abortStrictChoice('timeout'), VEIN_ENROLL_CHOICE_TIMEOUT_MS), trail }
      strictChoice.value = ask
    })
    recordVeinLine(`PC VEIN ENROLL CHOICE run=${trail.runId} ${choice}`)
    return choice
  }

  /** 選ばせている待ちを解いて片付ける (選ばせていなければ null) */
  function takePendingChoice(): NonNullable<typeof pendingChoice> | null {
    const pending = pendingChoice
    if (pending === null) return null
    clearTimeout(pending.timer)
    pendingChoice = null
    strictChoice.value = null
    return pending
  }

  /**
   * 選ばせている待ちを中断し、登録しないで止める (自動で「このまま登録する」を選ばない)。後始末 (枠を空ける・登録の間だけの
   * 厳しさを戻す) は登録の失敗と同じ道を通る。reset・画面を離れたときは画面に失敗の文言を出さない
   */
  function abortStrictChoice(reason: 'reset' | 'unmount' | 'timeout'): void {
    const pending = takePendingChoice()
    if (pending === null) return
    recordVeinLine(`PC VEIN ENROLL CHOICE run=${pending.trail.runId} abort reason=${reason}`)
    pending.trail.reason = `choice_${reason}`
    const err = scoreFailure(VEIN_ENROLL_CHOICE_TIMEOUT_MESSAGE)
    if (reason !== 'timeout') silentAborts.add(err)
    pending.reject(err)
  }

  /**
   * 選ばせている画面の返事 (`retry` = もう一度撮る / `register` = それでも登録する / `keep_old` = 今の記録を残す)。選ばせていないとき・
   * 撮る総数の上限に届いて `retry` できないとき・今の記録が無いのに `keep_old` のときは何もしない
   */
  function chooseStrict(choice: VeinEnrollChoice): void {
    const ask = strictChoice.value
    if (ask === null || (choice === 'retry' && !ask.canRetry) || (choice === 'keep_old' && ask.compare.old === null)) return
    takePendingChoice()!.resolve(choice)
  }

  /**
   * 撮る前の案内。直前が撮れなかった (置き直しを待つ) なら、置き直しの案内を出して指の合図 (`EVT VEIN FINGER`) を
   * {@link VEIN_ENROLL_FINGER_WAIT_MS} まで待ち、来たら音を鳴らさずにそのまま撮る (ファームが見張りを非対応と名乗っていれば
   * {@link VEIN_ENROLL_FINGER_WAIT_UNSUPPORTED_MS} 待って撮る)。ふだんは今までどおり PLACE / AGAIN を鳴らす。
   * 撮らない (待ちが切れた) なら false
   */
  async function beforeShot(replace: ReplaceState, n: number, first: boolean, trail: EnrollTrail): Promise<boolean> {
    if (!replace.wait) {
      notice.value = first ? null : `もう一度置いてください (${n} 枚目)`
      if (first) await veinSerial.say('PLACE')
      else await veinSerial.say('AGAIN').catch(() => {})
      return true
    }
    // 撮れなかった (`NO_FINGER`・`RC=11`・`RC=09`) 後は、置かれたままの指をモジュールが新しく置かれたと見ないので、
    // いったん抜いて置き直すまで撮らない (Refs ippoan/alc-app-s3#390)
    notice.value = VEIN_REPLACE_FINGER_NOTICE
    const got = await waitFingerReplaced()
    recordVeinLine(`PC VEIN ENROLL WAIT_FINGER run=${trail.runId} got=${got === 'got' ? 1 : 0}`)
    return got !== 'timeout'
  }

  /** 指の置き直しの合図を待つ (`got` = 来た / `unsupported` = 見張りの無いファームで短く待った / `timeout` = 来なかった) */
  function waitFingerReplaced(): Promise<'got' | 'unsupported' | 'timeout'> {
    if (veinSerial.fingerWatchUnsupported()) return new Promise(resolve => setTimeout(() => resolve('unsupported'), VEIN_ENROLL_FINGER_WAIT_UNSUPPORTED_MS))
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        off()
        resolve('timeout')
      }, VEIN_ENROLL_FINGER_WAIT_MS)
      const off = veinSerial.onFingerPlaced(() => {
        clearTimeout(timer)
        off()
        resolve('got')
      })
    })
  }

  /** 1 回の撮影だけの失敗の後: 置き直しが要る理由なら数え、次は置き直しを待つ。ほかの理由は数え直す */
  function noteShotMiss(replace: ReplaceState, e: Error, kept: number, tries: number, trail: EnrollTrail): void {
    if (!needsReplace(e.message)) {
      resetReplace(replace)
      return
    }
    replace.wait = true
    countReplaceMiss(replace, kept, tries, trail)
  }

  /** 撮れなかった回を数え、{@link VEIN_ENROLL_NO_CAPTURE_LIMIT} 回続いたら登録を止める (登録しない) */
  function countReplaceMiss(replace: ReplaceState, kept: number, tries: number, trail: EnrollTrail): void {
    replace.misses++
    if (replace.misses < VEIN_ENROLL_NO_CAPTURE_LIMIT) return
    recordVeinLine(`PC VEIN ENROLL FAIL run=${trail.runId} reason=no_capture kept=${kept} total=${tries}`)
    trail.reason = 'no_capture'
    throw scoreFailure(VEIN_ENROLL_NO_CAPTURE_MESSAGE)
  }

  /**
   * 1 枚撮る (`VEIN ENROLL <id> 1`)。モジュールの重複検査 (`RC=0A`) は、相手を確かめて管理者へ知らせて止める (今までどおり)。
   * 置き直しの照合が外れた・記録の行が壊れたときも今までどおり「最初から」で止める
   */
  async function captureShot(id: number, n: number, employeeId: string, entries: readonly VeinModuleEntry[], trail: EnrollTrail): Promise<VeinEnrollShot> {
    const onCap = ({ gray }: { gray: number | null }) => {
      if (gray === null) return
      const level = veinBrightnessLevel(gray)
      brightness.value = { gray, level }
      recordVeinLine(`PC VEIN ENROLL CAP run=${trail.runId} shot=${n} gray=${gray} level=${level}`)
    }
    // モジュールが撮り直しを求めた (端末は「配置を確認してください」等を鳴らす): モジュールは置かれたままの指では撮らず、
    // 置き直しを待つ。画面が何も変わらないと止まったように見える (2026-12-14 実機) ので、置き直しの案内を出す
    const onAgain = () => {
      notice.value = VEIN_REPLACE_FINGER_NOTICE
      recordVeinLine(`PC VEIN ENROLL AGAIN run=${trail.runId} shot=${n}`)
    }
    try {
      return { id: n, record: await veinSerial.enroll(id, undefined, 1, onCap, onAgain) }
    }
    catch (e) {
      const reason = (e as Error).message
      if (reason === 'RETAKE' || reason === VEIN_RECORD_BROKEN) throw new Error(VEIN_ENROLL_RETAKE_MESSAGE)
      // モジュールの重複検査: 前に登録された別の人の記録と合った。相手を確かめて管理者へ知らせる
      if (/^RC=0A$/i.test(reason)) {
        const collision = await reportCollision(employeeId, entries, e as Error)
        // 相手が分からない 0A (確かめの照合が外れた・本人の枠) は、この 1 回だけの失敗にして続ける
        if (collision === e) shotMisses.add(collision)
        else collisions.add(collision)
        throw collision
      }
      // 指が置かれないまま待ちが切れた・静脈が写らない等の撮影の失敗も、この 1 回だけ
      if (reason === 'NO_FINGER' || /^RC=[0-9A-F]{2}$/i.test(reason)) shotMisses.add(e as Error)
      throw e
    }
  }

  /** 10 回撮っても良い枚が足りなかった。他の人に合う枚があればその旨を添える */
  function notEnoughGood(keptCount: number, captured: number, removed: ReadonlyMap<number, VeinEnrollRemoved>, trail: EnrollTrail): Error {
    const list = [...removed.values()]
    const other = list.filter(r => r.reason === 'other').length
    recordVeinLine(`PC VEIN ENROLL FAIL run=${trail.runId} reason=not_enough kept=${keptCount} total=${captured} self=${list.length - other} other=${other}`)
    trail.reason = 'not_enough'
    return scoreFailure(other > 0 ? VEIN_ENROLL_NEAR_OTHER_MESSAGE : VEIN_ENROLL_NOT_ENOUGH_MESSAGE)
  }

  /**
   * 重複 (`RC=0A`) で止まった登録の相手 (B) を確かめ、管理者へ知らせる (Refs ippoan/alc-app#745)。同じ指をもう一度
   * 読み (`VEIN IDENTIFY KEEP` を 1 回。自動のやり直しや認証ログは付けない)、当たった ID を登録前の対応表で引く。
   * KEEP で撮った 1 本 (A の指) も添えて送り、管理者が B の記録のどの本が A と合うかを見られるようにする
   * (KEEP を知らない古いファームは素の `VEIN IDENTIFY` に戻し、1 本無しで知らせる)。
   * 画面に出す Error を返す。相手が分からない (外れ・対応表に無い・本人) ときは知らせず、元の 0A の Error のまま
   */
  async function reportCollision(employeeId: string, entries: readonly VeinModuleEntry[], original: Error): Promise<Error> {
    notice.value = VEIN_ENROLL_COLLISION_RETRY_NOTICE
    await veinSerial.say('AGAIN').catch(() => {})
    const { hit, capture } = await identifyCollision()
    const other = hit === null ? undefined : entries.find(e => e.moduleId === hit)
    // 確かめの照合で当たると、モジュールはこの指を当たった枠の覚えに書く (`2-NO:<k>`)。登録する人の指が他人の覚えに
    // 残ると次の重複検査でも当たりやすくなるので、持ち主の指でない件を消す手入れを預ける (照合の後の手入れと同じ)
    if (hit !== null && other && other.employeeId !== employeeId) {
      enqueueVeinTend({ employeeId: other.employeeId, match: { id: hit, record: null }, rotate: false, others: new Set(), authLogOnly: true, pruneStudy: true, scope })
    }
    if (!other || other.employeeId === employeeId) {
      appendDiag(`PC VEIN COLLISION ${hit ?? 'NOMATCH'} UNKNOWN`)
      return original
    }
    const [name, sent] = await Promise.all([
      getEmployeeById(other.employeeId, scope).then(emp => emp.name || null, () => null),
      postVeinEnrollCollision(employeeId, other.employeeId, hit, scope, capture).catch((err: unknown): VeinEnrollCollisionSent | null => {
        console.warn('[vein] 重複を管理者へ知らせられませんでした:', err)
        return null
      }),
    ])
    appendDiag(`PC VEIN COLLISION ${hit} ${sent === null ? 'ERR' : sent.sent ? 'SENT' : sent.reason ?? 'NOT_SENT'}`)
    return new Error(veinEnrollCollisionMessage(name, sent?.reason === 'no_recipients'))
  }

  /** 重複の相手を照合で確かめる。撮れた 1 本 (無ければ null) も返す。照合の失敗は外れ (null) として扱う */
  async function identifyCollision(): Promise<{ hit: number | null; capture: Uint8Array | null }> {
    try {
      const got = await veinSerial.identifyKeep()
      return { hit: got.id, capture: got.record }
    }
    catch (e) {
      if ((e as Error).message !== VEIN_IDENTIFY_KEEP_UNSUPPORTED) return { hit: null, capture: null }
      return { hit: await veinSerial.identify().catch(() => null), capture: null }
    }
  }

  /** 同意の画面で同意した */
  function agreeConsent(): void {
    consented.value = true
  }

  function reset(): void {
    abortStrictChoice('reset')
    error.value = null
    registered.value = false
    outcome.value = null
    consented.value = false
    shots.value = []
    remaining.value = VEIN_ENROLL_KEEP
    brightness.value = null
    baselineCompare.value = null
    confirmStreak.value = null
  }

  return {
    isConnected: veinSerial.isConnected,
    registering: readonly(registering),
    error: readonly(error),
    registered: readonly(registered),
    outcome: readonly(outcome),
    shots: readonly(shots),
    remaining: readonly(remaining),
    brightness: readonly(brightness),
    notice: readonly(notice),
    strictChoice: readonly(strictChoice),
    baselineCompare: readonly(baselineCompare),
    confirmStreak: readonly(confirmStreak),
    consented: readonly(consented),
    disabledReason,
    strictEnroll,
    enroll,
    agreeConsent,
    chooseStrict,
    reset,
  }
}
