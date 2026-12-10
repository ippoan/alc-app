/**
 * 照合の後の枠の手入れ (入れ替え・覚えの確かめ・他人の枠の書き直し) を預かり、静脈のシリアルが空いたときに回す
 * (Refs ippoan/alc-app#813)。手入れは 1 件で約 4 秒シリアルを占めるので、照合の直後に走らせると音・次の人の照合・
 * 待機中の同期が待たされる。預けるのは照合した画面 (`useVeinEmployeeIdentify`)、回すのはタブに関係なく常に在る
 * `VeinFleetHost` ({@link startVeinTendRunner})。
 *
 * 回す条件は「静脈のシリアルに出している要求が無い」かつ「最後の要求・応答・指の合図から {@link VEIN_TEND_IDLE_MS}」。
 * 1 件ずつ回し、走っている 1 件は書きかけにしないため最後まで走らせる (その間に置かれた指の照合は待つ)。
 * 走っている間だけ新しい版への載せ替えを止める (`holdReloadWhile`)。
 *
 * 素の `VEIN IDENTIFY` で当たった回の認証ログ (`authLogs`) もここから送る: 照合の撮影はモジュールが当たった枠の覚えに
 * 書いているので、覚えを 1 回読んでから送り、その後で入れ替える (入れ替えると覚えが 0 になる)。
 *
 * 預かった件は画面を読み込み直しても消さない: 積む・捨てる・取り出すたびに sessionStorage へ全体を書き、この module を読み込んだ
 * 時点で 1 回読み戻す ({@link VEIN_TEND_RESTORE_MAX_AGE_MS} を越えた件は捨てる)。撮影そのもの (`match.record`) は保存しない。
 * 取り出した時点で保存から消すので、走りかけで読み込み直された 1 件は回さない (書きかけの手入れを 2 回走らせない)。
 */
import type { RequestTokenScope } from '~/utils/api'
import type { VeinAuthLogItem, VeinMatch, VeinModulePort, VeinStudyRead } from '~/utils/vein-module'
import { relearnOnHit, rotateVeinModuleRecord, sendVeinStudyAuthShots } from '~/utils/vein-module'
import { recordVeinLine } from '~/utils/vein-line-log'
import { holdReloadWhile } from '~/composables/useKioskScreen'

/** 預かる件数の上限。溢れたら古い方を捨てる */
export const VEIN_TEND_QUEUE_MAX = 8
/** シリアルの最後の活動からこれだけ空いたら回す */
export const VEIN_TEND_IDLE_MS = 10_000

/** 手入れ 1 件。`scope` は預けた画面の鍵 (回す側で変えない) */
export interface VeinTendJob {
  employeeId: string
  /** 本人の枠に当たった照合 (当たらなかった回は null) */
  match: VeinMatch | null
  /** 本人の枠を入れ替えるか (端末設定) */
  rotate: boolean
  /** 照合の途中で当たった他人の枠 */
  others: ReadonlySet<number>
  /** `match` の枠の覚えから送る認証ログの件 (素の照合で当たった回。無ければ送らない) */
  authLogs?: readonly VeinAuthLogItem[]
  /** 認証ログだけの仕事 (1:N の照合で当たった回): 入れ替え・他人の枠の書き直しはしない */
  authLogOnly?: boolean
  /**
   * 1:N の照合で覚えに書かれた枠 (`match`) の、持ち主の指でない件を消す ({@link relearnOnHit}。`employeeId` は枠の持ち主)。
   * 不一致の回でもモジュールは覚えに書くので、当たらなかった回にも立てる
   */
  pruneStudy?: boolean
  scope?: RequestTokenScope
}

/** 読み戻した件のうち、積んでからこれを越えた件は捨てる */
export const VEIN_TEND_RESTORE_MAX_AGE_MS = 30 * 60_000

interface Queued { key: string; job: VeinTendJob; at: number }

/** 退避先 (sessionStorage) の key */
const PERSIST_KEY = 'alc-vein-tend-queue'

const queue: Queued[] = restoreQueue()
const wakers = new Set<() => void>()

