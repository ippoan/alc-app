/**
 * 旧アルコール検知機の PC の側: フォルダの設定と、頼まれたときに読んで返す中身を作る (Refs ippoan/alc-app#1114)。
 *
 * 見る側の画面の合図 (`legacy_alc_read`) は運行管理者席の購読 (`ManagerSeatRemoteHost`) に届き、`kiosk-remote.ts` が
 * ここを呼ぶ。読むのは**この PC に保存したフォルダだけ** (見る側からは指定できない)。拡張 alc-cam → 同じ PC の host が
 * ファイルを読む。読んだ記録はどこにも保存しない。
 *
 * フォルダは 2 つまで (点呼の記録と、対面を含む測定の記録が別の場所に在る)。1 つずつ読んで 1 つの表に合わせる。
 * どちらにどちらの形のファイルが在ってもよい (行の形で見分ける)。
 *
 * この PC の「旧検知機」タブは、合図を通さずにここを直接呼ぶ (席の鍵や中継がつながらなくても自分の記録は見られるように)。
 */
import { readonly, ref, type Ref } from 'vue'
import { askExtension, knownExtensionVersion } from '~/utils/alc-cam-extension'
import { buildLegacyAlcTable, describeSkippedFiles, fitLegacyAlcRows, type LegacyAlcReply } from '~/utils/legacy-alc'

/** フォルダの設定の key (1 つ目・2 つ目)。1 つ目はフォルダが 1 つだった頃の key のまま (設定し直さずに済むように) */
export const LEGACY_ALC_DIR_KEYS = ['alc-legacy-alc-dir', 'alc-legacy-alc-dir-2'] as const
export const LEGACY_ALC_DIR_LABELS = ['1 つ目のフォルダ', '2 つ目のフォルダ'] as const
/** 拡張の返事を待つ上限 (1 フォルダ分。host の時間切れの 10 秒より長く、2 フォルダ続けても見る側の待ち 40 秒より短く) */
export const LEGACY_ALC_READ_TIMEOUT_MS = 15_000
/** フォルダを選ぶ窓の返事を待つ上限 (拡張の側の 5 分より少し長く) */
export const LEGACY_ALC_PICK_TIMEOUT_MS = 5 * 60_000 + 15_000
/** 返す行の JSON の長さの上限。recorder が受ける返事は 64KB までなので、ほかの項目の分を空ける */
export const LEGACY_ALC_ROWS_MAX_LENGTH = 60_000

/** 何のために読むか: この PC の表 (`direct`)・ほかの PC に頼まれた (`relay`)・設定の確かめ (`save`) */
export type LegacyAlcVia = 'direct' | 'relay' | 'save'
/** 文言の主語。同じ失敗でも、その PC で見るときと、ほかの PC から見るときで変わる */
type Whose = 'この PC' | '旧検知機の PC'

/** 拡張が無い・止まっている (OFF・異常終了) ときの案内 */
export function extensionStoppedMessage(whose: Whose): string {
  return `${whose} の拡張 alc-cam が動いていません。Chrome で chrome://extensions を開き、「デベロッパー モード」と「alc-cam 拠点中継」が両方 ON か確かめてください。両方 ON なのに直らないときは、「alc-cam 拠点中継」を一度 OFF にして ON に戻し、画面を開き直してください`
}
/** 上限まで待っても返事が無いとき。拡張が ON のまま固まっていることがあり、待っても直らない (OFF → ON と画面の開き直しで直る) */
export function extensionTimeoutMessage(whose: Whose): string {
  const page = whose === 'この PC' ? 'この画面' : 'その PC の画面'
  return `${whose} の拡張から時間内に返事がありませんでした。Chrome で chrome://extensions を開き、「alc-cam 拠点中継」を一度 OFF にして ON に戻してから、${page}を開き直してください`
}
export const LEGACY_ALC_OLD_EXTENSION = '拡張の更新を待ってください'

/** 2 つのフォルダ (未設定は空) */
export type LegacyAlcDirs = readonly [string, string]

/** `ofFolder`: フォルダごとの理由 (どのフォルダかを添える)。偽なら拡張の側の理由で、どちらのフォルダでも同じ */
type ReadResult = { ok: true, files: { data: string }[], skipped: string[] } | { ok: false, reason: string, ofFolder: boolean }

/** この PC の旧検知機のフォルダ。保存するとすぐ変わる */
const dirs = ref<LegacyAlcDirs | null>(null)

