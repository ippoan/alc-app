<script setup lang="ts">
/**
 * 「本日の打刻履歴」(名前と時刻の一覧)。
 *
 * もとはタイムカード専用画面から切り出した部品 (Refs ippoan/alc-app#238)。
 * タイムカードタブ廃止後は通常点呼の画面 (index.vue) だけで使う
 * (Refs ippoan/alc-app-s3#135)。取得・購読・表示を 1 箇所にまとめておき、
 * `useTimecardWatch` のコメントが 2 実装目を禁じているのと同じ理由で、
 * この一覧も 2 実装目を作らない。
 *
 * 点呼受付 (`?role=tenko_desk`) でも同じ部品で「昨日・今日の点呼履歴」を出す (`days=2`・席の鍵・最小化できる)。
 * 点呼受付では購読も席の鍵で張る (cf-alc-recorder は打刻の合図を同じ dev の席の購読にも送る)。
 */
import type { ApiEmployee, TimePunchWithDevice } from '~/types'
import { listTimePunches, getEmployees, type RequestTokenScope } from '~/utils/api'
import { dayLineClass } from '~/utils/day-line'
import { jstDateEndIso, jstDateStartIso, jstMonthDay, jstTodayDate, jstTodayStartIso, shiftJstDate } from '~/utils/jst'
import { selectSendToken } from '~/utils/token-selection'
import { cardKindOf, type CardKind } from '~/utils/card-kind'
import { punchTenkoOf, punchTimeSourceOf, type PunchTenko, type PunchTimeSource } from '~/utils/alcohol'

const { accessToken } = useAuth()
const { getDeviceJwt, hasDeviceJwt } = useDeviceToken()
const { getManagerJwt } = useManagerDeviceToken()

const props = withDefaults(defineProps<{
  /** 1 = 今日だけ (運行者の通常点呼)。2 = 昨日・今日 (点呼受付)。2 のときは件数で切らず全部出す */
  days?: 1 | 2
  /** 送る鍵。点呼受付は `'manager-device'` (席の鍵)。既定はキオスクの鍵 */
  scope?: RequestTokenScope
  /** 見出しに最小化のボタンを出す (閉じたかどうかは端末に覚えておく) */
  collapsible?: boolean
  /** 表の高さの決め方 (Tailwind のクラス)。点呼受付では隣の着信履歴と枠の高さをそろえるために渡す */
  scrollClass?: string
}>(), { days: 1, scope: 'default', collapsible: false, scrollClass: 'max-h-[calc(100vh-10rem)]' })

/** 最小化の状態を端末に覚えておく鍵 */
const COLLAPSED_STORAGE_KEY = 'punch-history-collapsed'
/** 最小化しているか (覚えた状態は onMounted で読む) */
const collapsed = ref(false)
function toggleCollapsed() {
  collapsed.value = !collapsed.value
  localStorage.setItem(COLLAPSED_STORAGE_KEY, collapsed.value ? '1' : '0')
}

/**
 * 点呼受付 (days=2) で見ている日 (JST の `YYYY-MM-DD`)。その日と前の日を出す。
 * **`null` は「今日に付いていく」** — 日付で固定すると、日をまたいだ後も前の日の範囲のまま
 * 新しい打刻が出なくなる (点呼受付は一日中開いたままの画面)
 */
const viewDate = ref<string | null>(null)
/** 範囲の 2 日 (前の日・見ている日)。今日に付いていくときは今の今日から決める */
function viewRange() {
  const day = viewDate.value ?? jstTodayDate()
  return { prev: shiftJstDate(day, -1), day }
}

