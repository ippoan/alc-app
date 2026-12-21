<script setup lang="ts">
/**
 * 運行管理者の勤務割の窓。点呼簿 (`TenkoSheetView`) の「勤務割」で開く (Refs ippoan/alc-app#1196)。
 *
 * - 点呼の営業所ごとに、シフトのグループ (例: 平日 = A〜D、土日 = E・F) とシフト (名前・始まり・終わり・並び順。
 *   終わり <= 始まりなら翌日まで) を登録し、日 × シフトに運行管理者を 1 人ずつ入れる。全部の PC で共通 (サーバーに置く)
 * - 勤務割は 2 段で入れる。「グループ」で日 (複数) にグループを割り当て (日のグループはサーバーに覚える。無い日はグループ未定)、
 *   そのあと「人から」(人とシフトを選んで入る日を押す) か「日から」(日を選んでシフトごとに人を選ぶ) で人を入れる
 * - 日のグループを替えると前のグループのシフトの勤務割は消える (消える件数を確かめてから)。グループなしのシフトは未定の日だけ
 * - 月のカレンダー (月曜始まり。前月・次月で過去も見られる) は月の分を 1 回で読む。日の枠にはグループの札と、
 *   その日のグループの全シフトの人 (居なければ「—」) を出す
 * - 「人から」はほかのグループの日・未定の日は押せない。入っている日を押すと外し、別の人が入っている日は「前 → 後」と出す
 * - 「日から」の「前の日を写す」は、選んだ日を早い順に、前の日のグループと勤務割で上書きする (続けて選んだ日は、写した後の前の日を写す)。前の日が未定の日は飛ばす
 * - 削除したシフト・グループは、勤務割が残っている日だけ「(削除済み)」を付けて出す
 */
import type { ManagerRoster, ManagerRosterEntry, ManagerRosterOffice, ManagerShift, ManagerShiftGroup, ManagerShortName } from '~/types'
import { apiErrorCode, deleteManagerShift, deleteManagerShiftGroup, getManagerRoster, listManagerShifts, listManagerShortNames, saveManagerRoster, saveManagerShift, saveManagerShiftGroup } from '~/utils/api'
import { jstTodayDate, shiftJstDate } from '~/utils/jst'
import { dayGroupId, isOvernight, monthDatesOn, monthRange, monthWeeks, personDayBlock, personPlan, rosterLoss, shiftMonth } from '~/utils/manager-roster'
import { surname } from '~/utils/tenko-sheet'

const props = defineProps<{ officeId: string }>()
const emit = defineEmits<{ close: [] }>()

const WEEKDAYS = ['月', '火', '水', '木', '金', '土', '日']

const offices = ref<ManagerRosterOffice[]>([])
const allGroups = ref<ManagerShiftGroup[]>([])
const allShifts = ref<ManagerShift[]>([])
const managers = ref<ManagerShortName[]>([])
const office = ref(props.officeId)
const loaded = ref(false)
const busy = ref(false)
const error = ref('')

const officeLabel = (o: ManagerRosterOffice) => o.company_name ? `${o.name} (${o.company_name})` : o.name
const managerLabel = (m: ManagerShortName) => `${m.short_name || surname(m.name)} (${m.name})`
const shortOf = (e: Pick<ManagerRosterEntry, 'name' | 'short_name'>) => e.short_name || surname(e.name)

/** 失敗の文言。時刻・名前・グループ・日のグループの間違いだけ分ける */
const FAILED: Record<string, string> = {
  invalid_time: '始まり・終わりの時刻を確かめてください',
  invalid_text: '名前を確かめてください (空にはできません)',
  invalid_group: 'グループが見つかりません。画面を閉じて開き直してください',
  invalid_day_group: 'その日のグループに無いシフトです。グループを確かめてください',
}
function failed(e: unknown) {
  error.value = FAILED[apiErrorCode(e) ?? ''] ?? '保存できませんでした'
}

async function act(f: () => Promise<void>) {
  busy.value = true
  error.value = ''
  try {
    await f()
  }
  catch (e) {
    failed(e)
  }
  busy.value = false
}

async function loadShifts() {
  const res = await listManagerShifts()
  offices.value = res.offices
  allGroups.value = res.groups
  allShifts.value = res.shifts
}

const nextOrder = (xs: readonly { sort_order: number }[]) => xs.reduce((n, x) => Math.max(n, x.sort_order), 0) + 1

// --- グループ ---