/** 預かっている件全体を sessionStorage へ書く。撮影そのもの (`record`) は落とし、`others` は配列にする。書けなければ黙る */
function persistQueue(): void {
  try {
    sessionStorage.setItem(PERSIST_KEY, JSON.stringify(queue.map(({ key, job, at }) => ({
      key,
      at,
      job: { ...job, match: job.match && { ...job.match, record: null }, others: [...job.others] },
    }))))
  }
  catch {
    // 容量超え・使えない環境 — 失っても照合は止めない
  }
}

/** 保存の形 (`others` が配列) か */
function isStoredItem(q: unknown): q is { key: string; at: number; job: Omit<VeinTendJob, 'others'> & { others: number[] } } {
  const v = q as { key?: unknown; at?: unknown; job?: { employeeId?: unknown; others?: unknown } } | null
  return typeof v?.key === 'string' && typeof v.at === 'number' && typeof v.job?.employeeId === 'string' && Array.isArray(v.job.others)
}

/**
 * 退避した件を読み戻す (この module を読み込んだ時点で 1 回)。積んでから {@link VEIN_TEND_RESTORE_MAX_AGE_MS} を越えた件は
 * 捨てる (`PC VEIN TEND EXPIRED <key>`)。壊れた値・使えない環境は何も読まず空で始める
 */
function restoreQueue(): Queued[] {
  let raw: unknown
  try {
    raw = JSON.parse(sessionStorage.getItem(PERSIST_KEY) ?? '[]')
  }
  catch {
    return []
  }
  if (!Array.isArray(raw) || !raw.every(isStoredItem)) return []
  const now = Date.now()
  const restored: Queued[] = []
  for (const { key, at, job } of raw) {
    if (now - at > VEIN_TEND_RESTORE_MAX_AGE_MS) recordVeinLine(`PC VEIN TEND EXPIRED ${key}`)
    else restored.push({ key, at, job: { ...job, others: new Set(job.others) } })
  }
  if (restored.length > 0) recordVeinLine(`PC VEIN TEND RESTORED ${restored.length}`)
  return restored
}

/** 同じ枠の仕事を見分ける鍵 (ログの `<id>` にも使う): 本人の枠に当たればその枠、外れたら当たった他人の枠の並び */
function tendKey(job: VeinTendJob): string {
  return job.match ? String(job.match.id) : [...job.others].sort((a, b) => a - b).join(',')
}

/**
 * 同じ枠の古い仕事を新しい仕事で置き換える。古い方の認証ログの件は、新しい照合が書いた覚えの位置 (`match.studyIndex`) と違えば
 * 引き継ぐ。同じ位置・位置が分からない (撮ってから照合した回・他人の枠の仕事) の件は新しい撮影で上書きされたので捨てる
 * (`PC VEIN AUTHLOG SKIP OVERWRITTEN <id>`)。新しい方が認証ログだけの仕事なら、古い方の手入れ (入れ替え・確かめ) は残す
 */
function replaceJob(key: string, old: VeinTendJob, job: VeinTendJob): VeinTendJob {
  const written = job.match?.studyIndex
  const kept = (old.authLogs ?? []).filter((item) => {
    if (typeof written === 'number' && item.studyIndex !== written) return true
    recordVeinLine(`PC VEIN AUTHLOG SKIP OVERWRITTEN ${key}`)
    return false
  })
  const authLogs = [...kept, ...job.authLogs ?? []]
  if (job.authLogOnly && !old.authLogOnly) return { ...old, authLogs }
  return { ...job, authLogs, ...(job.pruneStudy || old.pruneStudy ? { pruneStudy: true } : {}) }
}

