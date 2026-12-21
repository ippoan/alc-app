<script setup lang="ts">
/**
 * 運行管理者の勤務割の窓。点呼簿 (`TenkoSheetView`) の「勤務割」で開く (Refs ippoan/alc-app#1196)。
 *
 * - 点呼の営業所ごとに、シフト (名前・始まり・終わり・並び順。終わり <= 始まりなら翌日まで) を登録し、
 *   日 × シフトに運行管理者を 1 人ずつ入れる。全部の PC で共通 (サーバーに置く)
 * - 月のカレンダー (月曜始まり。前月・次月で過去も見られる) は月の分を 1 回で読む。日を押すと選ぶ (もう一度で外す。複数可)
 * - 選んだ日には、シフトごとの運行管理者をまとめて入れられる (1 日だけ選んだときはその日の勤務割が初めから入る)
 * - 「前の日を写す」は、選んだ日を早い順に、前の日の勤務割で上書きする (続けて選んだ日は、写した後の前の日を写す)。前の日が空の日は飛ばす
 * - 削除したシフトは、勤務割が残っている日だけ「(削除済み)」を付けて出す
 */
import type { ManagerRoster, ManagerRosterEntry, ManagerRosterOffice, ManagerShift, ManagerShortName } from '~/types'
import { apiErrorCode, deleteManagerShift, getManagerRoster, listManagerShifts, listManagerShortNames, saveManagerRoster, saveManagerShift } from '~/utils/api'
import { jstTodayDate, shiftJstDate } from '~/utils/jst'
import { isOvernight, monthRange, monthWeeks, shiftMonth } from '~/utils/manager-roster'
import { surname } from '~/utils/tenko-sheet'

const props = defineProps<{ officeId: string }>()
const emit = defineEmits<{ close: [] }>()

const WEEKDAYS = ['月', '火', '水', '木', '金', '土', '日']

const offices = ref<ManagerRosterOffice[]>([])
const allShifts = ref<ManagerShift[]>([])
const managers = ref<ManagerShortName[]>([])
const office = ref(props.officeId)
const loaded = ref(false)
const busy = ref(false)
const error = ref('')

const officeLabel = (o: ManagerRosterOffice) => o.company_name ? `${o.name} (${o.company_name})` : o.name
const managerLabel = (m: ManagerShortName) => `${m.short_name || surname(m.name)} (${m.name})`
const shortOf = (e: Pick<ManagerRosterEntry, 'name' | 'short_name'>) => e.short_name || surname(e.name)

/** 失敗の文言。時刻と名前の間違いだけ分ける */
function failed(e: unknown) {
  const code = apiErrorCode(e)
  error.value = code === 'invalid_time'
    ? '始まり・終わりの時刻を確かめてください'
    : code === 'invalid_text' ? '名前を確かめてください (空にはできません)' : '保存できませんでした'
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
  allShifts.value = res.shifts
}

// --- シフト ---

/** 選んだ営業所のシフト (並び順) */
const shifts = computed(() => allShifts.value.filter(s => s.office_id === office.value).sort((a, b) => a.sort_order - b.sort_order))
/** 編集中のシフト (`id` が無ければ追加) */
const draft = ref<{ id?: string, name: string, start: string, end: string, sort_order: number } | null>(null)
const startAdd = () => {
  draft.value = { name: '', start: '', end: '', sort_order: shifts.value.reduce((n, s) => Math.max(n, s.sort_order), 0) + 1 }
}
const startEdit = (s: ManagerShift) => {
  draft.value = { id: s.id, name: s.name, start: s.start, end: s.end, sort_order: s.sort_order }
}
const saveDraft = () => act(async () => {
  const { id, name, start, end, sort_order } = draft.value!
  await saveManagerShift({ office_id: office.value, name: name.trim(), start, end, sort_order }, id)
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
const roster = ref<ManagerRoster>({ shifts: [], entries: [] })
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
    roster.value = { shifts: [], entries: [] }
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

const selected = ref<string[]>([])
const toggle = (date: string) => {
  selected.value = selected.value.includes(date) ? selected.value.filter(d => d !== date) : [...selected.value, date].sort()
}
/** 選んだ日に入れる、シフトごとの運行管理者 (空 = 空ける) */
const picks = ref<Record<string, string>>({})
watch([selected, roster, shifts], () => {
  const one = selected.value.length === 1 ? selected.value[0] : null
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
    dates: [...selected.value],
    entries: shifts.value.map(s => ({ shift_id: s.id, employee_id: picks.value[s.id] || null })),
  })
  selected.value = []
  await loadMonth()
})

const copyPrev = () => act(async () => {
  const dates = [...selected.value]
  const got = await getManagerRoster(office.value, shiftJstDate(dates[0]!, -1), shiftJstDate(dates.at(-1)!, -1))
  // 日ごとの、今のシフトの運行管理者 (写した日は写した後の物)
  const days = new Map<string, Map<string, string>>()
  for (const e of got.entries) days.set(e.date, (days.get(e.date) ?? new Map()).set(e.shift_id, e.employee_id))
  for (const date of dates) {
    const prev = days.get(shiftJstDate(date, -1))
    const entries = shifts.value.map(s => ({ shift_id: s.id, employee_id: prev?.get(s.id) ?? null }))
    if (!entries.some(e => e.employee_id)) continue
    await saveManagerRoster({ office_id: office.value, dates: [date], entries })
    days.set(date, new Map(entries.filter(e => e.employee_id).map(e => [e.shift_id, e.employee_id!])))
  }
  selected.value = []
  await loadMonth()
})

