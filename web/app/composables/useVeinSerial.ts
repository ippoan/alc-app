/**
 * Vein Station (指静脈読み取り端末、`atoms3-timecard` の `vein` build = Atom VoiceS3R +
 * `--features vein`) との USB シリアル接続。useSerialArbiter の利用側
 * (Refs ippoan/vein-match#20)。
 *
 * 端末は `DEVICE timecard …` と名乗る (alc-app-s3 `crates/hub-core/src/protocol.rs` の
 * `HostKind::Timecard`)。機種識別を USB 記述子では行えない理由・`DEVICE` プローブの
 * 仕組みは useAtomS3Serial / useSerialArbiter の doc と同じ (Refs ippoan/alc-app#182, #353)。
 * ここは預かったポートの使い方 (`VEIN CAPTURE` / `VEIN SAY <x>`) と、端末が自分から出す
 * `EVT` / JSON 行の配布 (`onEvent` / `onJson`、免許証と FC-1200。Refs ippoan/alc-app#436) を持つ。
 *
 * 正本: alc-app-s3 `docs/console-protocol.md` (ippoan/alc-app-s3#274)。
 *   `VEIN CAPTURE` → 成功 `VEIN CHARA <hex>` (1 行)。失敗 `ERR VEIN <reason>`。
 *     指を待つので応答まで最大 15 秒強
 *   `VEIN SAY <PLACE|AGAIN|ENROLLED|FAILED>` → `OK VEIN SAY <x>`。スピーカーが
 *     使えない機は `ERR VEIN NO_SPEAKER`
 *   `vein` を入れていない端末はどちらも `ERR VEIN: unsupported`
 *
 * 照合をモジュール自身に任せる口 (M-b、Refs ippoan/alc-app#436。指静脈を使うすべての画面が使う):
 *   `VEIN ENROLL <id>` → 置き直しのたび `EVT VEIN PLACE <2|3>` → 成功 `VEIN RECORD <id> <offset> <hex>` を
 *     何行か → `VEIN RECORD <id> END <総バイト数>`。置き直しの照合が外れたら `ERR VEIN RETAKE`。最長 1 分弱
 *   `VEIN IDENTIFY` → `VEIN IDENTIFIED <id>` / `VEIN NOMATCH`
 *   `VEIN SYNC WRITE <id> <offset> <hex>` (192 バイトまで) → `VEIN SYNC WRITE <id> <次の offset>`、
 *     `VEIN SYNC WRITE <id> END` → `VEIN SYNC WRITTEN <id> <バイト数>`。覚えごと書くときは ID の直後に `STUDY`
 *     (`VEIN SYNC WRITE <id> STUDY <offset> <hex>` … `VEIN SYNC WRITE <id> STUDY END`、ippoan/alc-app-s3#382)
 *   `VEIN SYNC CLEAR <id>` → `VEIN SYNC CLEARED <id>`
 *
 * `useSerialArbiter.request()` は同時に 1 件しか待てない — capture の応答を待っている
 * 間に say を送らない (呼び出し側の責務、register.vue の手順が順に呼ぶだけで満たす)。
 *
 * ファームの書き込み中だけ、機体へのほかの送信を止める錠が在る (`ota.begin()` / `ota.end()` /
 * `ota.request()`。useCoreS3Serial・useAlarmDevice の `ota` と同じ形、Refs ippoan/alc-app#436)。
 * 錠の間は `request` (鍵の署名)・`capture`・`say` を `OTA_LOCKED_MESSAGE` で断る。
 * **使うのは `useSerialOta` だけ**。
 *
 * ## 警告デバイスを兼ねる (運行管理者席の Vein Base)
 *
 * Atom VoiceS3R の無い運行管理者席では、Vein Base が警告デバイスを兼ねる (ファームは
 * alc-app-s3 の `atoms3-timecard` の `vein` build。正本 `docs/console-protocol.md` §3)。
 * `alarm.start(line)` のあいだ、預かったポートへ `line()` の heartbeat (`HB OK` …) を
 * `HEARTBEAT_INTERVAL` ごとに書く (機体は返信しない)。ポートを失えば止め、握り直せば始め直す。
 * 機体は初回の `HB OK` で武装し、途切れたら自分で鳴る。始める・止めるのは useAlarmWatch だけ。
 * ファームの書き込み (錠) の前には `HB OK grace=<OTA_GRACE_SEC>` を 1 行書いて見張りを休ませ、
 * 錠の間は送らない (useAlarmDevice の `ota.rest` と同じ理由)。
 *
 * ## つながったまま無音になる故障 (Refs ippoan/alc-app#1324)
 *
 * ポートは閉じず読み取りも終わらないまま、行だけが来なくなることがある。`isConnected` はポートを
 * 失うまで true なので、席の見張り (useAlarmWatch) が `isSilent()` を見て `dropSilent()` で手放す。
 * heartbeat を書けなかったときも手放す (CoreS3・VoiceS3R と同じ)。どちらも席だけで、運行者端末では動かない。
 */

import { bleDiagJson, isBleDiagEvent } from '~/utils/ble-diag'
import { recordVeinLine } from '~/utils/vein-line-log'
import { VEIN_IDENTIFY_KEEP_UNSUPPORTED } from '~/utils/vein-module'
import type { KeepResult } from '~/utils/vein-module'
import type { SerialClaimant } from '~/composables/useSerialArbiter'
import { OTA_LOCKED_MESSAGE } from '~/composables/useCoreS3Serial'
import { TIMECARD_DEVICE_KIND, writeLine } from '~/composables/useSerialArbiter'
import { HEARTBEAT_INTERVAL, OTA_GRACE_SEC, RELOAD_GRACE_SEC } from '~/composables/useAlarmDevice'
import { requestWhenFree } from '~/utils/serial-request-when-free'
import { nfcAliveState } from '~/utils/nfc-alive'
import { createLineDispatch } from '~/utils/serial-line-dispatch'
import { devTiming } from '~/utils/dev-timing'
import { findDeviceLine, hasHceCap } from '~/utils/device-line'
import { onGpsLine } from '~/composables/useGpsFix'
import { appendDiag } from '~/utils/serialDiagLog'
import type { DeviceLine } from '~/utils/device-line'

/**
 * arbiter に登録する名前。`DEVICE timecard` の kind と一致させる — 語彙の正本は arbiter 側
 * (`TIMECARD_DEVICE_KIND`)
 */
const CLAIMANT_NAME = TIMECARD_DEVICE_KIND

/** connect() が claim を待つ上限 (useAtomS3Serial / useCoreS3Serial と同じ値・同じ意味) */
const CLAIM_TIMEOUT = 3000

/** `VEIN CAPTURE` の応答上限。ファームは 1 回の指待ちで最大 15 秒強かかるので余裕を足す */
const CAPTURE_TIMEOUT_MS = 20000

/**
 * `VEIN IDENTIFY` の応答上限。モジュールが撮り直しを求めると (`EVT VEIN AGAIN`) 次の指を最長 15 秒
 * 待ち直し、撮り直しは最大 2 回なので、指待ちが 3 回ぶん (45 秒) かかりうる。それに余裕を足す。
 * capture と同じ 20 秒だと、撮り直しが 1 回入るだけで画面が先に打ち切っていた (Refs ippoan/alc-app#436)
 */
const IDENTIFY_TIMEOUT_MS = 55_000

/** `VEIN IDENTIFY KEEP ALL` を知らないファームだった (このページの間は `KEEP` だけにする) */
let keepAllUnsupported = false

/** モジュールの照合結果。`SCORE=`・`TH=`・`VIA=`・`THS=` は新しいファームだけが付ける (無ければ null) */
export interface VeinMatchResult {
  kind: 'IDENTIFIED' | 'VERIFIED' | 'NOMATCH'
  /** モジュールの ID。NOMATCH は null */
  id: number | null
  score: number | null
  threshold: number | null
  via: 'FV' | 'FP' | null
  thresholds: number[] | null
  /** 静脈の行の規則の文字 (`RULE=`、A・C・E など) */
  rule: string | null
  /** 静脈の層・指紋互換の層が当てた枠 (`FV=` / `FP=`、0 = その層は当てていない)。2 つが違えば取り違えの手がかり */
  fvSlot: number | null
  fpSlot: number | null
  /** 静脈の層が返した枠と違う枠を当てたときの、その枠の静脈の点数 (`FVSCORE=`) */
  fvScore: number | null
  /** 不一致の行の `FPHIT=` (指紋互換の層だけが当てた枠。無ければ null) */
  fpHit?: number | null
  /**
   * 素の `VEIN IDENTIFY` で当たったとき、モジュールが照合の撮影を書いた覚え (STUDY) の位置 (結果の直前の
   * `VEIN MATCHLOG … | <n>-NO:<k> | …` の k)。行が無い・読めない・素の照合でない回は null (Refs ippoan/alc-app#813)
   */
  studyIndex?: number | null
  /**
   * 素の `VEIN IDENTIFY` で、モジュールが照合の撮影を覚えに書いた枠 (結果の直前の `VEIN MATCHLOG` の `1:N-><規則>:<id>`。
   * `<n>-NO:<k>` があるときだけ)。**不一致の回にも入る** — モジュールは自分で当てた枠の覚えに書いてから、ファームが
   * 不一致に判定し直すことがある (指紋互換の層だけの当たり等)。書いていない・読めない回は null
   */
  learnedSlot?: number | null
  /**
   * 撮影の明るさ (結果の直前の `VEIN CAPLOG`、{@link parseCapLog}) とモジュールの照合の時間 (`VEIN MATCHLOG` の `Ident3:`)。
   * 行が無い・読めない回は null (Refs ippoan/alc-app#813)
   */
  gray?: number | null
  ir?: number | null
  frames?: number | null
  xg?: number | null
  /** 撮影ログの `bH=<n>` / `bL=<n>` (意味は未確定。明るすぎ・暗すぎの印と推定)。無ければ null */
  bh?: number | null
  bl?: number | null
  identMs?: number | null
}

/** 照合の結果の直前の行から読んだ値 ({@link parseCapLog} と `Ident3:`) */
export interface MatchDiag {
  gray: number | null
  ir: number | null
  frames: number | null
  xg: number | null
  bh: number | null
  bl: number | null
  identMs: number | null
}

/** 何も読めていない {@link MatchDiag} */
export const NO_DIAG: MatchDiag = { gray: null, ir: null, frames: null, xg: null, bh: null, bl: null, identMs: null }