const title = computed(() => {
  if (props.days !== 2) return '本日の打刻履歴'
  // 日付は省かずに出す (「昨日・今日」だけだと何日のことか分からない)
  const { prev, day } = viewRange()
  return viewDate.value === null
    ? `昨日 ${jstMonthDay(prev)}・今日 ${jstMonthDay(day)} の点呼履歴`
    : `${jstMonthDay(prev)}・${jstMonthDay(day)} の点呼履歴`
})
const emptyText = computed(() => {
  if (props.days !== 2) return '本日の打刻はまだありません'
  return viewDate.value === null ? '昨日・今日の打刻はまだありません' : 'この 2 日の打刻はありません'
})

/** 日付の欄の値。computed にしない (今日に付いていくとき、日をまたいだら値が変わる必要がある) */
function dateInputValue() {
  return viewDate.value ?? jstTodayDate()
}

/** 見る日を変える。今日以降を選んだら「今日に付いていく」に戻す。空 (日付の欄を消した) は無視する */
function setViewDate(date: string) {
  if (!date) return
  const next = date >= jstTodayDate() ? null : date
  if (next === viewDate.value) return
  viewDate.value = next
  recentPunches.value = []
  loadStatus.value = 'loading'
  void loadTodayPunches()
}
function moveDay(delta: number) {
  setViewDate(shiftJstDate(dateInputValue(), delta))
}

const emit = defineEmits<{
  /**
   * 社員 ID → 表示名 (Refs ippoan/rust-alc-api#644)。
   *
   * **この部品が社員一覧の唯一の取得元**なので、**ここから上げて共有する** —
   * 呼び出し元が `getEmployees()` を 2 本目として叩かないため。
   * シリアル由来の IC 打刻 (`useHubTimecardPunch`) が測定に載せる氏名に使う。
   */
  employees: [Record<string, string>]
}>()

const employees = ref<ApiEmployee[]>([])
const employeeMap = computed(() => {
  const map: Record<string, string> = {}
  for (const e of employees.value) map[e.id] = e.name
  return map
})

/** 本日の打刻 (新しい順)。**サーバから引き直したものだけ**を出す。 */
const recentPunches = ref<{ key: string; at: string; name: string; time: string; cardKind: CardKind; tenko: PunchTenko | null; timeSource: PunchTimeSource | null }[]>([])
/**
 * 直近の取得状態。**「本日の打刻はまだありません」は取得成功で 0 件のときだけ**
 * 出す (Refs ippoan/alc-app#238)。端末 JWT がまだ無い/取得に失敗した間の空を
 * 「まだありません」と見せると、実際は打刻があるのに「無い」と誤解させる。
 * 取得中と取得失敗を区別しないと、失敗し続けたときに「読み込み中…」のまま
 * 止まって見える (実際は止まっていない) ので、この 2 つも分ける
 */
const loadStatus = ref<'loading' | 'error' | 'loaded'>('loading')
/** 直近に自分で打った行 (数秒だけ強調する)。 */
const highlightedKey = ref<string | null>(null)
let highlightTimer: ReturnType<typeof setTimeout> | null = null

const isLargeScreen = ref(false)
function updateScreenSize() {
  isLargeScreen.value = window.innerWidth >= 1024
}

const displayedPunches = computed(() => {
  if (props.days === 2) return recentPunches.value
  const limit = isLargeScreen.value ? 20 : 10
  return recentPunches.value.slice(0, limit)
})

/**
 * 表示名。**未解決のタップは行ごと落とさず、どのカードかを出す** — 落とすと
 * 「かざしたのに履歴に出ない」になり、カードの登録漏れに気付けない。
 */
function displayName(p: TimePunchWithDevice): string {
  return (p.employee_id && employeeMap.value[p.employee_id])
    || p.employee_name
    || (p.card_id ? `未登録カード ${p.card_id}` : '不明')
}