watch(office, () => {
  selected.value = []
  draft.value = null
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
useKioskScreen().declareReloadBlocked(() => busy.value || !!draft.value || selected.value.length > 0)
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
              <button type="button" class="px-2 py-0.5 rounded border text-xs hover:bg-gray-50 disabled:opacity-50" :disabled="busy || !!draft" data-testid="roster-shift-add" @click="startAdd">シフトを足す</button>
            </div>
            <p v-if="!shifts.length && !draft" class="text-xs text-gray-500" data-testid="roster-shift-empty">シフトがありません。「シフトを足す」で名前と時刻を入れてください。</p>
            <ul class="divide-y rounded border" :class="{ hidden: !shifts.length }">
              <li v-for="s in shifts" :key="s.id" class="px-3 py-1.5 flex items-center gap-2" data-testid="roster-shift">
                <span class="font-medium">{{ s.name }}</span>
                <span class="text-gray-600">{{ s.start }}〜{{ s.end }}</span>
                <span v-if="isOvernight(s)" class="text-xs text-amber-700" data-testid="roster-shift-overnight">翌日まで</span>
                <span class="flex-1" />
                <button type="button" class="px-2 py-0.5 rounded border text-xs hover:bg-gray-50 disabled:opacity-50" :disabled="busy || !!draft" data-testid="roster-shift-edit" @click="startEdit(s)">直す</button>
                <button type="button" class="px-2 py-0.5 rounded border text-xs hover:bg-red-50 disabled:opacity-50" :disabled="busy || !!draft" data-testid="roster-shift-delete" @click="removeShift(s)">消す</button>
              </li>
            </ul>
            <form v-if="draft" class="flex flex-wrap items-center gap-2 rounded border bg-gray-50 p-2" data-testid="roster-shift-form" @submit.prevent="saveDraft">
              <label class="flex items-center gap-1">名前 <input v-model="draft.name" maxlength="20" placeholder="例: A" class="w-24 rounded border px-2 py-0.5" data-testid="roster-shift-name"></label>
              <label class="flex items-center gap-1">始まり <input v-model="draft.start" type="time" class="rounded border px-2 py-0.5" data-testid="roster-shift-start"></label>
              <label class="flex items-center gap-1">終わり <input v-model="draft.end" type="time" class="rounded border px-2 py-0.5" data-testid="roster-shift-end"></label>
              <span v-if="draft.start && draft.end && isOvernight(draft)" class="text-xs text-amber-700" data-testid="roster-shift-form-overnight">翌日まで</span>
              <label class="flex items-center gap-1">並び順 <input v-model.number="draft.sort_order" type="number" min="0" class="w-16 rounded border px-2 py-0.5" data-testid="roster-shift-order"></label>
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
                      <span v-for="l in dayLines(d)" :key="l.key" class="block truncate text-xs" :class="l.deleted ? 'text-gray-400' : ''" data-testid="roster-day-line">{{ l.text }}</span>
                    </button>
                  </td>
                </tr>
              </tbody>
            </table>
          </section>

          <section v-if="selected.length" class="space-y-2 border-t pt-3" data-testid="roster-edit">
            <p class="font-medium text-gray-600" data-testid="roster-selected">{{ selected.map(d => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}`).join('・') }} ({{ selected.length }} 日)</p>
            <p v-if="!shifts.length" class="text-xs text-gray-500">先にシフトを足してください。</p>
            <div v-for="s in shifts" :key="s.id" class="flex items-center gap-2" data-testid="roster-pick-row">
              <span class="w-24 truncate">{{ s.name }}</span>
              <select v-model="picks[s.id]" class="rounded border px-2 py-0.5" :disabled="busy" data-testid="roster-pick">
                <option value="">(空ける)</option>
                <option v-if="picks[s.id] && !isListed(picks[s.id]!)" :value="picks[s.id]">{{ unlistedName(s.id) }} (一覧にいない人)</option>
                <option v-for="m in managers" :key="m.employee_id" :value="m.employee_id">{{ managerLabel(m) }}</option>
              </select>
            </div>
            <div class="flex flex-wrap gap-2">
              <button type="button" class="px-4 py-1 rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50" :disabled="busy || !shifts.length" data-testid="roster-save" @click="saveDays">保存</button>
              <button type="button" class="px-3 py-1 rounded border hover:bg-gray-50 disabled:opacity-50" :disabled="busy || !shifts.length" data-testid="roster-copy-prev" @click="copyPrev">前の日を写す</button>
              <button type="button" class="px-3 py-1 rounded border hover:bg-gray-50" data-testid="roster-unselect" @click="selected = []">選ぶのをやめる</button>
            </div>
          </section>
        </template>
      </div>
    </div>
  </Teleport>
</template>