export function useLegacyAlcDirs(): Readonly<Ref<LegacyAlcDirs>> {
  dirs.value ??= [localStorage.getItem(LEGACY_ALC_DIR_KEYS[0]) ?? '', localStorage.getItem(LEGACY_ALC_DIR_KEYS[1]) ?? '']
  return readonly(dirs) as Readonly<Ref<LegacyAlcDirs>>
}

/** 記録を読む側の PC か (どちらか 1 つでもフォルダが在る) */
export function hasLegacyAlcDir(d: LegacyAlcDirs): boolean {
  return d.some(Boolean)
}

/** 診断ログの 1 行 (`appConsoleCapture` が写す)。**フォルダの場所・氏名・コード・host の文言そのものは書かない** */
function log(text: string): void {
  console.info(`[legacy-alc] ${text} ext=${knownExtensionVersion() ?? '-'}`)
}

/** 拡張の返す失敗の種類 (文言は書かずに種類だけログに出す) */
function errorKind(error: string | undefined): string {
  if (error === 'unknown') return 'old-extension'
  if (error?.includes('答えがありません')) return 'host-no-answer'
  if (error?.includes('繋がりません')) return 'host-disconnected'
  return 'host-error'
}

/** 拡張に頼んでフォルダ (`index` 番目) を 1 回読む。拡張が動いていない・古い・読めないは理由の文言にする */
async function readFolder(path: string, index: number, via: LegacyAlcVia): Promise<ReadResult> {
  const whose = via === 'relay' ? '旧検知機の PC' : 'この PC'
  const startedAt = Date.now()
  const note = (text: string) => log(`read via=${via} folder=${index + 1} ${text} ms=${Date.now() - startedAt}`)
  const outcome = await askExtension({ type: 'legacy_alc_read', dir: path }, LEGACY_ALC_READ_TIMEOUT_MS)
  if (outcome.kind === 'absent') {
    note('ok=false reason=no-extension')
    return { ok: false, reason: extensionStoppedMessage(whose), ofFolder: false }
  }
  if (outcome.kind === 'timeout') {
    note('ok=false reason=timeout')
    return { ok: false, reason: extensionTimeoutMessage(whose), ofFolder: false }
  }
  const reply = outcome.reply as Partial<{
    ok: boolean
    files: { data: string }[]
    skipped: { reason: string }[]
    error: string
  }>
  if (reply.ok) {
    const files = reply.files ?? []
    const skipped = (reply.skipped ?? []).map(s => s.reason)
    note(`ok=true files=${files.length} skipped=${skipped.length}`)
    return { ok: true, files, skipped }
  }
  note(`ok=false reason=${errorKind(reply.error)}`)
  if (reply.error === 'unknown') return { ok: false, reason: LEGACY_ALC_OLD_EXTENSION, ofFolder: false }
  return { ok: false, reason: reply.error || 'フォルダを読めませんでした', ofFolder: true }
}

/** 失敗の文言の一覧。同じ理由は 1 回だけ出し、フォルダごとの理由にはどのフォルダかを添える */
function describeFailures(failures: readonly { label: string, reason: string, ofFolder: boolean }[]): string[] {
  const labels = new Map<string, string[]>()
  for (const f of failures) labels.set(f.reason, [...(labels.get(f.reason) ?? []), ...(f.ofFolder ? [f.label] : [])])
  return [...labels].map(([reason, of]) => (of.length ? `${of.join('・')}: ${reason}` : reason))
}

/**
 * 在るフォルダを 1 つずつ読み (host を同時に 2 つ起こさない)、表に出す行だけの返事を作る。1 つでも読めれば表は返す。
 * 失敗の文言の主語は、ほかの PC へ返すとき (`relay`) だけ「旧検知機の PC」になる
 */
export async function answerLegacyAlcRead(paths: LegacyAlcDirs, via: LegacyAlcVia): Promise<LegacyAlcReply & { done: true }> {
  const files: { data: string }[] = []
  const skipped: string[] = []
  const failed: { label: string, reason: string, ofFolder: boolean }[] = []
  let readable = false
  for (const [i, path] of paths.entries()) {
    if (!path) continue
    const read = await readFolder(path, i, via)
    if (!read.ok) {
      failed.push({ label: LEGACY_ALC_DIR_LABELS[i]!, reason: read.reason, ofFolder: read.ofFolder })
      continue
    }
    readable = true
    files.push(...read.files)
    skipped.push(...read.skipped)
  }
  const failures = describeFailures(failed)
  if (!readable) return { done: true, ok: false, reason: failures.join('、') }
  const table = buildLegacyAlcTable(files)
  const fitted = fitLegacyAlcRows(table.rows, LEGACY_ALC_ROWS_MAX_LENGTH)
  log(`table via=${via} rows=${fitted.rows.length} dropped=${fitted.dropped} unreadable=${table.unreadable}`)
  return {
    done: true,
    ok: true,
    result: {
      ...fitted,
      unreadable: table.unreadable,
      skipped,
      failures,
      read_at: new Date().toISOString(),
    },
  }
}

