import type { ApiVeinServedDevice, VeinFleetDevice } from '~/utils/api'
import { kioskVersionAtLeast } from '~/utils/kiosk-remote'
import { sameVeinDevice } from '~/utils/vein-device-label'
import { servedRecordText, servedSyncText } from '~/utils/vein-trim-view'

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

/** 配っている記録の種類の略記 (知らない種類は「不」) */
const KIND_ABBR: Record<ApiVeinServedDevice['record_kind'], string> = {
  own: '自',
  other: '引',
  base: '基',
  excluded: '外',
  trimmed: '印',
}

export function kindAbbr(kind: string): string {
  return (KIND_ABBR as Record<string, string>)[kind] ?? '不'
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
}

export interface MatrixCell {
  /** マスが空 (サーバーがその端末を答えなかった・取れていない) */
  empty: boolean
  abbr: string
  mark: string
  state: ApiVeinServedDevice['sync']['state'] | null
  /** 報告なしのうち、端末の版が古くて報告を送れないもの */
  oldVersion: boolean
  title: string
}

export interface MatrixRow {
  person: MatrixPerson
  cells: MatrixCell[]
  hasStale: boolean
}

export interface MatrixSummary {
  stalePeople: number
  /** 報告なしのマス (版が古い端末のものは数えない) */
  noneCells: number
  oldDevices: number
}

const EMPTY_CELL: MatrixCell = { empty: true, abbr: '', mark: '', state: null, oldVersion: false, title: '' }

function cellOf(
  p: MatrixPerson,
  dev: VeinFleetDevice,
  deviceLabel: (id: string) => string,
): MatrixCell {
  if (!p.served) return { ...EMPTY_CELL, title: p.error ?? '読み込み中' }
  const d = p.served.find(s => sameVeinDevice(s.device_id, dev.device_id))
  if (!d) return { ...EMPTY_CELL, title: 'サーバーはこの端末を答えませんでした' }
  const state = d.sync.state
  const oldVersion = state === 'none' && !canReportSync(dev)
  const sync = oldVersion
    ? `版が古い (画面 ${appVersionText(dev)}): 書き直しの報告を送れない版です`
    : servedSyncText(d)
  return {
    empty: false,
    abbr: kindAbbr(d.record_kind),
    mark: SYNC_MARK[state],
    state,
    oldVersion,
    title: `${servedRecordText(d, deviceLabel)} / ${sync}`,
  }
}

/** 行 (⚠ がある人を上に。それ以外は元の順) と件数のまとめ */
export function buildMatrix(
  people: MatrixPerson[],
  devices: VeinFleetDevice[],
  deviceLabel: (id: string) => string,
): { rows: MatrixRow[], summary: MatrixSummary } {
  const built = people.map((person): MatrixRow => {
    const cells = devices.map(dev => cellOf(person, dev, deviceLabel))
    return { person, cells, hasStale: cells.some(c => c.state === 'stale') }
  })
  const rows = [...built.filter(r => r.hasStale), ...built.filter(r => !r.hasStale)]
  const summary: MatrixSummary = {
    stalePeople: built.filter(r => r.hasStale).length,
    noneCells: built.reduce((n, r) => n + r.cells.filter(c => c.state === 'none' && !c.oldVersion).length, 0),
    oldDevices: devices.filter(d => !canReportSync(d)).length,
  }
  return { rows, summary }
}

/** まとめの 1 行: `⚠ 3 人 / 報告なし 12 マス / 版が古い端末 2 台` */
export function matrixSummaryText(s: MatrixSummary): string {
  return `⚠ ${s.stalePeople} 人 / 報告なし ${s.noneCells} マス / 版が古い端末 ${s.oldDevices} 台`
}