/**
 * 本日の打刻を引き直す。
 *
 * **打刻の応答からは作らない。** 打刻はどの画面 (タイムカード / 通常点呼) から
 * 打ってもサーバの同じ ingest 経路に乗り、社員の解決 (凍結) はサーバがやるので、
 * 画面に出す行はサーバから引いた 1 本に揃える (Refs ippoan/alc-app-s3#134)。
 * 他の端末で打たれた打刻も同じ経路で出る。
 *
 * **「今日」は JST で切る。** サーバ側も JST 固定 (`list_today_punches` の
 * Asia/Tokyo、CSV の +09:00) なので、ブラウザのローカル時刻で切ると
 * JST 以外に設定された端末でサーバと食い違う。
 */
/** 取得の番号。日付を続けて動かしたとき、古い日の応答で新しい日の一覧を上書きしない */
let loadSeq = 0

async function loadTodayPunches() {
  const seq = ++loadSeq
  try {
    // 2 日の一覧: 前の日の 0 時から。過去の日を見ているときはその日の終わりまで
    const { prev, day } = viewRange()
    const following = viewDate.value === null
    const filter = props.days === 2
      ? { date_from: jstDateStartIso(prev), ...(following ? {} : { date_to: jstDateEndIso(day) }), per_page: 200 }
      : { date_from: jstTodayStartIso(), per_page: 200 }
    const res = await listTimePunches(filter, props.scope)
    if (seq !== loadSeq) return
    recentPunches.value = res.punches.map(p => ({
      key: p.id,
      at: p.punched_at,
      name: displayName(p),
      // 2 日の一覧はどの行にも日付 (JST の M/D) を付ける。省かない (ユーザー指示)
      time: (props.days === 2 ? `${jstMonthDay(jstTodayDate(new Date(p.punched_at)))} ` : '') + formatTime(p.punched_at),
      timeSource: punchTimeSourceOf(p),
      cardKind: cardKindOf(p.card_kind),
      // 打刻から点呼に移った行は点呼とアルコール値を添える (Refs ippoan/alc-app#436)
      tenko: punchTenkoOf(p),
    }))
    loadStatus.value = 'loaded'
  }
  catch (e) {
    if (seq !== loadSeq) return
    console.error('[TodayPunchHistory] Failed to load today punches:', e)
    loadStatus.value = 'error'
  }
}

async function loadEmployees() {
  try {
    employees.value = await getEmployees(props.scope)
    emit('employees', employeeMap.value)
  }
  catch (e) { console.error('[TodayPunchHistory] Failed to load employees:', e) }
}

/**
 * 端末 JWT が取れたら一覧を引き直す (Refs ippoan/alc-app#238)。起動時は CoreS3 を
 * 最大 3 秒待つが、初回の open で CoreS3 がリセットされると claim がそれを超えることがあり、
 * そのとき最初の一覧は JWT 無しで取りに行って空のまま残るため
 */
watch(hasDeviceJwt, (has) => {
  if (!has) return
  void loadEmployees()
  void loadTodayPunches()
})

/**
 * 打刻更新の購読 (Refs ippoan/alc-app-s3#134)。**管理画面と同じ composable。**
 * 他の端末 (NFC タイムカード端末や別のキオスク) で打たれた打刻も、この一覧に
 * 出したいので購読する。トークンは呼び出し元の device JWT、管理者がログイン
 * していれば browser JWT (**dev端末だけは device JWT が先** — 選び方は api.ts と同じ
 * `selectSendToken`、Refs ippoan/alc-app#387)。**どちらも無ければ**(未ペアリング) WS は
 * 張らずポーリングに落ちる — 画面は壊さない。
 */
const watch$ = useTimecardWatch({
  // 点呼受付 (席の鍵) は席の鍵で張る。選び方は api.ts の席の口と同じ
  getToken: () => props.scope === 'manager-device'
    ? selectSendToken(accessToken.value, 'manager-device', getManagerJwt)
    : selectSendToken(accessToken.value, 'kiosk', getDeviceJwt),
  onChange: () => { void loadTodayPunches() },
})

