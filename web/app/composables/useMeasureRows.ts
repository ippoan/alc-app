/**
 * 検知器の測定の行 (`~/utils/measure-rows`) を読む (Refs ippoan/alc-app#1130)。`active` の間だけ働く。
 *
 * - 新しい検知器 (点呼の記録) と印・車両は `refresh` のたびに読む (呼ぶ側が 60 秒ごとに呼ぶ)
 * - 旧検知機は全部の PC に読ませる重い仕組みなので、出したとき (`active` が真になったとき) と `update` のときだけ
 * - 旧検知機を読めなくても、印の付いた測定はサーバーから分かるので行に出す (`legacyError`)
 * - 車両は始業の測定の後でデジタコが動き出してから入るので、その日が終わって記録がそろうまで引き直す
 */
import type { ApiEmployee, MeasurementMark, MeasurementVehicle, OfficeShortName, PhoneCallTenkoKind, TenkoSession } from '~/types'
import { getEmployees, listOfficeShortNames, listTenkoSessions, lookupMeasurementMarks, saveMeasurementMark } from '~/utils/api'
import { jstDateEndIso, jstTodayDate } from '~/utils/jst'
import { mergeLegacyAlcReplies, type LegacyAlcResult } from '~/utils/legacy-alc'
import { readLegacyAlc } from '~/utils/legacy-alc-read'
import { hasLegacyAlcDir } from '~/utils/legacy-alc-source'
import { buildMeasureRows, indexPeople, legacyMeasures, sessionMeasures, type MeasureRow } from '~/utils/measure-rows'

/** サーバーの 1 ページの上限 */
const PER_PAGE = 100
/** 一度に車両を引ける件数 */
const MAX_LOOKUP = 500
/** 読んである期間の終わりから、これだけさかのぼって読み直す (点呼を始めた後に測定が付くため) */
const RECENT_MS = 24 * 60 * 60_000
/** デジタコの記録は 10 分おきに届く。日が終わってこれだけたてば、その日の記録はそろっている */
const SETTLED_MS = 60 * 60_000

