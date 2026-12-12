import type { ApiVeinGeneration, ApiVeinServedDevice, VeinFleetDevice } from '~/utils/api'
import { kioskVersionAtLeast } from '~/utils/kiosk-remote'
import { sameVeinDevice } from '~/utils/vein-device-label'
import { servedRecordText, servedSyncText } from '~/utils/vein-trim-view'
import { nativeMarkOf } from '~/utils/vein-generations'

/**
 * 「人 × 端末」の一覧表 (指静脈の管理画面。Refs ippoan/alc-app#745) の組み立て。
 * ★ 書き込みの状態 (済み / 未 / 報告なし) はサーバーの `sync.state` をそのまま写す。画面で判定し直さない
 *   (端末の entries の module_id / version で ✓⚠ を決めることもしない。正は端末の書き直しの報告 1 本)
 */

/**
 * 端末が書き直しの報告 (`postVeinDeviceSyncReport`) を送れる最初の画面の版。
 * 報告を足した commit 8323e9c (#915) を最初に含むタグが v0.0.706。これより古い画面は報告を送れないので
 * 「報告なし」は「まだ書いていない」ではなく「版が古くて言えない」
 */
export const VEIN_SYNC_REPORT_MIN_VERSION = 'v0.0.706'

/** 端末の最後の報告がこれより古いと見出しに印を出す (ミリ秒) */
export const REPORT_STALE_MS = 24 * 60 * 60 * 1000

/** 見出しに出す画面の版 (staging の commit SHA は頭 7 字)。報告に版が無ければ「不明」 */
export function appVersionText(d: Pick<VeinFleetDevice, 'app_version'>): string {
  const v = d.app_version
  if (!v) return '不明'
  return /^[0-9a-f]{40}$/.test(v) ? v.slice(0, 7) : v
}

/** この端末の画面は書き直しの報告を送れる版か (版が分からない・古い画面は false) */
export function canReportSync(d: Pick<VeinFleetDevice, 'app_version'>): boolean {
  return kioskVersionAtLeast(d.app_version, VEIN_SYNC_REPORT_MIN_VERSION)
}

/** 端末の最後の報告が 24 時間より古いか */
export function isReportStale(d: Pick<VeinFleetDevice, 'reported_at_ms'>, now: number): boolean {
  return now - d.reported_at_ms > REPORT_STALE_MS
}

/**
 * マスの文字: 配っている世代の番号 (`g3`)。この端末だけ承認待ちの世代は `g4*`、枚を外した記録は `g3R`、
 * 一時除外は `外`、配る世代が無ければ `−`
 */
export function cellLabel(d: Pick<ApiVeinServedDevice, 'record_kind' | 'generation' | 'generation_state'>): string {
  if (d.record_kind === 'excluded') return '外'
  if (d.generation === null) return '−'
  return `g${d.generation}${d.generation_state === 'pending_own' ? '*' : ''}${d.record_kind === 'trimmed' ? 'R' : ''}`
}

/** 書き込みの状態の印 */
const SYNC_MARK: Record<ApiVeinServedDevice['sync']['state'], string> = {
  synced: '✓',
  stale: '⚠',
  none: '?',
}

export interface MatrixPerson {
  employeeId: string
  name: string
  /** 取れた端末ごとの配信。まだ・取れなかったときは null */
  served: ApiVeinServedDevice[] | null
  /** 取れなかった理由 */
  error: string | null
  /** いま全体の最新として配っている世代の番号 (承認済みの一番新しい)。分からなければ null */
  serving?: number | null
  /** 世代の一覧 (報告 hash が登録した端末の古い世代と同じかを見て、「場」と ⚠ を分ける) */
  gens?: ApiVeinGeneration[]
}

export interface MatrixCell {
  /** マスが空 (サーバーがその端末を答えなかった・取れていない) */
  empty: boolean
  abbr: string
  mark: string
  state: ApiVeinServedDevice['sync']['state'] | null
  /** この端末だけ承認待ちの世代を使っているマス */
  pending: boolean
  /** その場で撮った記録を使い続けている世代の番号 (⚠ ではなく「場」にする)。そうでなければ null */
  onSpot: number | null
  /** N を付けるマス (その場で撮った記録。配っている世代とそろっていても付く) */
  native: boolean
  /** 報告なしのうち、端末の版が古くて報告を送れないもの */
  oldVersion: boolean
  title: string
}

export interface MatrixRow {
  person: MatrixPerson
  cells: MatrixCell[]
  /** ⚠ (本当に古い版のまま) のマスがある。食い違っている「N」のマスは含めない */
  hasStale: boolean
  hasOnSpot: boolean
}