onMounted(async () => {
  updateScreenSize()
  window.addEventListener('resize', updateScreenSize)
  if (props.collapsible) collapsed.value = localStorage.getItem(COLLAPSED_STORAGE_KEY) === '1'

  await loadEmployees()
  // 購読が張れれば onopen で 1 回引き直すが、張れない場合もあるのでここでも引く
  await loadTodayPunches()
  void watch$.connect()
})

onUnmounted(() => {
  window.removeEventListener('resize', updateScreenSize)
  if (highlightTimer) clearTimeout(highlightTimer)
  // useTimecardWatch 自身も onUnmounted で stop() するが (べき等なのでここで呼んでも害は無い)、
  // 購読を明示的に止めたことがこの部品のテストからも見えるようにここでも呼ぶ
  watch$.stop()
})

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

/** 指定した key の行を数秒だけ強調する。`null` を渡すと即座に消す。 */
function highlight(key: string | null) {
  highlightedKey.value = key
  if (highlightTimer) clearTimeout(highlightTimer)
  if (key !== null) {
    highlightTimer = setTimeout(() => { highlightedKey.value = null }, 3000)
  }
}

/**
 * 打刻直後に呼び出し元 (通常点呼) から呼ぶ。
 * 引き直してから先頭行 (今打ったはずの行) を数秒だけ強調する。
 */
async function reload() {
  await loadTodayPunches()
  highlight(recentPunches.value[0]?.key ?? null)
}

defineExpose({ reload, highlight })
</script>