/** 選んだ営業所のグループ (並び順) */
const groups = computed(() => allGroups.value.filter(g => g.office_id === office.value).sort((a, b) => a.sort_order - b.sort_order))
/** 編集中のグループ (`id` が無ければ追加) */
const groupDraft = ref<{ id?: string, name: string, sort_order: number } | null>(null)
const startAddGroup = () => {
  groupDraft.value = { name: '', sort_order: nextOrder(groups.value) }
}
const startEditGroup = (g: ManagerShiftGroup) => {
  groupDraft.value = { id: g.id, name: g.name, sort_order: g.sort_order }
}
const saveGroupDraft = () => act(async () => {
  const { id, name, sort_order } = groupDraft.value!
  await saveManagerShiftGroup({ office_id: office.value, name: name.trim(), sort_order }, id)
  groupDraft.value = null
  await loadShifts()
  await loadMonth()
})
const removeGroup = (g: ManagerShiftGroup) => {
  if (!confirm(`グループ「${g.name}」を消しますか (グループのシフトも消えます。入れてある日の勤務割は残ります)`)) return
  void act(async () => {
    await deleteManagerShiftGroup(g.id)
    await loadShifts()
    await loadMonth()
  })
}

// --- シフト ---

/** 選んだ営業所のシフト (並び順) */
const shifts = computed(() => allShifts.value.filter(s => s.office_id === office.value).sort((a, b) => a.sort_order - b.sort_order))
/** シフトの欄の見出しごとの並び。グループなしのシフトがあれば最後に「グループなし」 */
const sections = computed(() => {
  const of = (id: string | null) => shifts.value.filter(s => s.group_id === id)
  const out = groups.value.map(g => ({ key: g.id, group: g as ManagerShiftGroup | null, shifts: of(g.id) }))
  const none = of(null)
  return none.length ? [...out, { key: '', group: null, shifts: none }] : out
})
/** 編集中のシフト (`id` が無ければ追加) */
const draft = ref<{ id?: string, group_id: string, name: string, start: string, end: string, sort_order: number } | null>(null)
/** シフトかグループを編集中 */
const editing = computed(() => !!draft.value || !!groupDraft.value)
/** グループ (`''` = グループなし) にシフトを足す */
const startAdd = (groupId: string) => {
  draft.value = { group_id: groupId, name: '', start: '', end: '', sort_order: nextOrder(shifts.value) }
}
const startEdit = (s: ManagerShift) => {
  draft.value = { id: s.id, group_id: s.group_id ?? '', name: s.name, start: s.start, end: s.end, sort_order: s.sort_order }
}
const saveDraft = () => act(async () => {
  const { id, group_id, name, start, end, sort_order } = draft.value!
  await saveManagerShift({ office_id: office.value, group_id: group_id || null, name: name.trim(), start, end, sort_order }, id)
  draft.value = null
  await loadShifts()
  await loadMonth()
})
const removeShift = (s: ManagerShift) => {
  if (!confirm(`シフト「${s.name}」を消しますか (入れてある日の勤務割は残ります)`)) return
  void act(async () => {
    await deleteManagerShift(s.id)
    await loadShifts()
    await loadMonth()
  })
}

// --- カレンダー ---

const month = ref(jstTodayDate().slice(0, 7))
const weeks = computed(() => monthWeeks(month.value))
const monthLabel = computed(() => `${month.value.slice(0, 4)}年${Number(month.value.slice(5))}月`)
const EMPTY: ManagerRoster = { groups: [], shifts: [], days: [], entries: [] }
const roster = ref<ManagerRoster>(EMPTY)
let seq = 0
async function loadMonth() {
  const mine = ++seq
  const { from, to } = monthRange(month.value)
  try {
    const res = await getManagerRoster(office.value, from, to)
    if (mine === seq) roster.value = res
  }
  catch {
    if (mine !== seq) return
    roster.value = EMPTY
    error.value = '勤務割を読めませんでした'
  }
}

