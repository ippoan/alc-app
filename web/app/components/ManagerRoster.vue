<script setup lang="ts">
/**
 * 運行管理者の勤務割の窓。点呼簿 (`TenkoSheetView`) の「勤務割」で開く (Refs ippoan/alc-app#1196)。
 *
 * - 点呼の営業所ごとに、シフトのグループ (例: 平日 = A〜D、土日 = E・F) とシフト (名前・始まり・終わり・並び順。
 *   終わり <= 始まりなら翌日まで) を登録し、日 × シフトに運行管理者を 1 人ずつ入れる。全部の PC で共通 (サーバーに置く)
 * - 日ごとに使うグループを 1 つ選び、そのグループのシフトに人を入れる。日のグループは別に覚えず、その日の勤務割の行が
 *   指すシフトのグループで決まる (保存するとその日のほかのグループの行は消える)。グループの無いシフトは「グループなし」
 * - 月のカレンダー (月曜始まり。前月・次月で過去も見られる) は月の分を 1 回で読む。日を押すと選ぶ (もう一度で外す。複数可)
 * - 選んだ日には、シフトごとの運行管理者をまとめて入れられる (1 日だけ選んだときはその日の勤務割が初めから入る)
 * - 「前の日を写す」は、選んだ日を早い順に、前の日のグループと勤務割で上書きする (続けて選んだ日は、写した後の前の日を写す)。前の日が空の日は飛ばす
 * - 削除したシフト・グループは、勤務割が残っている日だけ「(削除済み)」を付けて出す
 */
import type { ManagerRoster, ManagerRosterEntry, ManagerRosterOffice, ManagerShift, ManagerShiftGroup, ManagerShortName } from '~/types'
import { apiErrorCode, deleteManagerShift, deleteManagerShiftGroup, getManagerRoster, listManagerShifts, listManagerShortNames, saveManagerRoster, saveManagerShift, saveManagerShiftGroup } from '~/utils/api'
import { jstTodayDate, shiftJstDate } from '~/utils/jst'
import { dayGroupId, isOvernight, monthRange, monthWeeks, shiftMonth } from '~/utils/manager-roster'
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

/** 失敗の文言。時刻・名前・グループの間違いだけ分ける */
const FAILED: Record<string, string> = {
  invalid_time: '始まり・終わりの時刻を確かめてください',
  invalid_text: '名前を確かめてください (空にはできません)',
  invalid_group: 'グループが見つかりません。画面を閉じて開き直してください',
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
const roster = ref<ManagerRoster>({ groups: [], shifts: [], entries: [] })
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
    roster.value = { groups: [], shifts: [], entries: [] }
    error.value = '勤務割を読めませんでした'
  }
}

/** 日の枠に出す行 (シフトの並び順)。削除したシフトは名前に「(削除済み)」 */
function dayLines(date: string) {
  const byId = new Map(roster.value.shifts.map(s => [s.id, s]))
  return roster.value.entries
    .filter(e => e.date === date)
    .map((e) => {
      const s = byId.get(e.shift_id)
      return { key: e.shift_id, order: s?.sort_order ?? 0, text: `${s?.name ?? ''}${s?.deleted ? ' (削除済み)' : ''}: ${shortOf(e)}`, deleted: !!s?.deleted }
    })
    .sort((a, b) => a.order - b.order)
}

/** 日の枠に出すグループ名 (勤務割が無い日・グループなしのシフトだけの日は空) */
function dayGroupName(date: string) {
  const id = dayGroupId(roster.value, date)
  const g = roster.value.groups.find(g => g.id === id)
  return g ? `${g.name}${g.deleted ? ' (削除済み)' : ''}` : ''
}

const selected = ref<string[]>([])
const toggle = (date: string) => {
  selected.value = selected.value.includes(date) ? selected.value.filter(d => d !== date) : [...selected.value, date].sort()
}
/** 選んだ日のグループの選択肢 (`''` = グループなし。グループなしのシフトがあるときだけ) */
const groupOptions = computed(() => sections.value.map(x => ({ value: x.key, label: x.group?.name ?? 'グループなし' })))
/** 選んだ日に使うグループ (`''` = グループなし) */
const editGroup = ref('')
/** 選んだグループのシフト */
const editShifts = computed(() => shifts.value.filter(s => (s.group_id ?? '') === editGroup.value))
/** 選んだ日に入れる、シフトごとの運行管理者 (空 = 空ける) */
const picks = ref<Record<string, string>>({})
watch([selected, roster, shifts, groupOptions], () => {
  const one = selected.value.length === 1 ? selected.value[0]! : null
  // 1 日だけならその日のグループ、それ以外 (未定も) は並びの先頭
  const g = one ? dayGroupId(roster.value, one) : undefined
  const keys = groupOptions.value.map(o => o.value)
  editGroup.value = g !== undefined && keys.includes(g ?? '') ? g ?? '' : keys[0] ?? ''
  picks.value = Object.fromEntries(shifts.value.map(s =>
    [s.id, (one && roster.value.entries.find(e => e.date === one && e.shift_id === s.id)?.employee_id) || '']))
})
const isListed = (id: string) => managers.value.some(m => m.employee_id === id)
/** 一覧に居ない人 (退職など) の名前 */
const unlistedName = (shiftId: string) => {
  const e = roster.value.entries.find(e => e.date === selected.value[0] && e.shift_id === shiftId)
  return e ? shortOf(e) : ''
}

