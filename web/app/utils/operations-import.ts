/**
 * 点呼簿の「運行を取り込む」(Refs ippoan/alc-app#1214): 読取日 1 日分の運行を取り込ませ、終わるまで待つ。
 *
 * 押した後、15 秒ごとに進み具合を読み、取り込みを頼んだ会社が全部「その読取日で、押した後に頼まれて、その後に終わった」に
 * なったら終わり。15 分で打ち切る。日付は全部 JST の `YYYY-MM-DD` の文字列で扱う。
 */
import type { OperationsImportCompStatus } from '~/types'
import { getOperationsImportStatus, startOperationsImport } from '~/utils/api'

export const OPERATIONS_IMPORT_POLL_MS = 15_000
export const OPERATIONS_IMPORT_TIMEOUT_MS = 15 * 60_000
/** 端末とサーバーの時計のずれの許し。頼んだ時刻が押した時刻よりこれだけ前でも、今回の取り込みとみなす */
const CLOCK_SKEW_MS = 60_000

export interface OperationsImportSummary {
  /** 最後に終わった時刻 (ISO) */
  finishedAt: string
  uploaded: number
  failed: number
  /** 丸ごと取り込めなかった会社の数 */
  failedComps: number
}

const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) : Number.NaN)

/**
 * relay に頼んだ仕事の会社ごとの状態 `r` が、読取日 `readDate` で、押した時刻 `pressedAt` の後に頼まれ、その後に終わったか (pure)。
 * 「運行を取り込む」と「動態を取り直す」で使う
 */
export function finishedAfter(
  r: { read_date: string | null, requested_at: string | null, finished_at: string | null } | undefined,
  readDate: string,
  pressedAt: number,
): boolean {
  return !!r && r.read_date === readDate && ms(r.requested_at) >= pressedAt - CLOCK_SKEW_MS && ms(r.finished_at) >= ms(r.requested_at)
}

/**
 * 頼んだ会社 (`queued`) が全部、読取日 `readDate` で、押した時刻 `pressedAt` の後に頼まれ、その後に終わったか (pure)。
 * 終わっていれば集計を、まだなら null を返す
 */
export function finishedImport(
  results: OperationsImportCompStatus[],
  queued: string[],
  readDate: string,
  pressedAt: number,
): OperationsImportSummary | null {
  const mine = queued.map(id => results.find(r => r.comp_id === id))
  if (!mine.every(r => finishedAfter(r, readDate, pressedAt))) return null
  const list = mine as OperationsImportCompStatus[]
  return {
    finishedAt: new Date(Math.max(...list.map(r => ms(r.finished_at)))).toISOString(),
    uploaded: list.reduce((n, r) => n + (r.uploaded ?? 0), 0),
    failed: list.reduce((n, r) => n + (r.failed ?? 0), 0),
    failedComps: list.filter(r => r.error).length,
  }
}

/**
 * `pollMs` ごとに `check` を呼び、null でない値が返ったらそれを返す。`stopped()` が true になったら (画面を離れた) null。
 * `timeoutMs` 待っても終わらなければ `timeout()` を投げる。「運行を取り込む」と「動態を取り直す」で使う
 */
export async function pollRelayJob<T>(
  check: () => Promise<T | null>,
  stopped: () => boolean,
  opts: { pollMs: number, timeoutMs: number, timeout: () => Error },
): Promise<T | null> {
  for (let waited = 0; waited < opts.timeoutMs;) {
    await new Promise(resolve => setTimeout(resolve, opts.pollMs))
    waited += opts.pollMs
    if (stopped()) return null
    const done = await check()
    if (done) return done
  }
  throw opts.timeout()
}

/** 取り込みを頼めなかった・進み具合を読めなかったときに出す 1 行 */
export function importErrorMessage(e: unknown): string {
  switch ((e as { status?: number })?.status) {
    case 400: return '取り込めない日付です。今日までの日付を選んでください'
    case 401:
    case 403: return '運行を取り込めるのは運行管理者か管理者だけです。ログインし直してください'
    case 404: return 'この会社はデジタコの運行を取り込む設定がありません'
    default: return `運行を取り込めませんでした: ${(e as Error)?.message ?? e}`
  }
}

export class OperationsImportTimeout extends Error {
  constructor() {
    super('15 分たっても取り込みが終わりませんでした。しばらくしてから「照合」で読み直してください')
  }
}

/**
 * 読取日 `readDate` の運行を取り込ませ、終わるまで待って集計を返す。`stopped()` が true になったら (画面を離れた)
 * 待つのをやめて null。頼めない・読めないときは投げる (理由は {@link importErrorMessage})
 */
export async function importOperations(readDate: string, stopped: () => boolean): Promise<OperationsImportSummary | null> {
  const pressedAt = Date.now()
  const { queued } = await startOperationsImport(readDate)
  if (!queued.length) return { finishedAt: new Date().toISOString(), uploaded: 0, failed: 0, failedComps: 0 }
  return pollRelayJob(
    async () => finishedImport((await getOperationsImportStatus()).results, queued, readDate, pressedAt),
    stopped,
    { pollMs: OPERATIONS_IMPORT_POLL_MS, timeoutMs: OPERATIONS_IMPORT_TIMEOUT_MS, timeout: () => new OperationsImportTimeout() },
  )
}
