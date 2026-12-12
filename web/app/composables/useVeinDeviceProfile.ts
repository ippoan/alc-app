/**
 * 指静脈の診断の手順 (旧「個体値の計測」。Refs ippoan/alc-app-s3#352 #390)。
 *
 * 選んだ乗務員に、同じ端末で `count` 回置いてもらう。1 回ごとに `VEIN IDENTIFY KEEP ALL` (置いた 1 回を撮ってから
 * 照合) を打ち、撮った記録をサーバーの `verify-shot` (`detail: true`) へ送って、本人の記録との判定 (点数・規則・位置のずれ)・
 * 記録の 1 枚ずつとの比べ・上位 10 人を受け取り、同じ回の `VEIN CAPLOG` (撮れ方の明るさ)・`VEIN MATCHLOG` (モジュールの
 * 照合の跡) と並べる。計算は `utils/vein-device-profile.ts`。
 *
 * - 照合の結果で画面を進めない・記録を入れ替えない (確かめるだけ。登録の記録には触らない)
 * - **「結果を送信」を押したときだけ**、結果と撮影を R2 に 1 日 (暗号化) 送る (`POST /api/vein/diagnosis-reports`)。
 *   自動では送らない。認証ログ (`POST /api/vein/auth-shots`) には送らない。氏名は入れない (社員 ID だけ)
 * - 選んだ人の 24 時間以内の登録の失敗 (`GET /api/vein/enroll-reports`) も読む
 * - 送った後だけ、記録の 6 枚のうちどの回とも合わない 1 枚を、送った回のよく合う 1 回で置き換える提案を調べられる
 *   (`checkReplace`、`POST /api/vein/diagnosis-reports/replace` の dry_run)。押したときだけ新しい世代を作り (`replace`)、
 *   承認済みの世代ならこの端末のモジュールに書く。承認待ちなら書かない
 * - 生体データは画面に出さない (撮った記録は送る分として `shots` とは別に持つ)
 */

import { computed, ref } from 'vue'
import { bytesToBase64, getVeinEnrollTrails, postVeinDiagnosisReport, postVeinRecordReplace, postVeinShotDetail, type RequestTokenScope, type VeinDiagnosisReport, type VeinEnrollTrail, type VeinRecordReplaceEntry, type VeinRecordReplaceProposal, type VeinRecordReplaceReason, type VeinRecordReplaceResult } from '~/utils/api'
import { loadVeinModuleEntries } from '~/utils/vein-db'
import { onVeinLine } from '~/utils/vein-line-log'
import type { VeinShotDetailEntry } from '~/utils/api'
import { parseVeinCapLog, parseVeinMatchLog, summarizeVeinProfile, type VeinCapLog, type VeinMatchLog, type VeinProfileShot } from '~/utils/vein-device-profile'
import { prepareVeinModuleRecord, type KeepResult, type VeinModulePort } from '~/utils/vein-module'

/** 1 回ごとの間 (指を離して置き直してもらう) */
export const VEIN_PROFILE_RELEASE_MS = 2_500
export const VEIN_PROFILE_DEFAULT_COUNT = 10

export interface VeinProfilePort {
  identifyKeep: (onAgain?: () => void) => Promise<KeepResult>
}

export type VeinProfileGuide = 'place' | 'again' | 'release' | null

/** サーバーに本人の承認済みの記録が無い (承認待ち。別の端末で登録し直した直後など) */
export const VEIN_PROFILE_NO_APPROVED = 'サーバーに承認済みの記録がありません (承認待ち)。承認してから計ってください'

/** 送る撮影の上限 (枚) */
export const VEIN_DIAGNOSIS_SHOT_LIMIT = 20
/**
 * 結果の本文 (JSON の UTF-8 のバイト数) の目安。超えたら生の行から読める値 (cap / matchLog) を落とし、まだ超えたら
 * 各回の `server.entries` を落とす (受け側は 65,536 バイトを超えると 413)
 */
export const VEIN_DIAGNOSIS_RESULTS_MAX = 60_000
/** 各回の `error` は先頭この文字数まで送る (API の応答本文が丸ごと入るのを防ぐ) */
export const VEIN_DIAGNOSIS_ERROR_MAX = 200

function jsonBytes(v: unknown): number {
  return new TextEncoder().encode(JSON.stringify(v)).length
}