/**
 * 機体の行 `VEIN CAPLOG 0-Gray:62 | 2-IrBright:62, 40 | [0]-Ir:62,40 Gray:10 | [1]-Ir:99,40 Gray:49 | XG_Create:0,1018,127` から、
 * 最後の撮影の Gray と Ir (`[k]-Ir:<ir>,… Gray:<gray>` の最後の組。無ければ先頭の `0-Gray:`)、撮影の枚数 (`[k]-Ir:` の数)、
 * 特徴データを作った値 (`XG_Create:` の 2 番目) を読む。`VEIN CAPLOG` が無ければ null (行の中を探す)
 */
export function parseCapLog(line: string): Pick<MatchDiag, 'gray' | 'ir' | 'frames' | 'xg' | 'bh' | 'bl'> | null {
  const at = line.indexOf('VEIN CAPLOG')
  if (at < 0) return null
  const body = line.slice(at)
  const shots = [...body.matchAll(/\[\d+\]-Ir:(\d+)[^|]*?Gray:(\d+)/g)]
  const last = shots.at(-1)
  const head = /0-Gray:(\d+)/.exec(body)
  const xg = /XG_Create:\d+,(\d+)/.exec(body)
  // `bH=<n>` / `bL=<n>` は複数回出たら最後の値
  const lastNum = (re: RegExp) => [...body.matchAll(re)].at(-1)?.[1]
  const bh = lastNum(/\bbH=(\d+)/g)
  const bl = lastNum(/\bbL=(\d+)/g)
  return {
    gray: last ? Number(last[2]) : head ? Number(head[1]) : null,
    ir: last ? Number(last[1]) : null,
    frames: shots.length || null,
    xg: xg ? Number(xg[1]) : null,
    bh: bh !== undefined ? Number(bh) : null,
    bl: bl !== undefined ? Number(bl) : null,
  }
}

/** 機体の行 `VEIN MATCHLOG … | Ident3:<ms> | …` のモジュールの照合の時間 (ミリ秒)。無ければ null */
export function parseMatchLogIdentMs(line: string): number | null {
  const at = line.indexOf('VEIN MATCHLOG')
  if (at < 0) return null
  const m = /Ident3:(\d+)/.exec(line.slice(at))
  return m ? Number(m[1]) : null
}

/** 行を {@link MatchDiag} に足す (読めた値だけ上書きする) */
export function addDiag(diag: MatchDiag, line: string): MatchDiag {
  const cap = parseCapLog(line)
  const identMs = parseMatchLogIdentMs(line)
  return { ...diag, ...(cap ?? {}), ...(identMs !== null ? { identMs } : {}) }
}

/**
 * 機体の行 `VEIN MATCHLOG … | 1:N-><規則>:<id>, … | <n>-NO:<k> | …` から、モジュールが照合の撮影を覚えに書いた枠
 * (`<id>`) を読む。`<n>-NO:<k>` (覚えに書いた印) が無い・`1:N->` が無ければ null。行の中を探す
 * (先頭の `EVT VEIN AUTO ` を落として `VEIN MATCHLOG` から始まる形でも読める)
 */
export function parseMatchLogLearnedSlot(line: string): number | null {
  const at = line.indexOf('VEIN MATCHLOG')
  if (at < 0) return null
  const body = line.slice(at)
  if (!/\d+-NO:\d+/.test(body)) return null
  const m = /1:N->[A-Z]:(\d+)/.exec(body)
  return m ? Number(m[1]) : null
}

/**
 * 機体の行 `VEIN MATCHLOG … | <n>-NO:<k> | …` から k (照合の撮影を書いた覚えの位置) を読む。行の中を探す
 * (シリアルの行は原子的でなく、ログ行の途中に応答が連結されることがある)。`VEIN MATCHLOG` が無い・読めなければ null。
 * `WriteUpdate:` は出ない回があるので使わない
 */
export function parseMatchLogStudyIndex(line: string): number | null {
  const at = line.indexOf('VEIN MATCHLOG')
  if (at < 0) return null
  const m = /(\d+)-NO:(\d+)/.exec(line.slice(at))
  return m ? Number(m[2]) : null
}

function toInt(v: string | undefined): number | null {
  return v !== undefined && /^\d+$/.test(v) ? Number(v) : null
}

/** 結果の ID の後ろの `KEY=VALUE` を読む。知らない項目・壊れた値は null のまま */
export function parseVeinMatchFields(tokens: readonly string[]): Pick<VeinMatchResult, 'score' | 'threshold' | 'via' | 'thresholds' | 'rule' | 'fvSlot' | 'fpSlot' | 'fvScore' | 'fpHit'> {
  const kv = new Map<string, string>()
  for (const t of tokens) {
    const i = t.indexOf('=')
    if (i > 0) kv.set(t.slice(0, i), t.slice(i + 1))
  }
  const via = kv.get('VIA')
  const rule = kv.get('RULE')
  const ths = kv.get('THS')?.split(',').map(toInt)
  return {
    score: toInt(kv.get('SCORE')),
    threshold: toInt(kv.get('TH')),
    via: via === 'FV' || via === 'FP' ? via : null,
    thresholds: ths && ths.every(n => n !== null) ? (ths as number[]) : null,
    rule: /^[A-Z]$/.test(rule ?? '') ? rule! : null,
    fvSlot: toInt(kv.get('FV')),
    fpSlot: toInt(kv.get('FP')),
    fvScore: toInt(kv.get('FVSCORE')),
    fpHit: toInt(kv.get('FPHIT')),
  }
}

/** 診断ログの 1 行 (`[vein]` は appConsoleCapture が /device-log へ写すタグ) */
export function formatVeinMatch(r: VeinMatchResult): string {
  if (r.kind === 'NOMATCH') return '[vein] 照合 NOMATCH'
  const parts = [`id=${r.id}`]
  if (r.score !== null) parts.push(`score=${r.score}`)
  if (r.threshold !== null) parts.push(`th=${r.threshold}`)
  if (r.via !== null) parts.push(`via=${r.via}`)
  if (r.thresholds !== null) parts.push(`ths=${r.thresholds.join(',')}`)
  if (r.rule !== null) parts.push(`rule=${r.rule}`)
  if (r.fvSlot !== null || r.fpSlot !== null) parts.push(`fv=${r.fvSlot ?? '-'} fp=${r.fpSlot ?? '-'}`)
  if (r.fvScore !== null) parts.push(`fvscore=${r.fvScore}`)
  return `[vein] 照合 ${r.kind} ${parts.join(' ')}`
}

/** `VEIN SAY` は読み取り中でもすぐ鳴るので capture より短くてよい */
const SAY_TIMEOUT_MS = 5000
/** `VEIN SAY` がほかの要求の応答待ちで弾かれたときの呼び直し。`VEIN AUTO ON` の応答上限 (3 秒) より長く待つ */
const SAY_BUSY_RETRY = { intervalMs: 100, maxRetries: 40 }

/**
 * `VEIN ENROLL` は 4 回置き、ファーム (ippoan/alc-app-s3#330) は 1 回置くごとに撮り直しを 5 回まで許す
 * (撮り直しのたびに指を最長 15 秒待つ)。ふつうは 1 分ほどで終わるが、撮り直しが続いた回を途中で
 * 打ち切らないよう 4 分にする
 */
const ENROLL_TIMEOUT_MS = 240_000

/**
 * 登録で撮るテンプレートの本数 (`VEIN ENROLL <id> <本数>`、ファームは ippoan/alc-app-s3#357 から)。
 * この機種の 1 人あたりの枠 6 本を、この端末で撮った指で全部埋める。ほかの端末と混ぜた記録や 4 本の記録より、
 * この端末だけで撮った記録のほうが照合が安定した (2026-11-02、運行管理者席: 混ぜた記録で 1:N 0/8 → 撮り直して 6/6)
 */
export const VEIN_ENROLL_TEMPLATES = 6

/** 本数を受け付けない古いファームが `VEIN ENROLL <id> <本数>` に返す理由 (この後に既定の本数で撮り直す) */
const ENROLL_COUNT_UNSUPPORTED = 'ENROLL の ID は'

/** `VEIN SYNC WRITE` の 1 行・`VEIN SYNC CLEAR` の応答上限 */
const SYNC_STEP_TIMEOUT_MS = 5000

/** `VEIN SYNC WRITE <id> END` はフラッシュに書くので長め */
const SYNC_END_TIMEOUT_MS = 15_000

/**
 * `VEIN SYNC READ <id> STUDY` の応答上限。覚え込みの記録 (16252 バイト = 16 進で約 32 KB) を 115200bps で
 * 読むのに約 3 秒。READ_ENROLL の待ちも足して、書き込みの END ({@link SYNC_END_TIMEOUT_MS}) の倍にする
 */
const SYNC_READ_STUDY_TIMEOUT_MS = SYNC_END_TIMEOUT_MS * 2

/**
 * `VEIN SYNC READ <id> STUDY` を知らないファームだった (つながっている間は呼ばない)。機体をつなぎ直したら下ろす —
 * ファームを書き換えた後もページを開いたままだと永久に読めない、を防ぐ (Refs ippoan/alc-app#813)
 */
let syncReadStudyUnsupported = false

/**
 * `VEIN SYNC WRITE <id> STUDY …` (覚えごと書く口、ファームは ippoan/alc-app-s3#382) を知らないファームだった。
 * {@link syncReadStudyUnsupported} と同じく、機体をつなぎ直したら下ろす
 */
let syncWriteStudyUnsupported = false

/** `VEIN SYNC WRITE` の 1 行に載せるバイト数の上限 (ファームの console の 1 行 512 バイトに収める) */
export const VEIN_SYNC_CHUNK_BYTES = 192

/**
 * ほかの要求 (鍵の署名・同期の 1 行) の応答待ちで弾かれたときの呼び直し。同期の 1 行は数十 ms で
 * 返るので短い間隔で足りる。照合 (最長 20 秒) の後ろに並んでも諦めない回数にする
 */
const BUSY_RETRY = { intervalMs: 200, maxRetries: 150 }

/** `VEIN RECORD` 行が壊れていた (offset の飛び・総バイト数の食い違い・16 進でない) */
export const VEIN_RECORD_BROKEN = 'RECORD_BROKEN'

