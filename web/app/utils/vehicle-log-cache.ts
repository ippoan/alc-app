/**
 * デジタコの動態 (1 台 1 日分) を、この PC のブラウザ (IndexedDB) に置いて使い回す (Refs ippoan/alc-app#1214)。
 *
 * 動態は積み上げで、足されるのは 10 分ごとの新しい点と、「動態を取り直す」で後から入る過去の点だけ。だから手元に在る車は、
 * 前に読んだ後に**サーバーへ入った**行だけを、全車まとめて 1 回で読んで継ぎ足す (`listAddedVehicleLogs`。点の時刻でなく、入った時刻で選ぶ)。
 * どの PC で取り直した分も、次に開いたときに入る。手元に無い車だけ 1 日分を読む。
 *
 * 置くのは今日を入れて `KEEP_DAYS` 日分だけ。それより古い日は消し、読むときも毎回 1 日分を読む
 * (サーバーの表は 7 日より前の日をアーカイブへ移し、継ぎ足しでは読めなくなるため、これより長くしない)
 */
import type { DtakoVehicleLog } from '~/types'
import { listAddedVehicleLogs, listVehicleLogs } from '~/utils/api'
import { openIdb } from '~/utils/idb'
import { jstTodayDate, shiftJstDate } from '~/utils/jst'
import { mapLimit } from '~/utils/tenko-sheet'

const STORE = 'days'
/** 1 日分を同時に読む車の数 */
const CONCURRENCY = 4
const KEEP_DAYS = 7

interface Entry {
  logs: DtakoVehicleLog[]
  /** 次に「これより後に入った行」を聞く時刻 (サーバーが返した値) */
  since: number
}

async function withStore<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => T): Promise<T> {
  const db = await openIdb('dtako-vehicle-logs', 1, d => d.createObjectStore(STORE))
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode)
      const result = f(tx.objectStore(STORE))
      tx.oncomplete = () => resolve(result)
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error)
    })
  }
  finally {
    db.close()
  }
}
/** 置く一番古い日 */
const oldestDay = () => shiftJstDate(jstTodayDate(), 1 - KEEP_DAYS)
const keyOf = (date: string, cd: string) => `${date} ${cd}`

async function readEntries(date: string, cds: readonly string[]): Promise<Map<string, Entry>> {
  const requests = await withStore('readonly', s => cds.map(cd => [cd, s.get(keyOf(date, cd)) as IDBRequest<Entry | undefined>] as const))
  return new Map(requests.flatMap(([cd, r]) => r.result ? [[cd, r.result] as const] : []))
}
/** 置く (古い日の分は消す) */
const writeEntries = (date: string, entries: ReadonlyMap<string, Entry>) => withStore('readwrite', (s) => {
  s.delete(IDBKeyRange.upperBound(oldestDay()))
  for (const [cd, e] of entries) s.put(e, keyOf(date, cd))
})

/** 継ぎ足す。同じ時刻の点は 1 つ (サーバーは少し手前から返すので重なる) */
function merge(logs: readonly DtakoVehicleLog[], added: readonly DtakoVehicleLog[]): DtakoVehicleLog[] {
  const byTime = new Map([...logs, ...added].map(l => [l.DataDateTime, l]))
  return [...byTime.values()].sort((a, b) => Date.parse(a.DataDateTime) - Date.parse(b.DataDateTime))
}

/**
 * `date` の 1 日分の、車 (`cds`) ごとの動態。読めなかった車は入らない。手元に在る分は、サーバーに聞く前に `onCached` へ渡す。
 * 足された分を聞けなければ (サーバーが古い・つながらない) 手元の分は使わず、全部の車の 1 日分を読む。ブラウザに置けなくても続ける。
 * `force` なら手元の分を使わずに全部の車の 1 日分を読み、置き直す
 */
export async function loadVehicleDay(date: string, cds: readonly string[], onCached: (logs: Map<string, DtakoVehicleLog[]>) => void = () => {}, force = false): Promise<Map<string, DtakoVehicleLog[]>> {
  if (!cds.length) return new Map()
  const keep = date >= oldestDay()
  const cached = force || !keep ? new Map<string, Entry>() : await readEntries(date, cds).catch(() => new Map<string, Entry>())
  if (cached.size) onCached(new Map([...cached].map(([cd, e]) => [cd, e.logs])))

  const known = [...cached.keys()]
  const since = known.length ? Math.min(...[...cached.values()].map(e => e.since)) : undefined
  // 1 日分より先に聞く: 読んでいる間に入った行は、次の継ぎ足しで入る
  const added = keep ? await listAddedVehicleLogs(date, since, known).catch(() => null) : null
  const next = new Map<string, Entry>()
  if (added) {
    for (const [cd, e] of cached) {
      const mine = added.rows.filter(r => String(r.VehicleCD) === cd)
      next.set(cd, { logs: merge(e.logs, mine), since: added.until ?? e.since })
    }
  }
  const read = await mapLimit(cds.filter(cd => !next.has(cd)), CONCURRENCY, async cd => [cd, await listVehicleLogs(cd, date).catch(() => null)] as const)
  const result = new Map([...next].map(([cd, e]) => [cd, e.logs]))
  for (const [cd, logs] of read) {
    if (!logs) continue
    result.set(cd, logs)
    if (added) next.set(cd, { logs, since: added.until ?? 0 })
  }
  if (next.size) await writeEntries(date, next).catch(() => {})
  return result
}