/** `range`: 出す期間 (ISO。`from` 以上・`to` 未満、8 日まで) */
export function useMeasureRows(active: Readonly<Ref<boolean>>, range: () => { from: string, to: string }) {
  const sessions = shallowRef<ReadonlyMap<string, TenkoSession>>(new Map())
  const legacy = shallowRef<LegacyAlcResult | null>(null)
  const employees = shallowRef<ApiEmployee[]>([])
  const offices = shallowRef<OfficeShortName[]>([])
  const marks = shallowRef<ReadonlyMap<string, MeasurementMark>>(new Map())
  /** 車両を聞いた測定 (分からなければ null) */
  const vehicles = shallowRef<ReadonlyMap<string, MeasurementVehicle | null>>(new Map())
  /** もう変わらない車両 */
  const settled = new Set<string>()
  const error = ref('')
  const legacyError = ref('')
  const legacyLoading = ref(false)

  const people = computed(() => indexPeople(employees.value, offices.value))
  const legacyRows = computed(() => legacyMeasures(legacy.value?.rows ?? [], people.value))
  const inRange = <T extends { started_at: string }>(list: readonly T[]) => {
    const [from, to] = [Date.parse(range().from), Date.parse(range().to)]
    return list.filter(r => Date.parse(r.started_at) >= from && Date.parse(r.started_at) < to)
  }
  const measures = computed(() => inRange([...sessionMeasures([...sessions.value.values()], people.value), ...legacyRows.value.measures]))
  /** 測定の行 (新しい順) */
  const rows = computed<MeasureRow[]>(() => active.value ? inRange(buildMeasureRows(measures.value, marks.value, vehicles.value, people.value)) : [])
  /** 旧検知機の記録が全部ではないか */
  const legacyPartial = computed(() => {
    const l = legacy.value
    return !!l && [l.unreadable, l.dropped, l.skipped.length, l.failures?.length, legacyRows.value.unreadable].some(Boolean)
  })

  // --- 社員・点呼の記録 ---

  /** 名前と営業所が付かないだけなので、読めなければ次に読み直す */
  async function loadPeople() {
    const [e, o] = await Promise.all([getEmployees('manager-device').catch(() => null), listOfficeShortNames().catch(() => null)])
    if (e) employees.value = e
    if (o) offices.value = o.offices
  }

  /** 読んである期間 (ミリ秒) */
  let loaded = { from: Infinity, to: -Infinity }
  let sessionSeq = 0
  async function loadSessions() {
    const mine = ++sessionSeq
    const { from, to } = range()
    const start = Date.parse(from)
    const end = Math.min(Date.parse(to), Date.now())
    const joined = start >= loaded.from && start <= loaded.to
    const date_from = new Date(joined ? Math.max(start, loaded.to - RECENT_MS) : start).toISOString()
    const got = new Map<string, TenkoSession>()
    for (let page = 1; ; page++) {
      const res = await listTenkoSessions({ date_from, date_to: to, page, per_page: PER_PAGE }, 'manager-device')
      if (mine !== sessionSeq) return
      for (const s of res.sessions) got.set(s.id, s)
      if (!res.sessions.length || page * PER_PAGE >= res.total) break
    }
    sessions.value = new Map([...sessions.value, ...got])
    loaded = joined ? { from: loaded.from, to: Math.max(loaded.to, end) } : { from: start, to: end }
  }

  // --- 印と車両 ---

  let markSeq = 0
  let latest: Promise<boolean>
  /** 印と車両を読む。読めたか。途中で新しく読み始めたら、そちらの結果を待つ */
  function loadMarks(): Promise<boolean> {
    return latest = (async () => {
      const mine = ++markSeq
      const { from, to } = range()
      const asked = Date.now()
      const wanted = measures.value.filter(m => !settled.has(m.id))
      const found = new Map(vehicles.value)
      try {
        let got: MeasurementMark[] = []
        for (let i = 0; i === 0 || i < wanted.length; i += MAX_LOOKUP) {
          const part = wanted.slice(i, i + MAX_LOOKUP)
          const res = await lookupMeasurementMarks({
            // 印は 1 回目だけで全部返る
            from, to: i ? from : to, rows: part.map(m => ({ employee_code: m.employee_code, measured_at: m.started_at })),
          })
          if (mine !== markSeq) return latest
          if (!i) got = res.marks
          part.forEach((m, n) => found.set(m.id, res.vehicles[n] ?? null))
        }
        for (const m of wanted) if (asked > Date.parse(jstDateEndIso(jstTodayDate(new Date(m.started_at)))) + SETTLED_MS) settled.add(m.id)
        marks.value = new Map(got.map(m => [`${m.source} ${m.ref}`, m]))
        vehicles.value = found
        return true
      }
      catch (e) {
        if (mine !== markSeq) return latest
        error.value = `検知器の測定の印を読めませんでした: ${(e as Error).message}`
        return false
      }
    })()
  }

  /** 点呼の記録・印・車両を読み直す。印を読めたか (印の付いた測定は、点呼の記録や旧検知機を読めなくても全部分かる) */
  async function refresh(): Promise<boolean> {
    if (!active.value) return true
    if (!employees.value.length) await loadPeople()
    let failed = ''
    try {
      await loadSessions()
    }
    catch (e) {
      failed = `検知器の測定を読めませんでした: ${(e as Error).message}`
    }
    const ok = await loadMarks()
    if (ok) error.value = failed
    return ok
  }

  /**
   * 印を付け替える (サーバーに残ったらすぐ行に出す)。`sheet_date`・`sheet_vehicle` を渡せば、点呼簿に載せる日付・手で選んだ車番も替える
   * (`""` で外す。渡さなければ今のまま)。`tenko_auto` は点呼簿の自動の印 (人が付けた印は、サーバーが変えない)。失敗したら投げる
   */
  async function saveKinds(row: MeasureRow, tenko_kinds: PhoneCallTenkoKind[], { sheet_date, sheet_vehicle, tenko_auto = false }: { sheet_date?: string, sheet_vehicle?: string, tenko_auto?: boolean } = {}) {
    const { source, ref: key, employee_code, employee_name, started_at: measured_at, position: vehicle } = row
    await saveMeasurementMark({ source, ref: key, employee_code, measured_at, tenko_kinds, sheet_date, ...(sheet_vehicle !== undefined && { sheet_vehicle }), ...(tenko_auto && { tenko_auto }) })
    // 保存の前に読み始めた応答には、この印が無い
    markSeq++
    const kept = (now: string | null | undefined, next: string | undefined) => next === undefined ? now ?? null : next || null
    marks.value = new Map([...marks.value, [row.id, { source, ref: key, employee_code, employee_name, measured_at, tenko_kinds, tenko_auto, sheet_date: kept(row.sheet_date, sheet_date), sheet_vehicle: kept(row.sheet_vehicle, sheet_vehicle), vehicle }]])
    void loadMarks()
  }

  // --- 旧検知機 ---

  const dirs = useLegacyAlcDirs()
  const present = useLegacyAlcPresence()
  const hasLegacy = computed(() => present.value || hasLegacyAlcDir(dirs.value))
  let legacySeq = 0
  async function loadLegacy() {
    const mine = ++legacySeq
    const isCancelled = () => mine !== legacySeq
    legacyLoading.value = true
    legacyError.value = ''
    try {
      await readLegacyAlc(dirs.value, isCancelled, (replies) => {
        const { result, errors } = mergeLegacyAlcReplies(replies)
        if (result) legacy.value = result
        legacyLoading.value = false
        legacyError.value = [...new Set(errors)].join('、')
        void loadMarks()
      })
    }
    catch (e) {
      if (!isCancelled()) legacyError.value = (e as Error).message
    }
    if (!isCancelled()) legacyLoading.value = false
  }

  watch(() => active.value && hasLegacy.value, (on) => {
    if (on) void loadLegacy()
    else legacySeq++
  }, { immediate: true })

  /** 社員と旧検知機も含めて、全部読み直す (旧検知機は待たない)。印を読めたか */
  async function update(): Promise<boolean> {
    if (hasLegacy.value) void loadLegacy()
    await loadPeople()
    return refresh()
  }

  onUnmounted(() => {
    legacySeq++
    sessionSeq++
  })

  return { rows, error, legacyError, legacyLoading, legacyPartial, refresh, update, loadPeople, saveKinds }
}