/** 編集の段: グループ = 日にグループを割り当てる / 人から = 人の入る日を押す / 日から = 日ごとにシフトの人を選ぶ */
type Mode = 'group' | 'person' | 'day'
const MODES: { value: Mode, label: string }[] = [{ value: 'group', label: 'グループ' }, { value: 'person', label: '人から' }, { value: 'day', label: '日から' }]
const mode = ref<Mode>('group')
/** 選んだ日 (人からでは押した日) */
const selected = ref<string[]>([])
const selectedLabel = computed(() => `${selected.value.map(d => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}`).join('・')} (${selected.value.length} 日)`)
const toggle = (date: string) => {
  selected.value = selected.value.includes(date) ? selected.value.filter(d => d !== date) : [...selected.value, date].sort()
}

/** グループの札の色 (営業所のグループの並びごと。削除済みは灰色) */
const GROUP_COLORS = ['bg-blue-100 text-blue-800', 'bg-amber-100 text-amber-800', 'bg-green-100 text-green-800', 'bg-purple-100 text-purple-800', 'bg-pink-100 text-pink-800', 'bg-teal-100 text-teal-800']
const groupName = (g: ManagerShiftGroup) => `${g.name}${g.deleted ? ' (削除済み)' : ''}`

// --- グループ ---

/** 選んだ日に割り当てるグループ (null = 未定に戻す、undefined = まだ選んでいない) */
const targetGroup = ref<string | null | undefined>(undefined)
/** 日をまとめて選ぶ (全部選んであれば外す) */
const toggleDates = (dates: readonly string[]) => {
  selected.value = dates.every(d => selected.value.includes(d))
    ? selected.value.filter(d => !dates.includes(d))
    : [...new Set([...selected.value, ...dates])].sort()
}
const targetLabel = computed(() => {
  const g = groups.value.find(x => x.id === targetGroup.value)
  return g ? `「${g.name}」にします` : targetGroup.value === null ? 'グループ未定に戻します' : 'グループを選んでください'
})
const saveGroupDays = () => {
  const loss = rosterLoss(roster.value, selected.value, targetGroup.value!)
  if (loss.entries && !confirm(`${loss.days} 日ぶん ${loss.entries} 件の勤務割が消えます。よろしいですか`)) return
  void act(async () => {
    await saveManagerRoster({ office_id: office.value, group_id: targetGroup.value!, dates: [...selected.value], entries: [] })
    selected.value = []
    await loadMonth()
  })
}

// --- 人から ---

const personId = ref('')
const personShiftId = ref('')
/** 選べるシフト (グループの並び・シフトの並び。グループなしのシフトは出さない) */
const personShifts = computed(() => groups.value.flatMap(g =>
  shifts.value.filter(s => s.group_id === g.id).map(s => ({ shift: s, label: `${g.name}: ${s.name}` }))))
const personShift = computed(() => personShifts.value.find(x => x.shift.id === personShiftId.value)?.shift)
const person = computed(() => managers.value.find(m => m.employee_id === personId.value))
const personShort = (m: ManagerShortName) => m.short_name || surname(m.name)
const personReady = computed(() => !!person.value && !!personShift.value)
const plan = computed(() => personPlan(roster.value, personId.value, personShiftId.value, selected.value))
const planLabel = computed(() => {
  const { remove, overwrite } = plan.value
  const parts = [overwrite ? `上書き ${overwrite} 日` : '', remove.length ? `外す ${remove.length} 日` : ''].filter(Boolean)
  return `${selected.value.length} 日${parts.length ? ` (うち${parts.join('・')})` : ''}`
})
watch([personId, personShiftId], () => {
  selected.value = []
})
const savePerson = () => act(async () => {
  const { add, remove } = plan.value
  const shift_id = personShiftId.value
  if (add.length) await saveManagerRoster({ office_id: office.value, dates: add, entries: [{ shift_id, employee_id: personId.value }] })
  if (remove.length) await saveManagerRoster({ office_id: office.value, dates: remove, entries: [{ shift_id, employee_id: null }] })
  selected.value = []
  await loadMonth()
})

// --- 日の枠 ---

/** 日の枠の中身: グループの札・人からで押せない理由・その人が入っているか・シフトごとの行 */
function cellOf(date: string) {
  const r = roster.value
  const g = r.groups.find(x => x.id === dayGroupId(r, date))
  const i = groups.value.findIndex(x => x.id === g?.id)
  const badge = g ? { name: groupName(g), cls: i < 0 ? 'bg-gray-100 text-gray-500' : GROUP_COLORS[i % GROUP_COLORS.length]! } : null
  const focus = mode.value === 'person' ? personShift.value : undefined
  const block = focus ? personDayBlock(r, date, focus) : ''
  const here = r.entries.filter(e => e.date === date)
  const byShift = new Map(here.map(e => [e.shift_id, e]))
  const shiftById = new Map(r.shifts.map(s => [s.id, s]))
  // その日のグループのシフトは全部 (人が居なければ「—」)、ほかは入っている行だけ (未定の日のグループなしのシフトなど)
  const shown = g ? r.shifts.filter(s => s.group_id === g.id && (!s.deleted || byShift.has(s.id))) : []
  const rows = [
    ...shown.map(s => ({ s: s as ManagerShift | undefined, e: byShift.get(s.id) })),
    ...here.filter(e => !shown.some(s => s.id === e.shift_id)).map(e => ({ s: shiftById.get(e.shift_id), e: e as ManagerRosterEntry | undefined })),
  ]
  const pressed = selected.value.includes(date)
  const lines = rows.map(({ s, e }) => {
    const key = s?.id ?? e!.shift_id
    const focused = !!focus && key === focus.id
    const who = e ? shortOf(e) : '—'
    const text = !focused || !pressed ? who : e?.employee_id === personId.value ? `${who} (外す)` : `${who} → ${personShort(person.value!)}`
    return { key, order: s?.sort_order ?? 0, text: `${s?.name ?? ''}${s?.deleted ? ' (削除済み)' : ''}: ${text}`, deleted: !!s?.deleted, focused }
  }).sort((a, b) => a.order - b.order)
  const on = !!focus && here.some(e => e.shift_id === focus.id && e.employee_id === personId.value)
  return { badge, block, on, lines }
}
const cells = computed(() => new Map(weeks.value.flat().filter((d): d is string => !!d).map(d => [d, cellOf(d)])))
/** 日を押せるか (人からは人とシフトを選んだ後の、そのシフトのグループの日だけ) */
const canPress = (date: string) => mode.value !== 'person' || (personReady.value && !cells.value.get(date)!.block)
function cellClass(date: string) {
  const c = cells.value.get(date)!
  if (selected.value.includes(date)) return 'bg-blue-100 ring-2 ring-blue-500 ring-inset'
  if (c.block) return 'opacity-40 bg-gray-50'
  return c.on ? 'bg-green-50' : 'hover:bg-gray-50'
}
const HINTS: Record<Mode, string> = {
  group: '日を押して選び (曜日の見出しでその列)、グループを選んで保存します。',
  person: '人とシフトを選んでから、入る日を押します (入っている日を押すと外します)。',
  day: '日を押すと選びます (もう一度押すと外れます)。',
}

// --- 日から ---

/** 選んだ日のグループ (`''` = グループ未定) */
const selGroups = computed(() => [...new Set(selected.value.map(d => dayGroupId(roster.value, d) ?? ''))])
const mixed = computed(() => selGroups.value.length > 1)
const editGroup = computed(() => selGroups.value[0])
const editGroupLabel = computed(() => {
  const g = roster.value.groups.find(x => x.id === editGroup.value)
  return g ? groupName(g) : 'グループ未定'
})
/** 選んだ日のグループのシフト (未定の日はグループなしのシフト) */
const editShifts = computed(() => mixed.value ? [] : shifts.value.filter(s => (s.group_id ?? '') === editGroup.value))
/** 選んだ日に入れる、シフトごとの運行管理者 (空 = 空ける) */
const picks = ref<Record<string, string>>({})
watch([selected, roster, shifts], () => {
  const one = selected.value.length === 1 ? selected.value[0]! : null
  picks.value = Object.fromEntries(shifts.value.map(s =>
    [s.id, (one && roster.value.entries.find(e => e.date === one && e.shift_id === s.id)?.employee_id) || '']))
})
const isListed = (id: string) => managers.value.some(m => m.employee_id === id)
/** 一覧に居ない人 (退職など) の名前 */
const unlistedName = (shiftId: string) => {
  // 一覧にいない人は、1 日だけ選んだその日の勤務割から入る
  return shortOf(roster.value.entries.find(e => e.date === selected.value[0] && e.shift_id === shiftId)!)
}

const saveDays = () => act(async () => {
  await saveManagerRoster({
    office_id: office.value,
    dates: [...selected.value],
    entries: editShifts.value.map(s => ({ shift_id: s.id, employee_id: picks.value[s.id] || null })),
  })
  selected.value = []
  await loadMonth()
})

const copyPrev = () => act(async () => {
  const dates = [...selected.value]
  const got = await getManagerRoster(office.value, shiftJstDate(dates[0]!, -1), shiftJstDate(dates.at(-1)!, -1))
  // 日ごとの、シフトの運行管理者 (写した日は写した後の物)
  const days = new Map<string, Map<string, string>>()
  for (const e of got.entries) days.set(e.date, (days.get(e.date) ?? new Map()).set(e.shift_id, e.employee_id))
  // 写した日のグループ (写していない日は読んだ勤務割から)
  const copied = new Map<string, string>()
  for (const date of dates) {
    const prevDate = shiftJstDate(date, -1)
    const group = copied.get(prevDate) ?? dayGroupId(got, prevDate)
    // 前の日が未定 (か削除済みのグループ) なら飛ばす
    if (!groups.value.some(g => g.id === group)) continue
    const prev = days.get(prevDate)
    const entries = shifts.value.filter(s => s.group_id === group).map(s => ({ shift_id: s.id, employee_id: prev?.get(s.id) ?? null }))
    await saveManagerRoster({ office_id: office.value, group_id: group!, dates: [date], entries })
    days.set(date, new Map(entries.filter(e => e.employee_id).map(e => [e.shift_id, e.employee_id!])))
    copied.set(date, group!)
  }
  selected.value = []
  await loadMonth()
})

watch(mode, () => {
  selected.value = []
})
watch(office, () => {
  selected.value = []
  targetGroup.value = undefined
  personShiftId.value = ''
  draft.value = null
  groupDraft.value = null
  void loadMonth()
})
watch(month, () => {
  selected.value = []
  void loadMonth()
})

function onKeydown(e: KeyboardEvent) {
  // 日本語の変換を取り消す Esc では閉じない
  if (e.key === 'Escape' && !e.isComposing) emit('close')
}
onMounted(async () => {
  document.addEventListener('keydown', onKeydown)
  try {
    await Promise.all([loadShifts(), listManagerShortNames().then((r) => { managers.value = r.managers })])
    if (!office.value || !offices.value.some(o => o.id === office.value)) office.value = offices.value[0]?.id ?? ''
    loaded.value = true
    if (office.value) await loadMonth()
  }
  catch {
    error.value = '勤務割を読めませんでした'
  }
})
onUnmounted(() => {
  document.removeEventListener('keydown', onKeydown)
})

// 入力の途中で新しい版への読み込み直しをさせない
useKioskScreen().declareReloadBlocked(() => busy.value || editing.value || selected.value.length > 0)
</script>

<template>
  <Teleport to="body">
    <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/50" data-testid="roster-modal" @click.self="emit('close')">
      <div class="bg-white rounded-xl shadow-xl w-full max-w-4xl max-h-[90vh] overflow-y-auto p-5 space-y-4 text-sm">
        <div class="flex items-center justify-between gap-2">
          <h2 class="text-base font-bold">勤務割</h2>
          <button type="button" class="px-3 py-1 rounded border" data-testid="roster-close" @click="emit('close')">閉じる</button>
        </div>
        <p v-if="error" class="px-3 py-2 rounded text-red-700 bg-red-50" data-testid="roster-error">{{ error }}</p>
        <p v-if="!loaded" class="py-4 text-center text-gray-400" data-testid="roster-loading">{{ error ? '' : '読み込み中…' }}</p>
        <p v-else-if="!offices.length" class="py-4 text-center text-gray-400" data-testid="roster-no-office">点呼の営業所がありません</p>
        <template v-else>
          <label class="flex items-center gap-2">営業所
            <select v-model="office" class="rounded border px-2 py-1" :disabled="busy" data-testid="roster-office">
              <option v-for="o in offices" :key="o.id" :value="o.id">{{ officeLabel(o) }}</option>
            </select>
          </label>

          <section class="space-y-2 border-t pt-3" data-testid="roster-shifts">
            <div class="flex items-center justify-between gap-2">
              <h3 class="font-medium text-gray-600">シフト</h3>
              <button type="button" class="px-2 py-0.5 rounded border text-xs hover:bg-gray-50 disabled:opacity-50" :disabled="busy || editing" data-testid="roster-group-add" @click="startAddGroup">グループを足す</button>
            </div>
            <p v-if="!sections.length && !editing" class="text-xs text-gray-500" data-testid="roster-shift-empty">グループがありません。「グループを足す」で名前 (例: 平日・土日) を入れ、その下にシフトを足してください。</p>
            <div v-for="x in sections" :key="x.key" class="rounded border" data-testid="roster-group">
              <div class="px-3 py-1.5 flex items-center gap-2 bg-gray-50 border-b">
                <span class="w-20 shrink-0 truncate font-medium" :title="x.group?.name ?? 'グループなし'" data-testid="roster-group-name">{{ x.group?.name ?? 'グループなし' }}</span>
                <span v-if="x.group" class="w-14 shrink-0 text-xs text-gray-500" data-testid="roster-group-order">表示順 {{ x.group.sort_order }}</span>
                <span class="flex-1" />
                <template v-if="x.group">
                  <button type="button" class="px-2 py-0.5 rounded border bg-white text-xs hover:bg-gray-50 disabled:opacity-50" :disabled="busy || editing" data-testid="roster-group-edit" @click="startEditGroup(x.group)">直す</button>
                  <button type="button" class="px-2 py-0.5 rounded border bg-white text-xs hover:bg-red-50 disabled:opacity-50" :disabled="busy || editing" data-testid="roster-group-delete" @click="removeGroup(x.group)">消す</button>
                </template>
                <button type="button" class="px-2 py-0.5 rounded border bg-white text-xs hover:bg-gray-50 disabled:opacity-50" :disabled="busy || editing" data-testid="roster-shift-add" @click="startAdd(x.key)">シフトを足す</button>
              </div>
              <p v-if="!x.shifts.length" class="px-3 py-1.5 text-xs text-gray-500" data-testid="roster-group-empty">シフトがありません。「シフトを足す」で名前と時刻を入れてください。</p>
              <ul class="divide-y">
                <li v-for="s in x.shifts" :key="s.id" class="px-3 py-1.5 flex items-center gap-2" data-testid="roster-shift">
                  <span class="w-20 shrink-0 truncate font-medium" :title="s.name">{{ s.name }}</span>
                  <span class="w-14 shrink-0 text-xs text-gray-500" data-testid="roster-shift-order-label">表示順 {{ s.sort_order }}</span>
                  <span class="shrink-0 tabular-nums text-gray-600">{{ s.start }}〜{{ s.end }}</span>
                  <span v-if="isOvernight(s)" class="text-xs text-amber-700" data-testid="roster-shift-overnight">翌日まで</span>
                  <span class="flex-1" />
                  <button type="button" class="px-2 py-0.5 rounded border text-xs hover:bg-gray-50 disabled:opacity-50" :disabled="busy || editing" data-testid="roster-shift-edit" @click="startEdit(s)">直す</button>
                  <button type="button" class="px-2 py-0.5 rounded border text-xs hover:bg-red-50 disabled:opacity-50" :disabled="busy || editing" data-testid="roster-shift-delete" @click="removeShift(s)">消す</button>
                </li>
              </ul>
            </div>
            <form v-if="groupDraft" class="flex flex-wrap items-center gap-2 rounded border bg-gray-50 p-2" data-testid="roster-group-form" @submit.prevent="saveGroupDraft">
              <label class="flex items-center gap-1">グループの名前 <input v-model="groupDraft.name" maxlength="20" placeholder="例: 平日" class="w-28 rounded border px-2 py-0.5" data-testid="roster-group-form-name"></label>
              <label class="flex items-center gap-1">表示順 <input v-model.number="groupDraft.sort_order" type="number" min="0" class="w-16 rounded border px-2 py-0.5" data-testid="roster-group-form-order"></label>
              <button type="submit" class="px-3 py-0.5 rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50" :disabled="busy || !groupDraft.name.trim()" data-testid="roster-group-form-save">保存</button>
              <button type="button" class="px-3 py-0.5 rounded border" data-testid="roster-group-form-cancel" @click="groupDraft = null">やめる</button>
            </form>
            <form v-if="draft" class="flex flex-wrap items-center gap-2 rounded border bg-gray-50 p-2" data-testid="roster-shift-form" @submit.prevent="saveDraft">
              <label class="flex items-center gap-1">グループ
                <select v-model="draft.group_id" class="rounded border px-2 py-0.5" data-testid="roster-shift-group">
                  <option v-for="g in groups" :key="g.id" :value="g.id">{{ g.name }}</option>
                  <option value="">グループなし</option>
                </select>
              </label>
              <label class="flex items-center gap-1">名前 <input v-model="draft.name" maxlength="20" placeholder="例: A" class="w-24 rounded border px-2 py-0.5" data-testid="roster-shift-name"></label>
              <label class="flex items-center gap-1">始まり <input v-model="draft.start" type="time" class="rounded border px-2 py-0.5" data-testid="roster-shift-start"></label>
              <label class="flex items-center gap-1">終わり <input v-model="draft.end" type="time" class="rounded border px-2 py-0.5" data-testid="roster-shift-end"></label>
              <span v-if="draft.start && draft.end && isOvernight(draft)" class="text-xs text-amber-700" data-testid="roster-shift-form-overnight">翌日まで</span>
              <label class="flex items-center gap-1">表示順 <input v-model.number="draft.sort_order" type="number" min="0" class="w-16 rounded border px-2 py-0.5" data-testid="roster-shift-order"></label>
              <button type="submit" class="px-3 py-0.5 rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50" :disabled="busy || !draft.name.trim() || !draft.start || !draft.end" data-testid="roster-shift-save">保存</button>
              <button type="button" class="px-3 py-0.5 rounded border" data-testid="roster-shift-cancel" @click="draft = null">やめる</button>
            </form>
          </section>

          <section class="space-y-2 border-t pt-3" data-testid="roster-calendar">
            <div class="flex gap-1" role="tablist">
              <button
                v-for="m in MODES" :key="m.value" type="button" role="tab" class="px-4 py-1 rounded-t border-b-2"
                :class="mode === m.value ? 'border-blue-600 font-bold text-blue-700' : 'border-transparent text-gray-500 hover:bg-gray-50'"
                :aria-selected="mode === m.value" :disabled="busy" :data-mode="m.value" data-testid="roster-mode" @click="mode = m.value"
              >{{ m.label }}</button>
            </div>
            <div class="flex items-center gap-2">
              <button type="button" class="px-2 py-0.5 rounded border hover:bg-gray-50 disabled:opacity-50" :disabled="busy" data-testid="roster-prev-month" @click="month = shiftMonth(month, -1)">前の月</button>
              <span class="font-medium" data-testid="roster-month">{{ monthLabel }}</span>
              <button type="button" class="px-2 py-0.5 rounded border hover:bg-gray-50 disabled:opacity-50" :disabled="busy" data-testid="roster-next-month" @click="month = shiftMonth(month, 1)">次の月</button>
              <span class="text-xs text-gray-500" data-testid="roster-hint">{{ HINTS[mode] }}</span>
            </div>

            <div v-if="mode === 'group'" class="flex flex-wrap items-center gap-2" data-testid="roster-group-mode">
              <button type="button" class="px-2 py-0.5 rounded border text-xs hover:bg-gray-50 disabled:opacity-50" :disabled="busy" data-testid="roster-pick-weekdays" @click="toggleDates(monthDatesOn(month, [0, 1, 2, 3, 4]))">月〜金</button>
              <button type="button" class="px-2 py-0.5 rounded border text-xs hover:bg-gray-50 disabled:opacity-50" :disabled="busy" data-testid="roster-pick-weekend" @click="toggleDates(monthDatesOn(month, [5, 6]))">土日</button>
              <span class="text-gray-300">|</span>
              <button
                v-for="g in groups" :key="g.id" type="button" class="px-3 py-0.5 rounded border"
                :class="targetGroup === g.id ? 'bg-blue-600 text-white border-blue-600' : 'hover:bg-gray-50'"
                :disabled="busy" data-testid="roster-target-group" @click="targetGroup = g.id"
              >{{ g.name }}</button>
              <button
                type="button" class="px-3 py-0.5 rounded border"
                :class="targetGroup === null ? 'bg-gray-600 text-white border-gray-600' : 'hover:bg-gray-50'"
                :disabled="busy" data-testid="roster-target-none" @click="targetGroup = null"
              >未定に戻す</button>
              <span v-if="!groups.length" class="text-xs text-gray-500" data-testid="roster-group-mode-empty">先にグループを足してください。</span>
            </div>
            <div v-else-if="mode === 'person'" class="space-y-1" data-testid="roster-person-mode">
              <div class="flex flex-wrap items-center gap-1">
                <span class="w-14 text-gray-600">人</span>
                <button
                  v-for="m in managers" :key="m.employee_id" type="button" class="px-3 py-0.5 rounded border"
                  :class="personId === m.employee_id ? 'bg-blue-600 text-white border-blue-600' : 'hover:bg-gray-50'"
                  :disabled="busy" data-testid="roster-person" @click="personId = m.employee_id"
                >{{ personShort(m) }}</button>
              </div>
              <div class="flex flex-wrap items-center gap-1">
                <span class="w-14 text-gray-600">シフト</span>
                <button
                  v-for="x in personShifts" :key="x.shift.id" type="button" class="px-3 py-0.5 rounded border"
                  :class="personShiftId === x.shift.id ? 'bg-blue-600 text-white border-blue-600' : 'hover:bg-gray-50'"
                  :disabled="busy" data-testid="roster-person-shift" @click="personShiftId = x.shift.id"
                >{{ x.label }}</button>
                <span v-if="!personShifts.length" class="text-xs text-gray-500" data-testid="roster-person-no-shift">先にグループとシフトを足してください。</span>
              </div>
            </div>

            <table class="w-full table-fixed border-collapse">
              <thead>
                <tr>
                  <th v-for="(w, i) in WEEKDAYS" :key="w" class="py-1 text-xs font-medium text-gray-500">
                    <button v-if="mode === 'group'" type="button" class="w-full rounded hover:bg-gray-100 disabled:opacity-50" :disabled="busy" data-testid="roster-weekday" @click="toggleDates(monthDatesOn(month, [i]))">{{ w }}</button>
                    <template v-else>{{ w }}</template>
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(week, i) in weeks" :key="i">
                  <td v-for="(d, j) in week" :key="j" class="border align-top h-20 p-0">
                    <button
                      v-if="d" type="button" class="w-full h-full min-h-20 p-1 text-left align-top disabled:cursor-not-allowed"
                      :class="cellClass(d)" :disabled="busy || !canPress(d)" :data-date="d" data-testid="roster-day" @click="toggle(d)"
                    >
                      <span class="text-xs text-gray-500">{{ Number(d.slice(8)) }}</span>
                      <span v-if="cells.get(d)!.badge" class="ml-1 px-1 rounded text-xs" :class="cells.get(d)!.badge!.cls" data-testid="roster-day-group">{{ cells.get(d)!.badge!.name }}</span>
                      <span v-if="cells.get(d)!.on && !selected.includes(d)" class="ml-1 text-xs text-green-700" data-testid="roster-day-on">入っている</span>
                      <span v-if="cells.get(d)!.block" class="block text-xs text-gray-500" data-testid="roster-day-block">{{ cells.get(d)!.block }}</span>
                      <span
                        v-for="l in cells.get(d)!.lines" :key="l.key" class="block truncate text-xs"
                        :class="[l.deleted ? 'text-gray-400' : '', l.focused ? 'font-bold bg-yellow-100' : '']" data-testid="roster-day-line"
                      >{{ l.text }}</span>
                    </button>
                  </td>
                </tr>
              </tbody>
            </table>
          </section>

          <section v-if="mode === 'group' && selected.length" class="space-y-2 border-t pt-3" data-testid="roster-assign">
            <p class="font-medium text-gray-600" data-testid="roster-selected">{{ selectedLabel }} を{{ targetLabel }}</p>
            <div class="flex flex-wrap gap-2">
              <button type="button" class="px-4 py-1 rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50" :disabled="busy || targetGroup === undefined" data-testid="roster-group-save" @click="saveGroupDays">保存</button>
              <button type="button" class="px-3 py-1 rounded border hover:bg-gray-50" data-testid="roster-unselect" @click="selected = []">選ぶのをやめる</button>
            </div>
          </section>

          <section v-if="mode === 'person' && selected.length" class="space-y-2 border-t pt-3" data-testid="roster-person-edit">
            <div class="flex flex-wrap gap-2">
              <button type="button" class="px-4 py-1 rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50" :disabled="busy" data-testid="roster-person-save" @click="savePerson">保存 ({{ planLabel }})</button>
              <button type="button" class="px-3 py-1 rounded border hover:bg-gray-50" data-testid="roster-unselect" @click="selected = []">選ぶのをやめる</button>
            </div>
          </section>

          <section v-if="mode === 'day' && selected.length" class="space-y-2 border-t pt-3" data-testid="roster-edit">
            <p class="font-medium text-gray-600" data-testid="roster-selected">{{ selectedLabel }}<span v-if="!mixed" class="ml-2" data-testid="roster-edit-group">{{ editGroupLabel }}</span></p>
            <p v-if="mixed" class="text-xs text-red-700" data-testid="roster-edit-mixed">グループが同じ日だけ選んでください</p>
            <p v-else-if="!editShifts.length" class="text-xs text-gray-500" data-testid="roster-edit-no-shift">{{ editGroup ? '先にシフトを足してください。' : 'グループ未定の日です。「グループ」で日にグループを割り当ててください。' }}</p>
            <div v-for="s in editShifts" :key="s.id" class="flex items-center gap-2" data-testid="roster-pick-row">
              <span class="w-24 truncate">{{ s.name }}</span>
              <select v-model="picks[s.id]" class="rounded border px-2 py-0.5" :disabled="busy" data-testid="roster-pick">
                <option value="">(空ける)</option>
                <option v-if="picks[s.id] && !isListed(picks[s.id]!)" :value="picks[s.id]">{{ unlistedName(s.id) }} (一覧にいない人)</option>
                <option v-for="m in managers" :key="m.employee_id" :value="m.employee_id">{{ managerLabel(m) }}</option>
              </select>
            </div>
            <div class="flex flex-wrap gap-2">
              <button type="button" class="px-4 py-1 rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50" :disabled="busy || !editShifts.length" data-testid="roster-save" @click="saveDays">保存</button>
              <button type="button" class="px-3 py-1 rounded border hover:bg-gray-50 disabled:opacity-50" :disabled="busy || !groups.length" data-testid="roster-copy-prev" @click="copyPrev">前の日を写す</button>
              <button type="button" class="px-3 py-1 rounded border hover:bg-gray-50" data-testid="roster-unselect" @click="selected = []">選ぶのをやめる</button>
            </div>
          </section>
        </template>
      </div>
    </div>
  </Teleport>
</template>