/** 行の中の `tag` の後ろ (生の本文)。無ければ null (シリアルの行は原子的でないので行頭とは限らない) */
function rawAfter(line: string, tag: string): string | null {
  const at = line.indexOf(tag)
  return at < 0 ? null : line.slice(at + tag.length).trim()
}

/** 1 回ごとの、送るときだけ使う生の材料 (画面には出さない) */
interface VeinDiagnosisRaw {
  n: number
  at_ms: number
  caplog_raw: string | null
  matchlog_raw: string | null
}

/** 読む登録の失敗の件数 */
export const VEIN_ENROLL_TRAIL_LIMIT = 10

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export function useVeinDeviceProfile(opts: {
  port: VeinProfilePort
  /** 置き換えた承認済みの世代を書くモジュールの口 (無ければ書かない) */
  modulePort?: VeinModulePort
  scope?: RequestTokenScope
  sleep?: (ms: number) => Promise<void>
  /** 送る結果に載せる画面の版 */
  appVersion?: string
}) {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)))
  const shots = ref<VeinProfileShot[]>([])
  const busy = ref(false)
  const guide = ref<VeinProfileGuide>(null)
  const error = ref<string | null>(null)
  let stopped = false
  // 送るときだけ使う (画面・profile に漏らさない)
  let runId = ''
  let runEmployeeId = ''
  let raws: VeinDiagnosisRaw[] = []
  let shotImages: { n: number; shot: string }[] = []

  const profile = computed(() => summarizeVeinProfile(shots.value))

  async function one(n: number, employeeId: string): Promise<VeinProfileShot> {
    let cap: VeinCapLog | null = null
    let matchLog: VeinMatchLog | null = null
    const raw: VeinDiagnosisRaw = { n, at_ms: Date.now(), caplog_raw: null, matchlog_raw: null }
    const off = onVeinLine((line) => {
      cap = parseVeinCapLog(line) ?? cap
      matchLog = parseVeinMatchLog(line) ?? matchLog
      raw.caplog_raw = rawAfter(line, 'VEIN CAPLOG') ?? raw.caplog_raw
      raw.matchlog_raw = rawAfter(line, 'VEIN MATCHLOG') ?? raw.matchlog_raw
    })
    const shot: VeinProfileShot = { n, module: 'none', server: null, scores: null, rule: null, dx: null, dy: null, overlap: null, cap: null, error: null }
    try {
      guide.value = 'place'
      const got = await opts.port.identifyKeep(() => { guide.value = 'again' })
      shot.moduleJudgment = {
        id: got.id,
        score: got.score ?? null,
        thresholds: got.thresholds ?? null,
        via: got.via ?? null,
        fvSlot: got.fvSlot ?? null,
        fpSlot: got.fpSlot ?? null,
      }
      if (got.id !== null) {
        const entry = (await loadVeinModuleEntries()).find(e => e.moduleId === got.id)
        // 確かめなので承認は見ない (承認待ちの本人の枠に当たっても本人)
        shot.module = entry?.employeeId === employeeId ? 'self' : 'other'
      }
      if (!got.record) {
        shot.error = '撮った記録が届きませんでした (古いファーム)'
        return shot
      }
      if (shotImages.length < VEIN_DIAGNOSIS_SHOT_LIMIT) shotImages.push({ n, shot: bytesToBase64(got.record) })
      const d = await postVeinShotDetail(employeeId, got.record, opts.scope)
      shot.server = d.matched ? 'match' : 'nomatch'
      shot.scores = d.scores
      shot.rule = d.rule
      shot.coarse = d.coarse ?? null
      shot.entries = d.entries ?? []
      shot.top10 = d.top10 ?? null
      // 位置のずれは本人の記録のうちいちばん重なった枚
      const best = shot.entries.reduce<VeinShotDetailEntry | null>((a, e) => e.shift && (!a?.shift || e.shift.overlap > a.shift.overlap) ? e : a, null)
      shot.dx = best?.shift?.dx ?? null
      shot.dy = best?.shift?.dy ?? null
      shot.overlap = best?.shift?.overlap ?? null
      // 記録の枚が 1 つも無い = 本人の承認済みの記録が無い (古いサーバーは entries を返さないので判定しない)
      if (d.entries && d.entries.length === 0) shot.error = VEIN_PROFILE_NO_APPROVED
      return shot
    }
    catch (e) {
      shot.error = messageOf(e)
      return shot
    }
    finally {
      off()
      raws.push(raw)
      shot.cap = cap
      shot.matchLog = matchLog
    }
  }

  /** 選んだ人の 24 時間以内の登録の失敗。読めなければ trailsError に理由 (画面は止めない) */
  const trails = ref<VeinEnrollTrail[]>([])
  const trailsError = ref<string | null>(null)
  const trailsLoading = ref(false)
  let trailsFor = ''
  async function loadTrails(employeeId: string): Promise<void> {
    trailsFor = employeeId
    trails.value = []
    trailsError.value = null
    if (employeeId === '') return
    trailsLoading.value = true
    try {
      const got = await getVeinEnrollTrails(employeeId, VEIN_ENROLL_TRAIL_LIMIT, opts.scope)
      if (trailsFor === employeeId) trails.value = got
    }
    catch (e) {
      if (trailsFor === employeeId) trailsError.value = messageOf(e)
    }
    finally {
      if (trailsFor === employeeId) trailsLoading.value = false
    }
  }

  async function run(employeeId: string, count: number = VEIN_PROFILE_DEFAULT_COUNT): Promise<void> {
    if (busy.value) return
    busy.value = true
    stopped = false
    error.value = null
    shots.value = []
    runId = crypto.randomUUID()
    runEmployeeId = employeeId
    raws = []
    shotImages = []
    sentAt.value = null
    sendError.value = null
    resetReplace()
    try {
      for (let n = 1; n <= count && !stopped; n++) {
        shots.value = [...shots.value, await one(n, employeeId)]
        if (n < count && !stopped) {
          guide.value = 'release'
          await sleep(VEIN_PROFILE_RELEASE_MS)
        }
      }
    }
    catch (e) {
      error.value = messageOf(e)
    }
    finally {
      guide.value = null
      busy.value = false
    }
    // 計り終えたら登録の失敗も読み直す (この間に登録し直した回が入る)
    await loadTrails(employeeId)
  }

  /** 今の回が終わったところで止める */
  function stop(): void {
    stopped = true
  }

  /** 送る本文 (氏名は入れない。top10 もサーバーが返したまま) */
  function buildReport(): VeinDiagnosisReport {
    // raws は one() の finally で 1 回に 1 つずつ積むので shots と同じ並び
    const full = shots.value.map((s, i) => {
      const r = raws[i]!
      return {
        n: s.n,
        at_ms: r.at_ms,
        caplog_raw: r.caplog_raw,
        matchlog_raw: r.matchlog_raw,
        cap: s.cap,
        matchLog: s.matchLog,
        module: s.module,
        moduleJudgment: s.moduleJudgment,
        error: s.error === null ? null : s.error.slice(0, VEIN_DIAGNOSIS_ERROR_MAX),
        server: s.server === null
          ? null
          : { matched: s.server === 'match', rule: s.rule, scores: s.scores, coarse: s.coarse, entries: s.entries, top10: s.top10 },
      }
    })
    let results: VeinDiagnosisReport['results'] = { app_version: opts.appVersion, count: shots.value.length, shots: full }
    // 大きすぎるときは生の行から読める値を落とす (生の行は残す)
    if (jsonBytes(results) > VEIN_DIAGNOSIS_RESULTS_MAX) {
      const slim = full.map(({ cap: _c, matchLog: _m, ...rest }) => rest)
      results = { ...results, shots: slim }
      // まだ超えるなら本人の記録の 1 枚ずつ (entries) を落とす (top10・点数・生の行は残す)。それでも超えたらそのまま送る
      if (jsonBytes(results) > VEIN_DIAGNOSIS_RESULTS_MAX) {
        results = {
          ...results,
          shots: slim.map(x => ({ ...x, server: x.server === null ? null : (({ entries: _e, ...sv }) => sv)(x.server) })),
        }
      }
    }
    return { run_id: runId, employee_id: runEmployeeId, results, shot_images: [...shotImages] }
  }

  const sending = ref(false)
  /** 送れた時刻 (ms)。まだなら null */
  const sentAt = ref<number | null>(null)
  /** 送れなかった理由 (送れたら null) */
  const sendError = ref<string | null>(null)

  /** 「結果を送信」: その回までの結果と撮影を送る。計測中・送信中・1 回も置いていないときは何もしない。同じ回の再送はできる */
  async function send(): Promise<void> {
    if (busy.value || sending.value || shots.value.length === 0) return
    sending.value = true
    sendError.value = null
    try {
      const report = buildReport()
      await postVeinDiagnosisReport(report, opts.scope)
      sentAt.value = Date.now()
      sentRun = { runId: report.run_id, employeeId: report.employee_id }
    }
    catch (e) {
      sendError.value = messageOf(e)
    }
    finally {
      sending.value = false
    }
  }

  /** 送れた回 (置き換えはサーバーに届いた撮影で作るので、送った回だけ調べられる) */
  let sentRun: { runId: string; employeeId: string } | null = null
  const replaceChecking = ref(false)
  /** 置き換えの提案。調べていない・提案が無いときは null */
  const proposal = ref<VeinRecordReplaceProposal | null>(null)
  /** 提案が無い理由 */
  const replaceReason = ref<VeinRecordReplaceReason | null>(null)
  /** いちばん合わない枚と、枚それぞれの合い方 (提案の有無にかかわらず。古い worker は返さないので null) */
  const replaceWeak = ref<{ index: number; stats: VeinRecordReplaceProposal['weak_stats']; entries: VeinRecordReplaceEntry[] } | null>(null)
  const replacing = ref(false)
  const replaceResult = ref<VeinRecordReplaceResult | null>(null)
  /** 調べる・置き換えるが失敗した理由 */
  const replaceError = ref<string | null>(null)
  /** 置き換えた承認済みの世代をこの端末のモジュールに書けたか (書いていない・承認待ちは false) */
  const replaceWritten = ref(false)
  /** 置き換えは済んだが、モジュールに書けなかった理由 */
  const replaceWriteError = ref<string | null>(null)

  function resetReplace(): void {
    sentRun = null
    proposal.value = null
    replaceReason.value = null
    replaceWeak.value = null
    replaceResult.value = null
    replaceError.value = null
    replaceWritten.value = false
    replaceWriteError.value = null
  }

  /**
   * 「記録の弱い 1 枚を調べる」: 送った回の撮影で置き換えの提案を受ける (dry_run)。送る前・調べ中・置き換え中は何もしない
   * (計測を始めると送った回は忘れるので、計測中も調べない)
   */
  async function checkReplace(): Promise<void> {
    if (!sentRun || replaceChecking.value || replacing.value) return
    replaceChecking.value = true
    proposal.value = null
    replaceReason.value = null
    replaceWeak.value = null
    replaceResult.value = null
    replaceError.value = null
    try {
      const got = await postVeinRecordReplace({ employee_id: sentRun.employeeId, run_id: sentRun.runId, dry_run: true }, opts.scope)
      proposal.value = got.proposal
      replaceReason.value = got.proposal ? null : got.reason ?? 'no_improvement'
      replaceWeak.value = got.weak_index !== undefined && got.weak_stats && got.entries
        ? { index: got.weak_index, stats: got.weak_stats, entries: got.entries }
        : null
    }
    catch (e) {
      replaceError.value = messageOf(e)
    }
    finally {
      replaceChecking.value = false
    }
  }

  /**
   * 「置き換える」: 提案のとおりに新しい世代を作る。承認済みの世代になったら、続けてこの端末のモジュールに書く
   * (書けなくても置き換えは済んでいる。理由は `replaceWriteError`)。承認待ちなら書かない
   */
  async function replace(): Promise<void> {
    if (!sentRun || !proposal.value || replacing.value) return
    const target = sentRun
    replacing.value = true
    replaceError.value = null
    replaceWritten.value = false
    replaceWriteError.value = null
    try {
      const got = await postVeinRecordReplace({ employee_id: target.employeeId, run_id: target.runId, dry_run: false }, opts.scope)
      replaceResult.value = got
      proposal.value = null
      replaceWeak.value = null
      if (got.generation_state === 'approved' && opts.modulePort) {
        try {
          const slot = await prepareVeinModuleRecord(opts.modulePort, target.employeeId, opts.scope)
          if (slot === null) replaceWriteError.value = 'サーバーから新しい記録を取れませんでした'
          else replaceWritten.value = true
        }
        catch (e) {
          replaceWriteError.value = messageOf(e)
        }
      }
    }
    catch (e) {
      replaceError.value = messageOf(e)
    }
    finally {
      replacing.value = false
    }
  }

  return {
    shots, busy, guide, error, profile, run, stop, trails, trailsError, trailsLoading, loadTrails, send, sending, sentAt, sendError,
    checkReplace, replace, replaceChecking, proposal, replaceReason, replaceWeak, replacing, replaceResult, replaceError, replaceWritten, replaceWriteError,
  }
}