export interface MatrixSummary {
  stalePeople: number
  /** 配っている世代と食い違ったまま、その場で撮った記録 (N) を使い続けているマスがある人 (そろっている N は数えない) */
  onSpotPeople: number
  /** 報告なしのマス (版が古い端末のものは数えない) */
  noneCells: number
  oldDevices: number
  /** 端末ごとの、この端末だけ承認待ちの世代を使っている人の数 (端末の並びと同じ) */
  pendingByDevice: number[]
}

const EMPTY_CELL: MatrixCell = { empty: true, abbr: '', mark: '', state: null, pending: false, onSpot: null, native: false, oldVersion: false, title: '' }

function cellOf(p: MatrixPerson, dev: VeinFleetDevice): MatrixCell {
  if (!p.served) return { ...EMPTY_CELL, title: p.error ?? '読み込み中' }
  const d = p.served.find(s => sameVeinDevice(s.device_id, dev.device_id))
  if (!d) return { ...EMPTY_CELL, title: 'サーバーはこの端末を答えませんでした' }
  const state = d.sync.state
  const entry = dev.entries.find(e => e.employee_id === p.employeeId)
  const { native, generation: onSpot } = nativeMarkOf(d, p.gens, entry)
  // 枚を外した記録 (R) は登録した端末でも書き直すので native が消える。登録した端末だと分かるように N を残して `g1NR` にする
  const registeredTrim = !native && d.record_kind === 'trimmed'
    && (p.gens ?? []).some(g => g.generation === d.generation && sameVeinDevice(g.registered_device_id, dev.device_id))
  const oldVersion = state === 'none' && !canReportSync(dev)
  const sync = oldVersion
    ? `版が古い (画面 ${appVersionText(dev)}): 書き直しの報告を送れない版です`
    : onSpot !== null
      ? onSpotText(onSpot)
      : native ? `N (その場で撮った記録) / ${servedSyncText(d)}` : registeredTrim ? `N (この端末で登録した世代。外した枚を除いて書き直し) / ${servedSyncText(d)}` : servedSyncText(d)
  return {
    empty: false,
    abbr: onSpot !== null ? `g${onSpot}` : native ? `${cellLabel(d)}N` : registeredTrim ? cellLabel(d).replace(/R$/, 'NR') : cellLabel(d),
    mark: onSpot !== null ? 'N' : SYNC_MARK[state],
    native,
    state,
    onSpot,
    pending: d.generation_state === 'pending_own',
    oldVersion,
    title: `${servedRecordText(d)} / ${sync}`,
  }
}

/** 行 (⚠ がある人を上に。それ以外は元の順) と件数のまとめ */
export function buildMatrix(
  people: MatrixPerson[],
  devices: VeinFleetDevice[],
): { rows: MatrixRow[], summary: MatrixSummary } {
  const built = people.map((person): MatrixRow => {
    const cells = devices.map(dev => cellOf(person, dev))
    return { person, cells, hasStale: cells.some(c => c.state === 'stale' && c.onSpot === null), hasOnSpot: cells.some(c => c.onSpot !== null) }
  })
  const rows = [...built.filter(r => r.hasStale), ...built.filter(r => !r.hasStale)]
  const summary: MatrixSummary = {
    stalePeople: built.filter(r => r.hasStale).length,
    onSpotPeople: built.filter(r => r.hasOnSpot).length,
    noneCells: built.reduce((n, r) => n + r.cells.filter(c => c.state === 'none' && !c.oldVersion).length, 0),
    oldDevices: devices.filter(d => !canReportSync(d)).length,
    pendingByDevice: devices.map((_, i) => built.filter(r => r.cells[i]!.pending).length),
  }
  return { rows, summary }
}

/** 食い違っている「N」のマスの説明 (マスに重ねたときと端末の欄) */
export function onSpotText(generation: number): string {
  return `N (g${generation} をこの端末でその場で撮った記録で使用中。書き換えていない)`
}

/**
 * まとめの 1 行: `⚠ 古い版のまま 3 人 / N 配っている世代と違う 1 人 / 報告なし 12 マス / 版が古い端末 2 台`。
 * 記号だけだと何を数えたか読めないので言葉を添える (N はそろっている N を数えない)
 */
export function matrixSummaryText(s: MatrixSummary): string {
  return `⚠ 古い版のまま ${s.stalePeople} 人 / N 配っている世代と違う ${s.onSpotPeople} 人 / 報告なし ${s.noneCells} マス / 版が古い端末 ${s.oldDevices} 台`
}