const saveDays = () => act(async () => {
  await saveManagerRoster({
    office_id: office.value,
    group_id: editGroup.value || null,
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
  const copied = new Map<string, string | null>()
  for (const date of dates) {
    const prevDate = shiftJstDate(date, -1)
    const prev = days.get(prevDate)
    const group = copied.has(prevDate) ? copied.get(prevDate)! : dayGroupId(got, prevDate) ?? null
    const entries = shifts.value.filter(s => s.group_id === group).map(s => ({ shift_id: s.id, employee_id: prev?.get(s.id) ?? null }))
    if (!entries.some(e => e.employee_id)) continue
    await saveManagerRoster({ office_id: office.value, group_id: group, dates: [date], entries })
    days.set(date, new Map(entries.filter(e => e.employee_id).map(e => [e.shift_id, e.employee_id!])))
    copied.set(date, group)
  }
  selected.value = []
  await loadMonth()
})

watch(office, () => {
  selected.value = []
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
                <span class="font-medium" data-testid="roster-group-name">{{ x.group?.name ?? 'グループなし' }}</span>
                <span v-if="x.group" class="text-xs text-gray-500" data-testid="roster-group-order">表示順 {{ x.group.sort_order }}</span>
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
                  <span class="font-medium">{{ s.name }}</span>
                  <span class="text-xs text-gray-500" data-testid="roster-shift-order-label">表示順 {{ s.sort_order }}</span>
                  <span class="text-gray-600">{{ s.start }}〜{{ s.end }}</span>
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
            <div class="flex items-center gap-2">
              <button type="button" class="px-2 py-0.5 rounded border hover:bg-gray-50 disabled:opacity-50" :disabled="busy" data-testid="roster-prev-month" @click="month = shiftMonth(month, -1)">前の月</button>
              <span class="font-medium" data-testid="roster-month">{{ monthLabel }}</span>
              <button type="button" class="px-2 py-0.5 rounded border hover:bg-gray-50 disabled:opacity-50" :disabled="busy" data-testid="roster-next-month" @click="month = shiftMonth(month, 1)">次の月</button>
              <span class="text-xs text-gray-500">日を押すと選びます (もう一度押すと外れます)。</span>
            </div>
            <table class="w-full table-fixed border-collapse">
              <thead>
                <tr><th v-for="w in WEEKDAYS" :key="w" class="py-1 text-xs font-medium text-gray-500">{{ w }}</th></tr>
              </thead>
              <tbody>
                <tr v-for="(week, i) in weeks" :key="i">
                  <td v-for="(d, j) in week" :key="j" class="border align-top h-20 p-0">
                    <button
                      v-if="d" type="button" class="w-full h-full min-h-20 p-1 text-left align-top"
                      :class="selected.includes(d) ? 'bg-blue-100 ring-2 ring-blue-500 ring-inset' : 'hover:bg-gray-50'"
                      :disabled="busy" :data-date="d" data-testid="roster-day" @click="toggle(d)"
                    >
                      <span class="text-xs text-gray-500">{{ Number(d.slice(8)) }}</span>
                      <span v-if="dayGroupName(d)" class="ml-1 text-xs text-blue-700" data-testid="roster-day-group">{{ dayGroupName(d) }}</span>
                      <span v-for="l in dayLines(d)" :key="l.key" class="block truncate text-xs" :class="l.deleted ? 'text-gray-400' : ''" data-testid="roster-day-line">{{ l.text }}</span>
                    </button>
                  </td>
                </tr>
              </tbody>
            </table>
          </section>

          <section v-if="selected.length" class="space-y-2 border-t pt-3" data-testid="roster-edit">
            <p class="font-medium text-gray-600" data-testid="roster-selected">{{ selected.map(d => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}`).join('・') }} ({{ selected.length }} 日)</p>
            <label v-if="groupOptions.length" class="flex items-center gap-2">
              <span class="w-24">グループ</span>
              <select v-model="editGroup" class="rounded border px-2 py-0.5" :disabled="busy" data-testid="roster-edit-group">
                <option v-for="o in groupOptions" :key="o.value" :value="o.value">{{ o.label }}</option>
              </select>
            </label>
            <p v-if="!editShifts.length" class="text-xs text-gray-500" data-testid="roster-edit-no-shift">先にシフトを足してください。</p>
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
              <button type="button" class="px-3 py-1 rounded border hover:bg-gray-50 disabled:opacity-50" :disabled="busy || !shifts.length" data-testid="roster-copy-prev" @click="copyPrev">前の日を写す</button>
              <button type="button" class="px-3 py-1 rounded border hover:bg-gray-50" data-testid="roster-unselect" @click="selected = []">選ぶのをやめる</button>
            </div>
          </section>
        </template>
      </div>
    </div>
  </Teleport>
</template>