export interface LegacyAlcSaveResult {
  message: string
  /** フォルダごとの、1 回読んだ結果 (空にした欄は載せない。両方が同じ理由で読めなければ 1 つにまとめる) */
  folders: { label: string, ok: boolean, message: string }[]
}

/** 1 フォルダを読んだ結果の文言 */
function describeRead(read: ReadResult): { ok: boolean, message: string } {
  if (!read.ok) return { ok: false, message: read.reason }
  const skipped = describeSkippedFiles(read.skipped)
  const readable = read.files.length ? `${read.files.length} 本読めました` : ''
  const message = [readable, skipped].filter(Boolean).join('。')
    || '直近 7 日の記録のファイルが見つかりませんでした。フォルダを確かめてください'
  return { ok: !!readable && !skipped, message }
}

/** 入力の前後の空白と `""` を外す (エクスプローラーの「パスのコピー」は `""` 付きで貼り付く) */
const cleanPath = (input: string) => input.trim().replace(/^"(.*)"$/, '$1').trim()

/** 保存して、`readIndexes` のフォルダを 1 つずつ読んだ結果を返す。両方空なら読む側をやめる */
async function store(paths: LegacyAlcDirs, readIndexes: readonly number[]): Promise<LegacyAlcSaveResult> {
  dirs.value = paths
  for (const [i, key] of LEGACY_ALC_DIR_KEYS.entries()) {
    if (paths[i]) localStorage.setItem(key, paths[i])
    else localStorage.removeItem(key)
  }
  if (!hasLegacyAlcDir(paths)) return { message: '保存しました。ほかの PC からは見られなくなりました', folders: [] }
  const folders: LegacyAlcSaveResult['folders'] = []
  for (const i of readIndexes) {
    if (!paths[i]) continue
    const result = { label: LEGACY_ALC_DIR_LABELS[i]!, ...describeRead(await readFolder(paths[i], i, 'save')) }
    const same = folders.find(f => !f.ok && f.message === result.message)
    if (same) same.label += `・${result.label}`
    else folders.push(result)
  }
  return { message: '保存しました', folders }
}

/** 2 つのフォルダを保存し、在るものを 1 つずつ読んで結果を返す */
export async function saveLegacyAlcDirs(inputs: LegacyAlcDirs): Promise<LegacyAlcSaveResult> {
  return store([cleanPath(inputs[0]), cleanPath(inputs[1])], [0, 1])
}

/** 片方のフォルダだけを保存して読む。もう片方は保存してあるまま */
export async function saveLegacyAlcDir(index: 0 | 1, input: string): Promise<LegacyAlcSaveResult> {
  const [first, second] = useLegacyAlcDirs().value
  const path = cleanPath(input)
  return store(index === 0 ? [path, second] : [first, path], [index])
}

/**
 * この PC にフォルダを選ぶ窓を出し (拡張 alc-cam 0.5.20〜)、選んだ場所を返す。取り消したら `dir: null`。
 * `current` は窓で最初に開く場所 (空でもよい)
 */
export async function pickLegacyAlcDir(current: string): Promise<{ ok: true, dir: string | null } | { ok: false, error: string }> {
  const outcome = await askExtension({ type: 'legacy_alc_pick', dir: cleanPath(current) }, LEGACY_ALC_PICK_TIMEOUT_MS)
  if (outcome.kind === 'absent') {
    log('pick ok=false reason=no-extension')
    return { ok: false, error: extensionStoppedMessage('この PC') }
  }
  if (outcome.kind === 'timeout') {
    log('pick ok=false reason=timeout')
    return { ok: false, error: extensionTimeoutMessage('この PC') }
  }
  const reply = outcome.reply as Partial<{ ok: boolean, dir: string | null, error: string }>
  log(reply.ok ? `pick ok=true picked=${!!reply.dir}` : `pick ok=false reason=${errorKind(reply.error)}`)
  if (reply.ok) return { ok: true, dir: reply.dir || null }
  if (reply.error === 'unknown') return { ok: false, error: `${LEGACY_ALC_OLD_EXTENSION}。場所を入力して保存することもできます` }
  return { ok: false, error: reply.error || 'フォルダを選べませんでした' }
}