/** 手入れを預ける。手入れするものが無ければ何もしない。同じ枠の仕事は新しい方で置き換える ({@link replaceJob}) */
export function enqueueVeinTend(job: VeinTendJob): void {
  if (job.match === null && job.others.size === 0) return
  const key = tendKey(job)
  const same = queue.findIndex(q => q.key === key)
  if (same >= 0) job = replaceJob(key, queue.splice(same, 1)[0]!.job, job)
  queue.push({ key, job, at: Date.now() })
  recordVeinLine(`PC VEIN TEND QUEUED ${key}`)
  while (queue.length > VEIN_TEND_QUEUE_MAX) recordVeinLine(`PC VEIN TEND DROPPED ${queue.shift()!.key}`)
  persistQueue()
  for (const wake of [...wakers]) wake()
}

/** 預かっている件数 */
export function pendingVeinTendCount(): number {
  return queue.length
}

/** テスト用の後始末 (本番の経路からは呼ばない) */
export function resetVeinTendQueue(): void {
  queue.length = 0
  wakers.clear()
  sessionStorage.removeItem(PERSIST_KEY)
}

/**
 * 手入れ 1 件を走らせる。順番は認証ログ (覚えを 1 回読んで送る) → 入れ替え (`rotate` が真のとき) → 本人の枠の覚えの確かめ →
 * 他人の枠の書き直し。1:N の仕事 (`authLogOnly`) は認証ログ → (`pruneStudy` なら) 枠の持ち主の指でない覚えを消す、で終わる。認証ログは入れ替えより必ず先 (入れ替えると覚えが 0 になる)。読んだ覚えは入れ替え・確かめに使い回す。
 * 入れ替えが枠を書き直したら覚えは 0 なので確かめは飛ばす。認証ログだけの仕事は送って終わる
 */
export async function runVeinTendJob(port: VeinModulePort, job: VeinTendJob): Promise<void> {
  const { employeeId, match, rotate, others, scope, authLogs = [] } = job
  let read: VeinStudyRead | undefined
  if (match && authLogs.length > 0) read = await sendVeinStudyAuthShots(port, match.id, employeeId, authLogs, scope)
  if (job.authLogOnly) {
    if (job.pruneStudy && match) await relearnOnHit(port, match.id, employeeId, scope, read)
    return
  }
  if (match && !(rotate && await rotateVeinModuleRecord(port, match, employeeId, scope, read))) {
    await relearnOnHit(port, match.id, employeeId, scope, read)
  }
  for (const id of others) {
    if (id !== match?.id) await relearnOnHit(port, id, employeeId, scope)
  }
}

export interface VeinTendRunnerOptions {
  /** 手入れに使うポート (useVeinSerial のシングルトン) */
  port: VeinModulePort
  /** 静脈のシリアルに応答待ちの要求があるか */
  hasPendingRequest: () => boolean
  /** 静脈のシリアルの最後の活動 (要求・応答・指の合図) からのミリ秒 */
  msSinceActivity: () => number
}

/**
 * 預かった手入れを、シリアルが空いたときに 1 件ずつ回し始める。返り値で止める (走っている 1 件は最後まで走る)
 */
export function startVeinTendRunner(o: VeinTendRunnerOptions): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  let running = false
  let stopped = false

  function schedule(): void {
    if (stopped || running || timer !== null || queue.length === 0) return
    const wait = o.hasPendingRequest() ? VEIN_TEND_IDLE_MS : Math.max(0, VEIN_TEND_IDLE_MS - o.msSinceActivity())
    timer = setTimeout(() => { void tick() }, wait)
  }

  async function tick(): Promise<void> {
    timer = null
    // 別の回し手が先に取った
    if (queue.length === 0) return
    if (o.hasPendingRequest() || o.msSinceActivity() < VEIN_TEND_IDLE_MS) return schedule()
    const { key, job, at } = queue.shift()!
    persistQueue()
    running = true
    recordVeinLine(`PC VEIN TEND RUN ${key} waited=${Date.now() - at}`)
    try {
      await holdReloadWhile(() => runVeinTendJob(o.port, job))
    }
    catch (e) {
      console.warn('[vein] 照合の後の枠の手入れに失敗しました:', e)
    }
    running = false
    schedule()
  }

  wakers.add(schedule)
  schedule()
  return () => {
    stopped = true
    wakers.delete(schedule)
    if (timer !== null) clearTimeout(timer)
    timer = null
  }
}