<template>
  <div class="bg-white rounded-2xl shadow-sm border overflow-hidden" :data-collapsed="collapsed" data-testid="punch-history">
    <div
      v-if="collapsible || recentPunches.length"
      class="px-4 py-3 bg-gray-50 flex items-center justify-between gap-2"
      :class="{ 'border-b': !collapsed }"
    >
      <h2 class="text-sm font-medium text-gray-600">
        {{ title }}<span v-if="collapsed && loadStatus === 'loaded'" class="ml-1 text-gray-400">({{ recentPunches.length }} 件)</span>
      </h2>
      <button
        v-if="collapsible"
        type="button"
        data-testid="punch-history-toggle"
        class="text-xs text-gray-500 hover:text-gray-800 px-2 py-1 rounded hover:bg-gray-200"
        :aria-expanded="!collapsed"
        @click="toggleCollapsed"
      >
        {{ collapsed ? '開く' : '最小化' }}
      </button>
    </div>
    <template v-if="!collapsed">
      <!-- 日付で移動 (点呼受付の 2 日の一覧だけ)。見ている日と前の日を出す -->
      <div v-if="days === 2" class="px-4 py-2 border-b flex flex-wrap items-center justify-center gap-2 text-sm" data-testid="punch-history-date-nav">
        <button type="button" data-testid="punch-history-prev" class="px-2 py-1 rounded border text-gray-600 hover:bg-gray-100" @click="moveDay(-1)">
          ◀ 前の日
        </button>
        <input
          type="date"
          data-testid="punch-history-date"
          class="px-2 py-1 rounded border text-gray-700"
          :value="dateInputValue()"
          :max="jstTodayDate()"
          @change="setViewDate(($event.target as HTMLInputElement).value)"
        >
        <button
          type="button"
          data-testid="punch-history-next"
          class="px-2 py-1 rounded border text-gray-600 hover:bg-gray-100 disabled:opacity-40 disabled:hover:bg-transparent"
          :disabled="viewDate === null"
          @click="moveDay(1)"
        >
          次の日 ▶
        </button>
        <button
          v-if="viewDate !== null"
          type="button"
          data-testid="punch-history-today"
          class="px-2 py-1 rounded border text-blue-600 hover:bg-blue-50"
          @click="setViewDate(jstTodayDate())"
        >
          今日へ
        </button>
      </div>
      <div v-if="recentPunches.length" class="overflow-y-auto overflow-x-auto" :class="scrollClass" data-testid="today-punch-scroll">
        <table class="w-full text-sm">
          <thead>
            <tr class="border-b border-gray-200 text-gray-400">
              <th class="text-left py-2 px-3 font-medium">名前</th>
              <th class="text-right py-2 px-3 font-medium">時刻</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="(p, i) in displayedPunches"
              :key="p.key"
              class="border-b border-gray-100 transition-colors duration-1000"
              :class="[dayLineClass(p.at, displayedPunches[i - 1]?.at), p.key === highlightedKey
                ? 'bg-green-100 text-green-800 font-medium'
                : (i === 0 ? 'bg-blue-50 text-gray-800 font-medium' : 'text-gray-600')]"
            >
              <td class="py-2 px-3 whitespace-nowrap" data-testid="today-punch-name-cell">
                <span
                  v-if="p.cardKind === 'license'"
                  class="inline-block mr-1 px-1.5 py-0.5 rounded text-xs font-medium bg-green-100 text-green-800"
                >免許</span><span
                  v-else-if="p.cardKind === 'other'"
                  class="inline-block mr-1 px-1.5 py-0.5 rounded text-xs font-medium bg-gray-100 text-gray-700"
                >IC</span><span
                  v-else-if="p.cardKind === 'manual'"
                  class="inline-block mr-1 px-1.5 py-0.5 rounded text-xs font-medium bg-amber-100 text-amber-800"
                >手入力</span><span
                  v-else-if="p.cardKind === 'phone'"
                  class="inline-block mr-1 px-1.5 py-0.5 rounded text-xs font-medium bg-indigo-100 text-indigo-800"
                >携帯</span>{{ p.name }}<template v-if="p.tenko">
                  <span
                    v-if="p.tenko.typeLabel"
                    data-testid="today-punch-tenko-type"
                    class="inline-block ml-1 px-1.5 py-0.5 rounded text-xs font-medium bg-gray-100 text-gray-700"
                  >{{ p.tenko.typeLabel }}</span><span
                    data-testid="today-punch-tenko"
                    class="inline-block ml-1 px-1.5 py-0.5 rounded text-xs font-medium bg-blue-100 text-blue-800"
                  >{{ p.tenko.methodLabel }}</span><span
                    v-if="p.tenko.alcohol?.value"
                    data-testid="today-punch-alcohol-value"
                    class="ml-1 text-xs tabular-nums"
                  >{{ p.tenko.alcohol.value }}</span><span
                    v-if="p.tenko.alcohol"
                    data-testid="today-punch-alcohol-result"
                    class="inline-block ml-1 px-1.5 py-0.5 rounded text-xs font-medium"
                    :class="p.tenko.alcohol.cls"
                  >{{ p.tenko.alcohol.label }}</span><span
                    v-if="p.tenko.statusLabel"
                    data-testid="today-punch-tenko-status"
                    class="inline-block ml-1 px-1.5 py-0.5 text-xs"
                    :class="p.tenko.statusCls"
                  >{{ p.tenko.statusLabel }}</span>
                </template>
              </td>
              <td
                data-testid="today-punch-time-cell"
                class="py-2 px-3 text-right tabular-nums whitespace-nowrap transition-colors duration-1000"
                :class="p.key === highlightedKey ? 'text-green-700' : (i === 0 ? 'text-blue-600' : 'text-gray-400')"
              >
                {{ p.time }}<span
                  v-if="p.timeSource"
                  data-testid="today-punch-time-source"
                  class="ml-1 text-xs text-gray-400"
                  :title="p.timeSource.title"
                >{{ p.timeSource.label }}</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-else-if="loadStatus === 'loading'" class="p-8 text-center text-gray-400 text-sm">
        読み込み中…
      </div>
      <div v-else-if="loadStatus === 'error'" class="p-8 text-center text-gray-400 text-sm">
        打刻履歴を読み込めませんでした
      </div>
      <div v-else class="p-8 text-center text-gray-400 text-sm">
        {{ emptyText }}
      </div>
    </template>
  </div>
</template>