/**
 * モジュールが撮れなかった理由のうち、置かれたままの指では撮り直せないもの (`RC=11` 静脈が写らない / `RC=09` 同じ指でない)。
 * ファームは撮り直さずにこれを返すので、画面は指を抜いて置き直させる (登録・照合とも。Refs ippoan/alc-app-s3#390)
 */
export const VEIN_RC_REPLACE = /^RC=(11|09)$/
/** 指を抜いて置き直させる案内 (登録・照合とも) */
export const VEIN_REPLACE_FINGER_NOTICE = '一度指を抜いてから、奥まで置き直してください'

// シングルトン: 1 台の PC につながる Vein Station は 1 台
const isConnected = ref(false)

/**
 * 繋がっている機体の名乗り (`DEVICE timecard VER=… FLAVOR=…` の欄)。未接続は null。
 * FLAVOR で「機体が自分で打刻を送るか」を決める (`deviceSendsPunch`、Refs ippoan/alc-app#436)。
 * useCoreS3Serial の `deviceInfo` と同じ形
 */
const deviceInfo = ref<DeviceLine | null>(null)

/**
 * 機体の設定で「血圧計を使う」(`OMRON BP=1`) か。つながったとき `OMRON STATUS` で聞く。
 * 未取得 (未接続・応答なし・旧ファーム) は null。端末登録の無い PC では、サーバの設定
 * (`devices.bp_enabled`) も `bp_bond` の行も当てにできないので、画面はこれで血圧を出すか決める
 * (Refs ippoan/alc-app#436)。OFF→ON の直後は機体を再起動するまで BLE が血圧計を拾わないが、
 * ここは設定の値なので 1 になる。
 */
const omronBp = ref<boolean | null>(null)
/** 最後に `EVT NFC_ALIVE` を受けた時刻 (ms)。一度も来ていなければ null (判定は `utils/nfc-alive`) */
const nfcAliveAt = ref<number | null>(null)
/** 最後に `EVT NFC_INIT_NG` (NFC ユニットが見つからない) を受けた時刻 (ms)。一度も来ていなければ null */
const nfcInitNgAt = ref<number | null>(null)
/** 最後に行 (種類は問わない) を受けた時刻 (ms)。つながったときにも入れる */
let lastLineAt = 0
/** 直近の指静脈の照合結果 (成功は SCORE 等つき)。画面の挙動には使わない、記録用 */
const lastMatch = ref<VeinMatchResult | null>(null)
/** 素の照合 (`identify`) の間に届いた `VEIN MATCHLOG` の覚えの位置 ({@link parseMatchLogStudyIndex})。照合を送る前に null に戻す */
let matchLogStudyIndex: number | null = null
/** 素の照合の間に届いた `VEIN MATCHLOG` の覚えを書いた枠 ({@link parseMatchLogLearnedSlot})。照合を送る前に null に戻す */
let matchLogLearnedSlot: number | null = null
/** 素の照合の間に届いた撮影の明るさと照合の時間 ({@link addDiag})。照合を送る前に戻す */
let matchDiag: MatchDiag = NO_DIAG

/**
 * 待機中の照合をファームに任せる口 (`VEIN AUTO ON <秒>` / `VEIN AUTO OFF`、ファームは ippoan/alc-app-s3 の同名の口。
 * Refs ippoan/alc-app#813)。有効の間に指を見つけると、ファームが自分で素の `VEIN IDENTIFY` を走らせ、結果を
 * `EVT VEIN AUTO MATCHLOG …` / `EVT VEIN AUTO IDENTIFIED <id> …` / `EVT VEIN AUTO NOMATCH` / `EVT VEIN AUTO ERR <reason>` で出す
 * (普通の応答の先頭 `VEIN ` を `EVT VEIN AUTO ` に替えた形。ほかの要求の応答の接頭辞を含まないので取り違えない)。
 * ファームが切る契機は、期限切れ・照合のスレッドを通る `VEIN …` の命令 (`VEIN SAY` は通らないので切れない)・再起動
 */
const AUTO_EVT = 'EVT VEIN AUTO '
const AUTO_TIMEOUT_MS = 3000
/** `VEIN AUTO` を知らないファームだった (このページの間は使わない。今の「指の合図 → 照合」のまま) */
let autoUnsupported = false
/** ファームの AUTO が有効のはずの期限 (Date.now)。無効なら 0 */
let autoUntil = 0
/**
 * AUTO の世代。ファームの AUTO が切れた (と見なした) たびに進める。`VEIN AUTO ON` の応答を待つ間に進んだら、
 * 応答の後に {@link autoUntil} を入れない (間に挟まった命令でファームは切っている)
 */
let autoGeneration = 0
/** 指の合図から AUTO の結果を待つ上限の既定。撮り直しの合図 (`EVT VEIN AGAIN`) のたびに数え直す */
const AUTO_RESULT_WAIT_MS = 5000
/** AUTO の結果が {@link AUTO_RESULT_WAIT_MS} の間に来なかった (呼び手は画面から照合する今の経路へ落とす) */
export const VEIN_AUTO_NO_RESULT = 'AUTO_NO_RESULT'
/** AUTO の照合の間に届いた `EVT VEIN AUTO MATCHLOG` の覚えの位置。AUTO の結果を受けたら null に戻す */
let autoStudyIndex: number | null = null
/** AUTO の照合の間に届いた `EVT VEIN AUTO MATCHLOG` の覚えを書いた枠。AUTO の結果を受けたら null に戻す */
let autoLearnedSlot: number | null = null
/** AUTO の照合の間に届いた撮影の明るさと照合の時間。AUTO の結果を受けたら戻す */
let autoDiag: MatchDiag = NO_DIAG

/** AUTO の照合の結果。当たった ID (不一致は null) か、失敗の理由 */
export type VeinAutoResult = { kind: 'result'; id: number | null } | { kind: 'error'; reason: string }
/** AUTO の結果を待っている呼び手 (指の合図から待ち始めた照合) */
const autoWaiters = new Set<(r: VeinAutoResult) => void>()
/** 待っている呼び手が居ないときに AUTO の結果を受ける側 (指の合図が届かなかった回) */
const autoListeners = new Set<(r: VeinAutoResult) => void>()
/** AUTO を止めておく区間の数 ({@link holdVeinAuto}。遠隔の試験の照合中) */
let autoHolds = 0

/**
 * `fn` が終わるまで、画面が待機中の照合をファームに任せない (`VEIN AUTO` を送らない・AUTO の結果で照合を始めない)。
 * 遠隔の試験 (utils/kiosk-remote) の照合が、画面の照合と取り合わないようにする
 */
export async function holdVeinAuto<T>(fn: () => Promise<T>): Promise<T> {
  autoHolds++
  try {
    return await fn()
  }
  finally {
    autoHolds--
  }
}

/** ファームの AUTO が切れたと見なす (世代を進める) */
function dropAuto(): void {
  autoUntil = 0
  autoGeneration++
}

/** 照合のスレッドを通る `VEIN …` の命令を送るとき: ファームは AUTO を切る (`VEIN SAY` と `VEIN AUTO` は切らない) */
function noteVeinSent(line: string): void {
  if (line.startsWith('VEIN ') && !line.startsWith('VEIN SAY ') && !line.startsWith('VEIN AUTO ')) dropAuto()
}

/** 掴んでいるポート (機体の再起動 {@link restart} に使う)。未接続は null */
let openPort: SerialPort | null = null

/** 接続の世代。切断・再接続をまたいで、古い問い合わせが呼び直しを続けないための印 */
let connectionEpoch = 0

/** `OMRON STATUS` の応答上限と、「既に応答待ち」(鍵の署名 `AUTH SIGN` と重なる) の呼び直し */
const OMRON_STATUS_TIMEOUT_MS = 3000
const OMRON_STATUS_RETRY_MS = 300
const OMRON_STATUS_RETRY_LIMIT = 40
const OMRON_STATUS_PREFIX = 'OMRON BP='
/** `OMRON BP ON|OFF` の応答 (`OK OMRON BP=<0|1>`) と `PAIR` の応答 (`OK PAIR`) */
const OMRON_SET_PREFIX = 'OK OMRON BP='
const PAIR_REPLY = 'OK PAIR'

/**
 * ファームの書き込み中の錠。機体は `OTA SERIAL` の後、イメージを受け切るまで受けたバイトを
 * 全部イメージとして読む — その間に `AUTH SIGN`・`VEIN CAPTURE`・`VEIN SAY` を 1 行でも送ると
 * イメージに混ざって検証で落ちる。掛かっている間に通るのは `ota.request` だけ
 */
let otaLocked = false

/** 預かったポートの書き口。heartbeat だけが直接書く (応答を待たないので arbiter を通さない) */
let held: WritableStreamDefaultWriter<Uint8Array> | null = null
/** 警告の heartbeat の 1 行を作る関数。`alarm.start` のあいだだけ入る */
let alarmLine: (() => string) | null = null
/** heartbeat の周期。送っていなければ null */
let alarmTimer: ReturnType<typeof setInterval> | null = null

/** heartbeat を 1 本書いてから周期で書く。止める理由 (未接続・錠・未開始) があれば何もしない */
function startAlarmTimer(): void {
  stopAlarmTimer()
  const w = held
  const line = alarmLine
  if (!w || !line || otaLocked) return
  const beat = async (): Promise<void> => {
    // 書けないポートは手放して掴み直しへ (握り直した後に古い書き口の失敗が返っても、新しいポートは手放さない)
    if (!await writeLine(w, line()) && held === w) await useSerialArbiter().release(CLAIMANT_NAME, 'write_failed')
  }
  void beat()
  alarmTimer = setInterval(() => { void beat() }, HEARTBEAT_INTERVAL)
}

function stopAlarmTimer(): void {
  if (alarmTimer !== null) {
    clearInterval(alarmTimer)
    alarmTimer = null
  }
}

/** 静脈のシリアルに出して応答を待っている要求の数 (照合の後の手入れを空いたときに回すため。utils/vein-tend-queue) */
let requestsInFlight = 0
/** 最後の要求・応答・指の合図 (`EVT VEIN FINGER`) の時刻 (Date.now)。まだ無ければ 0 */
let lastActivityAt = 0

/** 要求の始まりと終わりを {@link requestsInFlight} と {@link lastActivityAt} に付ける */
async function tracked<T>(p: Promise<T>): Promise<T> {
  requestsInFlight++
  lastActivityAt = Date.now()
  try {
    return await p
  }
  finally {
    requestsInFlight--
    lastActivityAt = Date.now()
  }
}

