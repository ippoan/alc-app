/**
 * デジタコの動態 (1 台 1 日分) を、この PC のブラウザ (IndexedDB) に置いて使い回す (Refs ippoan/alc-app#1214)。
 *
 * 動態は積み上げで、足されるのは 10 分ごとの新しい点と、「動態を取り直す」で後から入る過去の点だけ。だから手元に在る車は、
 * 前に読んだ後に**サーバーへ入った**行だけを、全車まとめて 1 回で読んで継ぎ足す (`listAddedVehicleLogs`。点の時刻でなく、入った時刻で選ぶ)。
 * どの PC で取り直した分も、次に開いたときに入る。手元に無い車の 1 日分も、同じ口で全車まとめて読む (初めから = 0 より後)。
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
/** 1 台ずつ読むとき (置かない古い日・まとめて読めないとき) に、同時に読む車の数 */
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
 * まとめて読めなければ (サーバーが古い・つながらない) 1 台ずつ読む。ブラウザに置けなくても続ける。
 * `force` なら手元の分を使わずに全部の車の 1 日分を読み、置き直す
 */
export async function loadVehicleDay(date: string, cds: readonly string[], onCached: (logs: Map<string, DtakoVehicleLog[]>) => void = () => {}, force = false): Promise<Map<string, DtakoVehicleLog[]>> {
  const keep = date >= oldestDay()
  const cached = force || !keep ? new Map<string, Entry>() : await readEntries(date, cds).catch(() => new Map<string, Entry>())
  if (cached.size) onCached(new Map([...cached].map(([cd, e]) => [cd, e.logs])))

  const next = new Map<string, Entry>()
  /** `group` の車の、`since` より後に入った行を継ぎ足す */
  const addTo = async (group: readonly string[], since: number) => {
    const added = group.length ? await listAddedVehicleLogs(date, since, group).catch(() => null) : null
    if (!added) return
    const rows = new Map<string, DtakoVehicleLog[]>(group.map(cd => [cd, []]))
    for (const r of added.rows) rows.get(String(r.VehicleCD))?.push(r)
    for (const [cd, mine] of rows) next.set(cd, { logs: merge(cached.get(cd)?.logs ?? [], mine), since: added.until ?? since })
  }
  if (keep) await Promise.all([addTo([...cached.keys()], Math.min(...[...cached.values()].map(e => e.since))), addTo(cds.filter(cd => !cached.has(cd)), 0)])
  if (next.size) await writeEntries(date, next).catch(() => {})

  const result = new Map([...next].map(([cd, e]) => [cd, e.logs]))
  await mapLimit(cds.filter(cd => !next.has(cd)), CONCURRENCY, async (cd) => {
    const logs = await listVehicleLogs(cd, date).catch(() => null)
    if (logs) result.set(cd, logs)
  })
  return result
}