/** claim を待っている connect() */
const waiters = new Set<() => void>()

/** ポートを失った / 返したときに呼ぶ利用側 (useDeviceToken が JWT キャッシュを捨てる、Refs ippoan/alc-app#436) */
const closeHandlers = new Set<() => void>()

/**
 * Port A の NFC ユニット (`EVT NFC_LICENSE …` / `EVT TIMECARD …`) と RS232 の FC-1200
 * (`EVT FC1200 …` / `{"type":"alcohol",…}`) の行を配る。CoreS3 と同じ語彙・同じ配り方
 * (Refs ippoan/alc-app#436)
 */
const lineDispatch = createLineDispatch('VEIN')

/**
 * ファームが指の見張りを非対応と名乗った (`EVT VEIN FINGER UNSUPPORTED`。見張りをやめた後は `EVT VEIN FINGER` が来ない)。
 * 登録で置き直しを待つ間、合図を待たずに短く待って撮るため (Refs ippoan/alc-app-s3#390)。つなぎ直したら外す
 */
let fingerWatchUnsupported = false
lineDispatch.onEvent((name, args) => {
  if (name === 'VEIN' && args.length === 2 && args[0] === 'FINGER' && args[1] === 'UNSUPPORTED') fingerWatchUnsupported = true
})

/**
 * `VEIN ENROLL` の応答待ちの間だけ入る、生の行の受け口。`VEIN RECORD` の行はコマンドの応答なので
 * `lineDispatch` には配られない — END まで arbiter の枠を握ったまま、途中の行をここで集める
 */
let rawLineTap: ((line: string) => void) | null = null
/** 登録 (`enroll`) の間だけ、`VEIN CAPLOG` の行 (その回の撮影の明るさ) を渡す先。終わったら null に戻す */
let enrollCapTap: ((line: string) => void) | null = null

/** 16 進の文字列をバイト列に。16 進でなければ null */
function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0 || !/^[0-9A-Fa-f]*$/.test(hex)) return null
  const bytes = new Uint8Array(hex.length / 2)
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return bytes
}

/** バイト列を大文字の 16 進に */
function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('').toUpperCase()
}

/**
 * 集めた `VEIN RECORD <id> <offset> <hex>` の塊を 1 つのバイト列にする。offset が 0 から隙間なく
 * 続き、合計が END の総バイト数と一致するときだけ返す (ファーム doc: ホストは END を見てから確かめて使う)
 */
function assembleRecord(chunks: Array<{ offset: number; bytes: Uint8Array }>, total: number): Uint8Array {
  const record = new Uint8Array(total)
  let next = 0
  for (const chunk of [...chunks].sort((a, b) => a.offset - b.offset)) {
    if (chunk.offset !== next || next + chunk.bytes.length > total) throw new Error(VEIN_RECORD_BROKEN)
    record.set(chunk.bytes, next)
    next += chunk.bytes.length
  }
  if (next !== total || total === 0) throw new Error(VEIN_RECORD_BROKEN)
  return record
}

/**
 * `VEIN RECORD <id> <offset> <hex>` の行を {@link rawLineTap} で集め始める (`enroll` / `syncReadStudy`)。
 * 外すのは呼び手 (`rawLineTap = null`)。`finish(end)` は `VEIN RECORD <id> END <総バイト数>` の行から 1 つのバイト列にし、
 * 壊れていれば {@link VEIN_RECORD_BROKEN} を投げる
 */
function collectRecord(id: number): { endPrefix: string; finish: (end: string) => Uint8Array } {
  const prefix = `VEIN RECORD ${id} `
  const endPrefix = `${prefix}END `
  const chunks: Array<{ offset: number; bytes: Uint8Array }> = []
  let broken = false
  rawLineTap = (line) => {
    // 行は途中に連結されて届くことがあるので、行の中から探す (arbiter の照合と同じ)
    const at = line.indexOf(prefix)
    if (at < 0 || line.includes(endPrefix)) return
    const [offset, hex] = line.slice(at + prefix.length).split(' ')
    const bytes = hexToBytes(hex ?? '')
    if (!/^\d+$/.test(offset!) || !bytes) broken = true
    else chunks.push({ offset: Number(offset), bytes })
  }
  return {
    endPrefix,
    finish: (end) => {
      const total = Number(end.slice(endPrefix.length).trim())
      if (broken || !Number.isInteger(total)) throw new Error(VEIN_RECORD_BROKEN)
      return assembleRecord(chunks, total)
    },
  }
}

/**
 * `ERR VEIN <reason>` / `ERR VEIN: unsupported` から reason だけを取り出す。
 * `useSerialArbiter.request()` の reject は `ERR VEIN ...` 以降を丸ごと Error.message に
 * するので (`errPrefix` からの slice)、先頭の `ERR VEIN` とその後ろの `:`/空白を落とす。
 * `ERR VEIN` を含まない message (timeout 等) はそのまま返す。
 */
function extractVeinErrReason(message: string): string {
  const at = message.indexOf('ERR VEIN')
  if (at === -1) return message
  return message.slice(at + 'ERR VEIN'.length).replace(/^[:\s]+/, '')
}

/**
 * 血圧・体温の届かない回の切り分け用 (開発用の端末だけ出る)。本文は EVT 行のみ・JSON は type だけ。
 * 体温計は `EVT THERMO_CONN try` → `EVT THERMO_RX ok|none|err` (alc-app-s3#336) と
 * `temperature` の JSON の有無で、体温計が送らなかったのか・ハブが受け損ねたのか・画面で落ちたのかが分かる
 */
const TIMING_JSON_TYPES = ['found', 'connected', 'disconnected', 'blood_pressure', 'temperature']
function tapTiming(line: string): void {
  if (line.startsWith('EVT GPS ')) onGpsLine(line)
  else if (line.startsWith('EVT OMRON') || line.startsWith('EVT BP') || line.startsWith('EVT THERMO')) devTiming('vein.evt', { line })
  else if (line.startsWith('{')) {
    const type = TIMING_JSON_TYPES.find(t => line.includes(`"type":"${t}"`))
    if (type) devTiming('vein.json', { type })
  }
}

/**
 * 体温計・血圧計の各段 (`EVT THERMO_*` / `EVT OMRON_*` 等) と状態の JSON を、CoreS3 と同じく
 * 診断ログの置き場 (utils/serialDiagLog) に `dev <行>` で残す。置き場の `dev ` 行は signaling の
 * `/device-log` へも送られ (useDiagUpload)、届かなかった回・遅かった回を後から追える。
 * 測定値の行は値を落として type だけ残す (判定は utils/ble-diag)
 */
function tapDiag(line: string): void {
  if (isBleDiagEvent(line)) appendDiag(`dev ${line}`)
  else if (line.startsWith('{')) {
    const diag = bleDiagJson(line)
    if (diag) appendDiag(`dev ${diag}`)
  }
}

export function useVeinSerial() {
  // ポートの探索と調停は arbiter に任せる (navigator.serial を自前で叩かない)
  const arbiter = useSerialArbiter()
  const isSupported = arbiter.isSupported

  // --- arbiter に預けるハンドラ ---
  //
  // capture/say の応答は arbiter.request() が照合して返す。arbiter は照合した後も同じ行を
  // onLine へ流すが、応答 (`VEIN CHARA` / `OK VEIN` / `ERR VEIN` / `AUTH`) は `EVT ` でも
  // `{` でも始まらないので、dispatchLine の接頭辞で落ちて二重には配られない。

  const claimant: SerialClaimant = {
    onOpen(port, _reader, writer, lines) {
      openPort = port
      held = writer
      // 利用側が配られた行の cb から読めるように、配る前に入れる (useCoreS3Serial と同じ)
      deviceInfo.value = findDeviceLine(lines)
      lastLineAt = Date.now()
      // つなぎ直した機体はファームが替わっているかもしれない: 覚えの読み出しをもう一度試す
      syncReadStudyUnsupported = false
      syncWriteStudyUnsupported = false
      fingerWatchUnsupported = false
      isConnected.value = true
      // プローブ中に来ていた行も配る (useAtomS3Serial と同じ)
      for (const line of lines) {
        tapTiming(line)
        tapDiag(line)
        lineDispatch.dispatchLine(line)
      }
      for (const notify of [...waiters]) notify()
      // 鍵の署名は isConnected の watch から先に枠を取るので、こちらは空くまで待つ
      void queryOmronBp()
      // 警告デバイスを兼ねる席なら heartbeat を始め直す
      startAlarmTimer()
    },

    onLine(line) {
      // 全部の行を時刻付きで溜める (recorder へ上げる診断ログ。useVeinLogUpload、Refs ippoan/alc-app-s3#352)
      recordVeinLine(line)
      lastLineAt = Date.now()
      if (line.startsWith('EVT NFC_ALIVE')) nfcAliveAt.value = Date.now()
      else if (line.startsWith('EVT NFC_INIT_NG')) nfcInitNgAt.value = Date.now()
      if (line.includes('EVT VEIN FINGER')) lastActivityAt = Date.now()
      // 結果の行と同じ行に連結されて届いても、照合の続きより先にここを通る (arbiter は応答を解いてから同じ行を配る)
      const studyIndex = parseMatchLogStudyIndex(line)
      if (studyIndex !== null) matchLogStudyIndex = studyIndex
      const learnedSlot = parseMatchLogLearnedSlot(line)
      if (learnedSlot !== null) matchLogLearnedSlot = learnedSlot
      if (line.includes('VEIN CAPLOG') || line.includes('VEIN MATCHLOG')) matchDiag = addDiag(matchDiag, line)
      if (line.includes('VEIN CAPLOG')) enrollCapTap?.(line)
      // AUTO の行は、ログ行の途中に連結されて届いても拾う
      const autoAt = line.indexOf(AUTO_EVT)
      if (autoAt >= 0) onAutoLine(`VEIN ${line.slice(autoAt + AUTO_EVT.length)}`)
      rawLineTap?.(line)
      tapTiming(line)
      tapDiag(line)
      lineDispatch.dispatchLine(line)
    },

    onClose() {
      openPort = null
      held = null
      stopAlarmTimer()
      connectionEpoch++
      dropAuto()
      omronBp.value = null
      deviceInfo.value = null
      nfcAliveAt.value = null
      nfcInitNgAt.value = null
      isConnected.value = false
      for (const cb of [...closeHandlers]) cb()
    },
  }

  /** 機体に `OMRON STATUS` を聞いて {@link omronBp} に入れる。聞けなければ null のまま */
  async function queryOmronBp(): Promise<void> {
    const epoch = ++connectionEpoch
    try {
      const reply = await requestWhenFree(
        () => request('OMRON STATUS', OMRON_STATUS_PREFIX, OMRON_STATUS_TIMEOUT_MS),
        { intervalMs: OMRON_STATUS_RETRY_MS, maxRetries: OMRON_STATUS_RETRY_LIMIT, isCancelled: () => epoch !== connectionEpoch },
      )
      const value = reply.slice(OMRON_STATUS_PREFIX.length).trim()
      if (value === '1' || value === '0') omronBp.value = value === '1'
    }
    catch {
      // 旧ファーム・時間切れ・抜線: 分からないまま (null)。画面は従来の判定に任せる
    }
  }

  /**
   * 機体に「血圧計 (Omron) を拾うか」を書く (`OMRON BP ON|OFF`、NVS に保存)。
   * **反映は機体の再起動の後** ({@link restart})。応答の値が頼んだ値と違えば Error
   */
  async function setOmronBp(enabled: boolean): Promise<void> {
    const reply = await requestWhenFree(
      () => request(enabled ? 'OMRON BP ON' : 'OMRON BP OFF', OMRON_SET_PREFIX, OMRON_STATUS_TIMEOUT_MS),
      { intervalMs: OMRON_STATUS_RETRY_MS, maxRetries: OMRON_STATUS_RETRY_LIMIT },
    )
    if (reply.slice(OMRON_SET_PREFIX.length).trim() !== (enabled ? '1' : '0')) {
      throw new Error('血圧計の設定を書けませんでした')
    }
    omronBp.value = enabled
  }

  /**
   * 血圧計のペアリングの受付を開く (`PAIR <Unix 秒>`)。登録は機種ごとに 1 台で、同じ機種だけが
   * 入れ替わる (alc-app-s3#404 より前のファームは、登録を全部消してから受け付ける)。
   * 時計の無い機体が血圧計に日時を入れられるよう、この PC の時刻を添える (古いファームは無視する)。
   * 受付の後に血圧計をペアリング待ち (`-P-` 点滅) にすると、機体がつなぎに行く
   */
  async function startPairing(): Promise<void> {
    await requestWhenFree(
      () => request(`PAIR ${Math.floor(Date.now() / 1000)}`, PAIR_REPLY, OMRON_STATUS_TIMEOUT_MS),
      { intervalMs: OMRON_STATUS_RETRY_MS, maxRetries: OMRON_STATUS_RETRY_LIMIT },
    )
  }

  /**
   * 機体を再起動する。ESP32-S3 の USB-Serial-JTAG は「DTR=0 かつ RTS=1」で chip reset が
   * かかる (useSerialArbiter の closePortQuietly が避けている条件を、ここではわざと踏む)。
   * RTS を先に上げてから DTR を落とす。再起動で接続はいったん切れ、arbiter が掴み直す
   */
  async function restart(): Promise<void> {
    const port = openPort
    if (!port) throw new Error('Vein Station がつながっていません')
    await port.setSignals({ requestToSend: true })
    await port.setSignals({ dataTerminalReady: false })
  }

  /** 端末設定で `OMRON BP ON/OFF` が通ったときに、機体の設定の値を合わせる */
  function noteOmronBp(enabled: boolean): void {
    omronBp.value = enabled
  }

  /** ポートを失った / 返した (useCoreS3Serial / useAtomS3Serial の onClose と同じ形) */
  function onClose(cb: () => void): void {
    closeHandlers.add(cb)
  }

  /** 呼ぶ前に connect() が接続済みを弾いているので、ここは必ず未接続から始まる */
  function waitForClaim(): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const onClaim = (): void => {
        clearTimeout(timer)
        waiters.delete(onClaim)
        resolve(true)
      }
      const timer = setTimeout(() => {
        waiters.delete(onClaim)
        resolve(false)
      }, CLAIM_TIMEOUT)
      waiters.add(onClaim)
    })
  }

  /**
   * arbiter に自分を登録して claim を待つ。`delay` ミリ秒後に最初のスキャン。
   * 待ちが切れても登録は残るので、以後 10 秒ごとの再スキャンで拾われる。
   */
  async function connect(delay = 0): Promise<boolean> {
    if (!isSupported) return false
    if (isConnected.value) return true
    arbiter.register(CLAIMANT_NAME, claimant)
    arbiter.start(delay)
    return await waitForClaim()
  }

  /** 登録を解いてポートを返す (探索も止まる) */
  async function disconnect(): Promise<void> {
    await arbiter.unregister(CLAIMANT_NAME)
  }

  /**
   * 指を読ませて特徴量の hex を 1 回取得する。
   *
   * 成功: `VEIN CHARA <hex>` から hex 部分を返す。
   * 失敗: `ERR VEIN <reason>` (または `ERR VEIN: unsupported`) の reason を message にした
   * Error を投げる (`NO_MODULE` / `TIMEOUT` / `NO_FINGER` / `READ_FAIL` / `RC=<hex2桁>` /
   * `unsupported`)。arbiter.request() 自体がタイムアウトしたときはそのメッセージのまま
   * (`ERR VEIN` を含まないので {@link extractVeinErrReason} が素通しする)。
   *
   * `arbiter.request()` の reject は必ず `Error` (Refs useSerialArbiter.request の doc:
   * 未預かり/多重応答待ち/timeout/write失敗/ERR いずれも `new Error(...)`) なので、
   * ここでは `instanceof` を確かめずに `Error` として扱う (到達しない分岐を作らない)。
   */
  async function capture(): Promise<string> {
    if (otaLocked) throw new Error(OTA_LOCKED_MESSAGE)
    let line: string
    try {
      noteVeinSent('VEIN CAPTURE')
      line = await tracked(arbiter.request(CLAIMANT_NAME, 'VEIN CAPTURE', 'VEIN CHARA', CAPTURE_TIMEOUT_MS))
    } catch (e) {
      throw new Error(extractVeinErrReason((e as Error).message))
    }
    return line.slice('VEIN CHARA '.length)
  }

  /**
   * 端末のスピーカーで案内を鳴らす。
   *
   * `ERR VEIN NO_SPEAKER` (スピーカーが使えない機) は**失敗にしない** — 音声が無くても
   * 登録の手順は続ける (親の決定)。それ以外の失敗 (`unsupported` 等) はそのまま投げる。
   */
  async function say(x: 'PLACE' | 'AGAIN' | 'ENROLLED' | 'FAILED'): Promise<void> {
    if (otaLocked) throw new Error(OTA_LOCKED_MESSAGE)
    try {
      // 待機中の `VEIN AUTO ON` (応答まで数 ms) と重なっても弾かれないよう、空くまで待って送る
      // (弾かれると照合の入口が「読み取れませんでした」になる。Refs ippoan/alc-app#813)
      await requestWhenFree(() => {
        if (otaLocked) return Promise.reject(new Error(OTA_LOCKED_MESSAGE))
        return tracked(arbiter.request(CLAIMANT_NAME, `VEIN SAY ${x}`, 'OK VEIN SAY', SAY_TIMEOUT_MS))
      }, SAY_BUSY_RETRY)
    } catch (e) {
      if (extractVeinErrReason((e as Error).message) === 'NO_SPEAKER') return
      throw e
    }
  }

  /**
   * 錠を確かめ、ほかの要求の応答待ちで弾かれたら空くまで呼び直して送る。`ERR VEIN <reason>` は
   * reason だけの Error にする (capture と同じ)
   */
  async function veinRequest(line: string, matchPrefix: string | readonly string[], timeoutMs: number): Promise<string> {
    try {
      return await requestWhenFree(() => {
        // 待つ間に錠が掛かることがあるので、送るたびに確かめる
        if (otaLocked) return Promise.reject(new Error(OTA_LOCKED_MESSAGE))
        noteVeinSent(line)
        return tracked(arbiter.request(CLAIMANT_NAME, line, matchPrefix, timeoutMs))
      }, BUSY_RETRY)
    }
    catch (e) {
      throw new Error(extractVeinErrReason((e as Error).message))
    }
  }

  /**
   * モジュールの `id` (10〜100) に指静脈を登録し、記録全体 (READ_ENROLL の中身) を返す。
   * `templates` は撮る本数 (省略は {@link VEIN_ENROLL_TEMPLATES}。1 枚ずつ撮って採点する登録は 1)。
   * 置き直しの案内のたびに `onPlace(n, total)` を呼ぶ。ファームは `EVT VEIN PLACE <n> <合計>` を出す
   * (撮影 4 + 確認 2 なら合計 6)。合計を名乗らない古いファームの `EVT VEIN PLACE <n>` では total は undefined。
   *
   * 失敗は reason の Error: `RETAKE` (置き直しの照合が外れた。モジュールからは消してある) /
   * `TIMEOUT` 等の `ERR VEIN <reason>` / 行が壊れていた {@link VEIN_RECORD_BROKEN}。
   * END まで arbiter の枠を握るので、その間ほかの say / capture は「既に応答待ち」で弾かれる。
   * `onCap` はファームが結果の前に出す `VEIN CAPLOG` (その回の撮影の明るさ、{@link parseCapLog}) を、撮れても撮れなくても
   * 受ける (ippoan/alc-app-s3#387 以降のファーム。古いファームは出さないので呼ばれない)。
   * `onAgain` はモジュールが撮り直しを求めるたび (`EVT VEIN AGAIN <理由>`。端末は「配置を確認してください」等を鳴らし、
   * 置かれたままの指では撮らずに置き直しを待つ) に呼ぶ
   */
  async function enroll(id: number, onPlace?: (n: number, total?: number) => void, templates: number = VEIN_ENROLL_TEMPLATES, onCap?: (cap: NonNullable<ReturnType<typeof parseCapLog>>) => void, onAgain?: () => void): Promise<Uint8Array> {
    // 渡すのは `VEIN CAPLOG` を含む行だけ (onLine) なので、parseCapLog は必ず読める
    enrollCapTap = onCap ? line => onCap(parseCapLog(line)!) : null
    const collected = collectRecord(id)
    const { endPrefix } = collected
    const offPlace = lineDispatch.onEvent((name, args) => {
      if (name !== 'VEIN' || args[0] !== 'PLACE' || (args.length !== 2 && args.length !== 3)) return
      if (!args.slice(1).every(a => /^\d+$/.test(a))) return
      onPlace?.(Number(args[1]), args[2] === undefined ? undefined : Number(args[2]))
    })
    const offAgain = watchAgain(onAgain, '登録')
    let end: string
    try {
      try {
        end = await veinRequest(`VEIN ENROLL ${id} ${templates}`, endPrefix, ENROLL_TIMEOUT_MS)
      }
      catch (e) {
        // 古いファームは本数を付けた行を撮る前に断る — 既定の本数 (4) で撮り直す
        if (!(e as Error).message.includes(ENROLL_COUNT_UNSUPPORTED)) throw e
        console.info(`[vein] ファームが登録の本数を受け付けないので、既定の本数で登録します`)
        end = await veinRequest(`VEIN ENROLL ${id}`, endPrefix, ENROLL_TIMEOUT_MS)
      }
    }
    finally {
      rawLineTap = null
      enrollCapTap = null
      offPlace()
      offAgain()
    }
    return collected.finish(end)
  }

  /**
   * モジュール自身の 1:N 照合。当たればモジュールの ID、不一致は null。失敗は reason の Error。
   * モジュールが撮り直しを求めるたび (`EVT VEIN AGAIN <理由>`、端末は「もう一度置いてください」を鳴らす)
   * `onAgain()` を呼ぶ。理由 (`11` = 静脈が写らない / `09` = 同じ指でない) はコンソールと診断ログ
   * (`alc_serial_diag`) に残す — 毎回撮り直しになるときの切り分け用。理由の無い行 (ippoan/alc-app-s3#316
   * の版) も合図として受ける。古いファームはこの行を出さない (待ち時間だけ延びる)
   */
  /** 照合・登録の間、モジュールの撮り直しの合図 (`EVT VEIN AGAIN <理由>`) を拾う。戻り値で外す。`label` はログの「どの場面で」 */
  function watchAgain(onAgain?: () => void, label: '照合' | '登録' = '照合'): () => void {
    return lineDispatch.onEvent((name, args) => {
      if (name !== 'VEIN' || args[0] !== 'AGAIN' || args.length > 2) return
      const msg = `[vein] ${label}でモジュールが撮り直しを求めた (理由 ${args[1] ?? '-'})`
      console.info(msg)
      appendDiag(msg)
      onAgain?.()
    })
  }

  /** 照合の結果 1 行を `[vein]` で残す (診断ログ経由で /device-log へ届く。名前は出さない) */
  function recordMatch(result: VeinMatchResult): void {
    lastMatch.value = result
    console.info(formatVeinMatch(result))
  }

  /** 照合の失敗 (ERR・タイムアウト・読めない応答) を `[vein]` で残して投げ直す */
  function failMatch(e: unknown): never {
    console.info(`[vein] 照合 失敗 ${(e as Error).message}`)
    throw e
  }

  /**
   * 結果の末尾の任意の項目 (`SCORE=<n> TH=<n> VIA=FV|FP THS=<a>,<b>,<c>`) を読む。
   * 古いファームは何も付けないので、無い・読めない項目は null (照合の成否には影響させない)
   */
  async function identify(onAgain?: () => void): Promise<number | null> {
    const offAgain = watchAgain(onAgain)
    let line: string
    matchLogStudyIndex = null
    matchLogLearnedSlot = null
    matchDiag = NO_DIAG
    try {
      line = await veinRequest('VEIN IDENTIFY', ['VEIN IDENTIFIED ', 'VEIN NOMATCH'], IDENTIFY_TIMEOUT_MS)
    }
    catch (e) {
      return failMatch(e)
    }
    finally {
      offAgain()
    }
    return identifiedId(line, matchLogStudyIndex, matchLogLearnedSlot, matchDiag)
  }

  /**
   * `VEIN IDENTIFIED <id> …` / `VEIN NOMATCH …` の行から当たった ID (不一致は null) を読み、照合の結果として残す。
   * `studyIndex` は素の照合で読めた覚えの位置 (当たった回だけ残す。それ以外は null)。`learnedSlot` はモジュールが覚えに
   * 書いた枠 (不一致の回も残す)
   */
  function identifiedId(line: string, studyIndex: number | null = null, learnedSlot: number | null = null, diag: MatchDiag = NO_DIAG): number | null {
    if (line.startsWith('VEIN NOMATCH')) {
      // 不一致の行にも項目 (FPHIT= SCORE= TH= VIA= THS= FV= FP=) が付く。FV=0 は静脈の層が候補を出さなかった回
      const fields = parseVeinMatchFields(line.slice('VEIN NOMATCH'.length).trim().split(/\s+/))
      recordMatch({ kind: 'NOMATCH', id: null, ...fields, studyIndex: null, learnedSlot, ...diag })
      return null
    }
    const [idToken = '', ...rest] = line.slice('VEIN IDENTIFIED '.length).trim().split(/\s+/)
    if (!/^\d+$/.test(idToken)) return failMatch(new Error('IDENTIFY の応答が読めません'))
    const id = Number(idToken)
    recordMatch({ kind: 'IDENTIFIED', id, ...parseVeinMatchFields(rest), studyIndex, learnedSlot, ...diag })
    return id
  }

  /**
   * 置いた 1 回の指を撮ってから、離さずに 1:N 照合する (`VEIN IDENTIFY KEEP`、ファームは ippoan/alc-app-s3 の同名の口)。
   * 照合でモジュールが撮った指は外へ出せないため、ファームが先に作業用 ID 1 へ 1 本撮って読み出す。当たれば撮った記録
   * (`VEIN RECORD 1 …`) も返す。`KEEP ALL` を使い、外れても記録を返す (認証ログ用。`KEEP ALL` を知らないファームは `KEEP` に戻し、
   * 不一致は `record: null`)。`score`・`thresholds` はモジュールの点数・閾値、`firmware` はファームの版 (無ければ null)。途中の「離して」はファームが鳴らさず、当たったときだけ最後に鳴らす。
   * 古いファーム (`KEEP` を知らない) は {@link VEIN_IDENTIFY_KEEP_UNSUPPORTED} の Error。ほかの失敗は reason の Error
   */
  async function identifyKeep(onAgain?: () => void): Promise<{ id: number | null; record: Uint8Array | null; score: number | null; thresholds: readonly number[] | null; via: 'FV' | 'FP' | null; rule: string | null; fvSlot: number | null; fpSlot: number | null; fvScore: number | null; firmware: string | null }> {
    const prefix = 'VEIN RECORD 1 '
    const endPrefix = `${prefix}END `
    const chunks: Array<{ offset: number; bytes: Uint8Array }> = []
    /** END の行の総バイト数 (届かなければ -1) */
    let total = -1
    let broken = false
    rawLineTap = (line) => {
      // 行は途中に連結されて届くことがあるので、行の中から探す (enroll と同じ)
      const at = line.indexOf(prefix)
      if (at < 0) return
      if (line.includes(endPrefix)) {
        total = Number(line.slice(line.indexOf(endPrefix) + endPrefix.length).trim())
        return
      }
      const [offset, hex] = line.slice(at + prefix.length).split(' ')
      const bytes = hexToBytes(hex ?? '')
      if (!/^\d+$/.test(offset!) || !bytes) broken = true
      else chunks.push({ offset: Number(offset), bytes })
    }
    const offAgain = watchAgain(onAgain)
    let line: string
    try {
      try {
        line = await veinRequest(keepAllUnsupported ? 'VEIN IDENTIFY KEEP' : 'VEIN IDENTIFY KEEP ALL', ['VEIN IDENTIFIED ', 'VEIN NOMATCH'], IDENTIFY_TIMEOUT_MS)
      }
      catch (e) {
        // KEEP は知っているが ALL を知らないファーム: このページの間は KEEP に戻す (影の照合は当たった回だけになる)
        if (keepAllUnsupported || !(e as Error).message.includes('IDENTIFY は引数なしか KEEP です')) throw e
        keepAllUnsupported = true
        line = await veinRequest('VEIN IDENTIFY KEEP', ['VEIN IDENTIFIED ', 'VEIN NOMATCH'], IDENTIFY_TIMEOUT_MS)
      }
    }
    catch (e) {
      if ((e as Error).message.includes('IDENTIFY に引数は要りません')) throw new Error(VEIN_IDENTIFY_KEEP_UNSUPPORTED)
      return failMatch(e)
    }
    finally {
      rawLineTap = null
      offAgain()
    }
    const id = identifiedId(line)
    // 記録が壊れていても照合の結果は使う (入れ替えだけ見送る)。KEEP ALL は外れても記録を出す (影の照合用)
    const record = broken || !Number.isInteger(total) || total < 0 ? null : assembleRecordOrNull(chunks, total)
    return { id, record, ...keepFields() }
  }

  /**
   * 直前の照合の点数・閾値・層 ({@link lastMatch}) とファームの版。無い項目は null。不一致の回は今までどおり項目を載せない
   * (lastMatch は不一致の行の項目も持つ (日報の照合の結果用) が、認証ログの module の値は変えない)
   */
  function keepFields(): Required<Omit<KeepResult, 'id' | 'record'>> {
    const m = lastMatch.value?.kind === 'NOMATCH' ? null : lastMatch.value
    return {
      score: m?.score ?? null,
      thresholds: m?.thresholds ?? null,
      via: m?.via ?? null,
      rule: m?.rule ?? null,
      fvSlot: m?.fvSlot ?? null,
      fpSlot: m?.fpSlot ?? null,
      fvScore: m?.fvScore ?? null,
      firmware: deviceInfo.value?.ver ?? null,
    }
  }

  /** {@link assembleRecord} の、壊れていれば null を返す版 */
  function assembleRecordOrNull(chunks: Array<{ offset: number; bytes: Uint8Array }>, total: number): Uint8Array | null {
    try {
      return assembleRecord(chunks, total)
    }
    catch {
      return null
    }
  }

  /**
   * モジュールの `id` (10〜100) と 1:1 で照合する (`VEIN VERIFY <id>`)。本人が免許証・社員番号で
   * 先に決まっているときに使う。当たれば true、不一致は false。撮り直しの合図のたびに `onAgain`
   */
  async function verify(id: number, onAgain?: () => void): Promise<boolean> {
    const offAgain = watchAgain(onAgain)
    let line: string
    try {
      line = await veinRequest(`VEIN VERIFY ${id}`, [`VEIN VERIFIED ${id}`, 'VEIN NOMATCH'], IDENTIFY_TIMEOUT_MS)
    }
    catch (e) {
      return failMatch(e)
    }
    finally {
      offAgain()
    }
    const verified = line.startsWith('VEIN VERIFIED')
    const rest = line.slice(`VEIN VERIFIED ${id}`.length).trim().split(/\s+/)
    recordMatch(verified
      ? { kind: 'VERIFIED', id, ...parseVeinMatchFields(rest) }
      : { kind: 'NOMATCH', id: null, ...parseVeinMatchFields([]) })
    return verified
  }

  /**
   * サーバーの記録 `record` をモジュールの `id` (10〜100) へ書く。192 バイトずつ送って応答を待ち、
   * 最後に END でフラッシュへ書かせる。失敗は reason の Error (`WRITE_SEQ` 等)
   */
  async function syncWrite(id: number, record: Uint8Array): Promise<void> {
    await writeRecordLines(id, record, false)
  }

  /**
   * 覚え込みの記録 `study` (登録部 + 覚え) をモジュールの `id` (10〜100) へ覚えごと書く (`VEIN SYNC WRITE <id> STUDY …`、
   * ファームは ippoan/alc-app-s3#382)。送り方は {@link syncWrite} と同じ。書けたら true。口を持たない古いファーム
   * (最初の行に `ERR VEIN: SYNC …`) は false を返し、機体をつなぎ直すまで以後送らない。ほかの失敗は reason の Error
   */
  async function syncWriteStudy(id: number, study: Uint8Array): Promise<boolean> {
    if (syncWriteStudyUnsupported) return false
    try {
      await writeRecordLines(id, study, true)
    }
    catch (e) {
      if (!(e as Error).message.startsWith('SYNC ')) throw e
      syncWriteStudyUnsupported = true
      return false
    }
    return true
  }

  /** {@link syncWrite} / {@link syncWriteStudy} の送り方。`study` なら各行の ID の直後に `STUDY` を挟む */
  async function writeRecordLines(id: number, record: Uint8Array, study: boolean): Promise<void> {
    const head = study ? `VEIN SYNC WRITE ${id} STUDY` : `VEIN SYNC WRITE ${id}`
    const ackPrefix = `VEIN SYNC WRITE ${id} `
    for (let offset = 0; offset < record.length; offset += VEIN_SYNC_CHUNK_BYTES) {
      const chunk = record.subarray(offset, offset + VEIN_SYNC_CHUNK_BYTES)
      const ack = await veinRequest(`${head} ${offset} ${bytesToHex(chunk)}`, ackPrefix, SYNC_STEP_TIMEOUT_MS)
      if (Number(ack.slice(ackPrefix.length).trim()) !== offset + chunk.length) throw new Error('WRITE_SEQ')
    }
    await veinRequest(`${head} END`, `VEIN SYNC WRITTEN ${id} `, SYNC_END_TIMEOUT_MS)
  }

  /**
   * モジュールの `id` (10〜100) の記録を覚え (学習記録) ごと読む (`VEIN SYNC READ <id> STUDY`、ファームは
   * ippoan/alc-app-s3#381)。返りは `enroll` と同じ `VEIN RECORD <id> <offset> <hex>` … `VEIN RECORD <id> END <総バイト数>`
   * (覚え込みなら 16252、覚え無しなら 8156)。口を持たない古いファーム (`ERR VEIN: SYNC …`) は null を返し、機体を
   * つなぎ直すまで以後送らない。ほかの失敗は reason の Error、行が壊れていれば {@link VEIN_RECORD_BROKEN}
   */
  async function syncReadStudy(id: number): Promise<Uint8Array | null> {
    if (syncReadStudyUnsupported) return null
    const collected = collectRecord(id)
    let end: string
    try {
      end = await veinRequest(`VEIN SYNC READ ${id} STUDY`, collected.endPrefix, SYNC_READ_STUDY_TIMEOUT_MS)
    }
    catch (e) {
      if (!(e as Error).message.startsWith('SYNC ')) throw e
      syncReadStudyUnsupported = true
      return null
    }
    finally {
      rawLineTap = null
    }
    return collected.finish(end)
  }

  /** モジュールの `id` (10〜100) の登録を消す。失敗は reason の Error */
  async function syncClear(id: number): Promise<void> {
    await veinRequest(`VEIN SYNC CLEAR ${id}`, `VEIN SYNC CLEARED ${id}`, SYNC_STEP_TIMEOUT_MS)
  }

  /**
   * モジュールの登録人数と上限 (`VEIN SYNC INFO`、ファームは ippoan/alc-app-s3#328 から)。
   * 端末の一覧の画面と、対応表との食い違いの見分けに使う
   */
  async function syncInfo(): Promise<{ users: number; max: number }> {
    const line = await veinRequest('VEIN SYNC INFO', 'VEIN SYNC INFO ', SYNC_STEP_TIMEOUT_MS)
    const m = /USERS=(\d+) MAX=(\d+)/.exec(line)
    if (!m) throw new Error('SYNC INFO の応答が読めません')
    return { users: Number(m[1]), max: Number(m[2]) }
  }

  /**
   * モジュールの照合の厳しさ (安全レベル) を読む (`level` なし) / 書いて読み直す (`VEIN SECURITY [<0-2>]`、
   * ファームは ippoan/alc-app-s3 の `VEIN SECURITY`)。戻り値はモジュールの今の値。古いファームは
   * `ERR VEIN: …` で失敗する (投げる)
   */
  async function security(level?: 0 | 1 | 2): Promise<number> {
    const line = await veinRequest(level === undefined ? 'VEIN SECURITY' : `VEIN SECURITY ${level}`, 'VEIN SECURITY ', SYNC_STEP_TIMEOUT_MS)
    const m = /^VEIN SECURITY (\d+)$/.exec(line.trim())
    if (!m) throw new Error('SECURITY の応答が読めません')
    return Number(m[1])
  }

  /**
   * 預かったポートで 1 行送って応答 1 つを待つ (鍵の署名 `AUTH SIGN` が使う、Refs ippoan/alc-app#436)。
   * 同時に 1 件しか待てないのは capture/say と同じ。ファームの書き込み中 (錠) は送らずに reject する。
   * `errPrefix` は失敗行の接頭辞 (省略時は arbiter の既定 = 行の先頭トークンの `ERR <先頭トークン>`)
   */
  function request(line: string, matchPrefix: string, timeoutMs: number, errPrefix?: string): Promise<string> {
    if (otaLocked) return Promise.reject(new Error(OTA_LOCKED_MESSAGE))
    noteVeinSent(line)
    return tracked(arbiter.request(CLAIMANT_NAME, line, matchPrefix, timeoutMs, errPrefix))
  }

  /**
   * 走っている照合を機体に止めさせる (`VEIN CANCEL`、ファームは ippoan/alc-app-s3#396)。応答は待たない — 止めた照合の
   * 応答が `ERR VEIN CANCELED` で返り ({@link identify} 等は `CANCELED` の Error で終わる。AUTO の照合なら
   * `EVT VEIN AUTO ERR CANCELED`)、何も走っていなければ `VEIN CANCELED IDLE` が返るだけ。
   * 送るのは名乗りの `CAPS` に `CANCEL` がある機体だけ (古いファームは `ERR VEIN: …` を返して照合を続け、PC の待ちだけが
   * 解けてしまう)。照合のスレッドを通る命令ではない (ファームは AUTO の有効/無効を変えない) ので、AUTO の世代は進めない。
   * 送ったら true
   */
  function cancelIdentify(): boolean {
    if (!held || otaLocked || !deviceInfo.value?.caps?.includes('CANCEL')) return false
    void writeLine(held, 'VEIN CANCEL')
    return true
  }

  /**
   * 携帯をかざして点呼 (Refs ippoan/alc-app#1250): 携帯に聞くときの値を機体へ渡す (`HCE VALUE <値> <残り秒>`)。
   * {@link cancelIdentify} と同じく応答は待たない (枠を取らないので、指静脈の照合とぶつからない)。機体は値を持つ間だけ
   * 携帯に聞き、残り秒が過ぎたら自分で捨てる。送るのは名乗りの `CAPS` に `HCE` がある機体だけ。送ったら true
   */
  function sendHceValue(value: string, seconds: number): boolean {
    if (!held || otaLocked || !hasHceCap(deviceInfo.value)) return false
    void writeLine(held, `HCE VALUE ${value} ${seconds}`)
    return true
  }

  // --- ファームの書き込みだけが使う口 (Refs ippoan/alc-app-s3#279, ippoan/alc-app#436) ---

  /**
   * 錠を掛ける。以後 `otaEnd()` まで、機体へ届くのは `otaRequest` だけ。
   * 警告の heartbeat を送っていれば、`HB OK grace=<OTA_GRACE_SEC>` を 1 行書いて見張りを休ませてから止める
   * (書き込みの間は heartbeat が届かず、休ませないと 10 秒で鳴る)
   */
  function otaBegin(): void {
    if (alarmTimer !== null && held) void writeLine(held, `HB OK grace=${OTA_GRACE_SEC}`)
    stopAlarmTimer()
    otaLocked = true
  }

  /** 錠を解く (掛かっていなくても害は無い)。警告デバイスを兼ねる席なら heartbeat を始め直す */
  function otaEnd(): void {
    otaLocked = false
    startAlarmTimer()
  }

  // --- つながったまま無音になる故障 (冒頭の節。使うのは useAlarmWatch だけ) ---

  /**
   * つながっているのに、行が 1 つも来なくなったか。どの種類の行でもよい — NFC だけが止まった機体は
   * ほかの行 (`EVT HEAP` 等) が来るので無音ではない。定期の行を出すと分かったファーム
   * (`EVT NFC_ALIVE` か `EVT NFC_INIT_NG` を 1 度受けた) だけ判定する。書き込み中 (錠) は判定しない
   */
  function isSilent(): boolean {
    if (otaLocked || (nfcAliveAt.value === null && nfcInitNgAt.value === null)) return false
    return nfcAliveState(lastLineAt, Date.now()) === 'stale'
  }

  /** 無音の機体のポートを手放す (以後 10 秒ごとに掴み直す) */
  function dropSilent(): Promise<void> {
    return arbiter.release(CLAIMANT_NAME, 'silent')
  }

  // --- 警告デバイスを兼ねる席の heartbeat (冒頭の「警告デバイスを兼ねる」節。使うのは useAlarmWatch だけ) ---

  /** `line()` の heartbeat を始める。未接続なら握ったときに始まる */
  function alarmStart(line: () => string): void {
    alarmLine = line
    startAlarmTimer()
  }

  /**
   * heartbeat をやめる。`off` が true なら `HB OFF` を 1 行書いて機体の見張りも解く
   * (VoiceS3R に替わったとき。書かずにやめると、途切れたとみなして鳴る)
   */
  function alarmStop(off: boolean): void {
    const wasSending = alarmLine !== null
    alarmLine = null
    stopAlarmTimer()
    if (off && wasSending && held && !otaLocked) void writeLine(held, 'HB OFF')
  }

  /**
   * 意図した reload の直前に、` grace=<RELOAD_GRACE_SEC>` 付きの heartbeat を 1 行書く
   * (useAlarmDevice の `notifyIntentionalReload` が呼ぶ)。送っていなければ何もしない
   */
  function alarmSendGrace(): void {
    if (alarmTimer === null || !held || !alarmLine) return
    void writeLine(held, `${alarmLine()} grace=${RELOAD_GRACE_SEC}`)
  }

  /**
   * 錠に関係なく、行またはバイト列を送って応答 1 つを待つ (`useCoreS3Serial().ota.request` と同じ形)。
   * station も vein も `DEVICE timecard` でこの claimant が握るので、`useSerialOta` はここ経由で
   * ポートを使う (2 本目の claimant を立てない)
   */
  function otaRequest(line: string, matchPrefix: string, timeoutMs: number, errPrefix?: string): Promise<string>
  function otaRequest(bytes: Uint8Array, matchPrefix: string, timeoutMs: number, errPrefix: string): Promise<string>
  function otaRequest(payload: string | Uint8Array, matchPrefix: string, timeoutMs: number, errPrefix?: string): Promise<string> {
    // 実装側の引数は union なので、arbiter のどちらの overload にも当てはまるよう
    // バイト列 overload (errPrefix 必須) の形に寄せて渡す
    return tracked(arbiter.request(CLAIMANT_NAME, payload as Uint8Array, matchPrefix, timeoutMs, errPrefix as string))
  }

  /**
   * `EVT VEIN AUTO …` の行 (先頭を `VEIN ` に替えたもの) を読む。結果の解釈は {@link identify} と同じ ({@link identifiedId})。
   * 覚えの位置は AUTO の `MATCHLOG` からだけ取り、結果を受けたら null に戻す
   */
  function onAutoLine(line: string): void {
    if (line.startsWith('VEIN MATCHLOG')) {
      autoStudyIndex = parseMatchLogStudyIndex(line)
      autoLearnedSlot = parseMatchLogLearnedSlot(line)
      autoDiag = addDiag(autoDiag, line)
      return
    }
    if (line.startsWith('VEIN CAPLOG')) {
      autoDiag = addDiag(autoDiag, line)
      return
    }
    let result: VeinAutoResult
    if (line.startsWith('VEIN ERR')) {
      if (autoUntil <= Date.now()) return
      const reason = line.slice('VEIN ERR'.length).trim()
      console.info(`[vein] 照合 失敗 ${reason}`)
      result = { kind: 'error', reason }
    }
    else if (line.startsWith('VEIN IDENTIFIED ') || line.startsWith('VEIN NOMATCH')) {
      // AUTO を切った後 (本人が決まった 1:1 に入った等) に届いた走りかけの結果と、使う呼び手の居ない結果は捨てる。
      // 共有の lastMatch を上書きしない (1:1 の結果・認証ログの点数を取り違えない)
      if (autoUntil <= Date.now() || (autoWaiters.size === 0 && autoListeners.size === 0)) {
        autoStudyIndex = null
        autoLearnedSlot = null
        autoDiag = NO_DIAG
        return
      }
      const studyIndex = autoStudyIndex
      const learnedSlot = autoLearnedSlot
      const diag = autoDiag
      autoStudyIndex = null
      autoLearnedSlot = null
      autoDiag = NO_DIAG
      try {
        result = { kind: 'result', id: identifiedId(line, studyIndex, learnedSlot, diag) }
      }
      catch (e) {
        result = { kind: 'error', reason: (e as Error).message }
      }
    }
    else return
    autoStudyIndex = null
    autoLearnedSlot = null
    autoDiag = NO_DIAG
    const to = autoWaiters.size > 0 ? autoWaiters : autoListeners
    for (const cb of [...to]) cb(result)
  }

  /**
   * 待機中の照合をファームに任せる (`VEIN AUTO ON <秒>`)。通れば true。古いファーム (`ERR VEIN …`) は false を返し、
   * このページの間は以後送らない。時間切れ・ほかの要求の応答待ちは投げる (呼び手が後で送り直す)。
   * 送り直しは手入れの起動条件の数え ({@link lastActivityAt}・{@link requestsInFlight}) に入れない
   */
  async function autoOn(seconds: number): Promise<boolean> {
    if (autoUnsupported) return false
    if (otaLocked) throw new Error(OTA_LOCKED_MESSAGE)
    const generation = autoGeneration
    try {
      await arbiter.request(CLAIMANT_NAME, `VEIN AUTO ON ${seconds}`, 'OK VEIN AUTO ON', AUTO_TIMEOUT_MS)
    }
    catch (e) {
      if (!(e as Error).message.startsWith('ERR VEIN')) throw e
      autoUnsupported = true
      console.info('[vein] ファームが VEIN AUTO を知らないので、指の合図から照合します')
      return false
    }
    // 応答を待つ間にほかの命令が挟まった: ファームは切っているので、有効と思い込まない
    if (generation !== autoGeneration) return false
    autoUntil = Date.now() + seconds * 1000
    return true
  }

  /**
   * 任せるのを今すぐやめる (同期)。有効のはずなら `VEIN AUTO OFF` を 1 行書く — 応答は待たない (枠を取らないので、
   * 直後の `VEIN SAY` 等を弾かない。有効と分かっている = AUTO を知っているファームなので `ERR` は返らない)。
   * 以後に届く走りかけの AUTO の結果は捨てる ({@link onAutoLine})
   */
  function autoStop(): void {
    const wasOn = autoUntil > 0
    dropAuto()
    if (wasOn && held && !otaLocked) void writeLine(held, 'VEIN AUTO OFF')
  }

  /**
   * AUTO の照合の結果を 1 つ待つ (指の合図から)。モジュールの撮り直しの合図のたびに `onAgain` を呼び、待ちを数え直す。
   * 当たった ID (不一致は null) を返し、ファームの失敗 (`EVT VEIN AUTO ERR`) は reason の Error。`timeoutMs` の間に結果が
   * 来なければ {@link VEIN_AUTO_NO_RESULT} の Error (ファームの AUTO が切れていた。呼び手は画面から照合する)
   */
  function waitAutoResult(onAgain?: () => void, timeoutMs = AUTO_RESULT_WAIT_MS): Promise<number | null> {
    let timer: ReturnType<typeof setTimeout>
    let offAgain = (): void => {}
    return new Promise<number | null>((resolve, reject) => {
      const done = (r: VeinAutoResult): void => {
        clearTimeout(timer)
        autoWaiters.delete(done)
        offAgain()
        if (r.kind === 'result') resolve(r.id)
        else reject(new Error(r.reason))
      }
      const arm = (): void => {
        clearTimeout(timer)
        timer = setTimeout(() => done({ kind: 'error', reason: VEIN_AUTO_NO_RESULT }), timeoutMs)
      }
      offAgain = watchAgain(() => {
        arm()
        onAgain?.()
      })
      arm()
      autoWaiters.add(done)
    })
  }

  /** 待っている呼び手が居ないときの AUTO の結果を受け取る (指の合図が届かなかった回)。返り値で解除 */
  function onAutoResult(cb: (r: VeinAutoResult) => void): () => void {
    autoListeners.add(cb)
    return () => { autoListeners.delete(cb) }
  }

  /**
   * 指が置かれた合図 (`EVT VEIN FINGER`) を受け取る。返り値を呼ぶと解除できる。
   * ファームが「無い → 有る」のときだけ 1 行出す。非対応のファームは `EVT VEIN FINGER UNSUPPORTED`
   * と名乗るので、引数が `FINGER` 1 つだけのときに限って cb を呼ぶ (Refs ippoan/alc-app#436)
   */
  function onFingerPlaced(cb: () => void): () => void {
    return lineDispatch.onEvent((name, args) => {
      if (name === 'VEIN' && args.length === 1 && args[0] === 'FINGER') cb()
    })
  }

  return {
    isSupported,
    isConnected: readonly(isConnected),
    hasPendingRequest: () => requestsInFlight > 0,
    msSinceActivity: () => Date.now() - lastActivityAt,
    deviceInfo: readonly(deviceInfo),
    connect,
    disconnect,
    capture,
    say,
    enroll,
    identify,
    cancelIdentify,
    sendHceValue,
    identifyKeep,
    verify,
    lastMatch: readonly(lastMatch),
    syncWrite,
    syncWriteStudy,
    syncClear,
    syncReadStudy,
    syncInfo,
    security,
    request,
    omronBp: readonly(omronBp),
    nfcAliveAt: readonly(nfcAliveAt),
    nfcInitNgAt: readonly(nfcInitNgAt),
    isSilent,
    dropSilent,
    noteOmronBp,
    setOmronBp,
    startPairing,
    restart,
    ota: { begin: otaBegin, end: otaEnd, request: otaRequest },
    alarm: { start: alarmStart, stop: alarmStop, sendGrace: alarmSendGrace },
    onClose,
    onEvent: lineDispatch.onEvent,
    onFingerPlaced,
    /** ファームが指の見張りを非対応と名乗ったか (`EVT VEIN FINGER UNSUPPORTED`) */
    fingerWatchUnsupported: () => fingerWatchUnsupported,
    onJson: lineDispatch.onJson,
    auto: {
      on: autoOn,
      stop: autoStop,
      /** ファームの AUTO が有効のはずの残り (ms)。無効なら 0 以下 */
      remainingMs: () => autoUntil - Date.now(),
      /** このページで AUTO を使えるか (古いファームと分かれば false) */
      supported: () => !autoUnsupported,
      /** 遠隔の試験の照合中 ({@link holdVeinAuto}) */
      held: () => autoHolds > 0,
      waitResult: waitAutoResult,
      onResult: onAutoResult,
    },
  }
}
