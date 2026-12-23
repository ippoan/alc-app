<script setup lang="ts">
import type { ApiEmployee, TimecardCard, TimePunchWithDevice } from '~/types'
import {
  getEmployees, listTimecardCards, createTimecardCard, deleteTimecardCard,
  listTimePunches, downloadTimePunchesCsv,
} from '~/utils/api'
import { jstTodayDate } from '~/utils/jst'
import { isDevDevice, usesAdminToken } from '~/utils/token-selection'
import { cardKindOf } from '~/utils/card-kind'
import { punchTenkoOf, punchTimeSourceOf } from '~/utils/alcohol'

type SubTab = 'cards' | 'punches'

/** 端末が記録されていない打刻の表示 */
const NO_DEVICE = '-'

/**
 * **既定は打刻履歴。** カード登録は最初の 1 回しか使わないのに対し、打刻履歴は
 * 毎日見るため (ユーザー要望)。`?sub=cards` で登録側を直接開ける。
 *
 * 内側のタブがローカル ref だと **URL では到達できず、ログイン済みブラウザで
 * クリックできる人しか確認できない**。管理タブを `?tab=` で開けるようにしたのと
 * 同じ理由 (Refs ippoan/alc-app#156)。書き戻しはしない — 外側の `?tab=timecard`
 * は index.vue が持っており、URL の組み立てを 2 か所に散らしたくないため。
 */
const route = useRoute()
const subTab = ref<SubTab>(route.query.sub === 'cards' ? 'cards' : 'punches')

// --- カード登録 ---
const employees = ref<ApiEmployee[]>([])
const cards = ref<TimecardCard[]>([])
const selectedEmployeeId = ref('')
const cardLabel = ref('')
const isLoadingCards = ref(false)
const isRegistering = ref(false)
const cardError = ref('')
const nfcCardId = ref<string | null>(null)

const nfc = useNfcWebSocket()
/** 打刻の「端末」列に出す名前 (機体の鍵のラベル)。ID はツールチップ */
const { nameOf: deviceNameOf } = useDeviceNames()

/** 端末の ID が無い行 (`-`) はそのまま、あれば名前にする */
function deviceLabel(id: string): string {
  return id === NO_DEVICE ? id : deviceNameOf(id)
}

const employeeMap = computed(() => {
  const map: Record<string, ApiEmployee> = {}
  for (const e of employees.value) map[e.id] = e
  return map
})

async function loadCards() {
  isLoadingCards.value = true
  try {
    const [emps, crds] = await Promise.all([getEmployees('tenko-monitor'), listTimecardCards(undefined, 'tenko-monitor')])
    employees.value = emps
    cards.value = crds
  }
  catch { /* ignore */ }
  finally { isLoadingCards.value = false }
}

onMounted(() => {
  nfc.connect()
  nfc.onRead((event) => {
    nfcCardId.value = event.employee_id
  })
  loadCards()
  // 既定が打刻履歴なので、初回は watch が発火しない (値が変わらないため)
  if (subTab.value === 'punches') loadPunches()
  void punchWatch.connect()
})

async function registerCard() {
  if (!selectedEmployeeId.value || !nfcCardId.value) return
  isRegistering.value = true
  cardError.value = ''
  try {
    await createTimecardCard({
      employee_id: selectedEmployeeId.value,
      card_id: nfcCardId.value,
      label: cardLabel.value || undefined,
    })
    nfcCardId.value = null
    cardLabel.value = ''
    await loadCards()
  }
  catch (e: any) {
    if (e?.message?.includes('409') || e?.status === 409) {
      cardError.value = 'このカードは既に登録されています'
    }
    else {
      cardError.value = 'カード登録に失敗しました'
    }
  }
  finally { isRegistering.value = false }
}

const deletingCardId = ref<string | null>(null)

async function removeCard(id: string) {
  deletingCardId.value = id
  try {
    await deleteTimecardCard(id)
    await loadCards()
  }
  catch { /* ignore */ }
  finally { deletingCardId.value = null }
}

// --- 打刻履歴 ---
const punches = ref<TimePunchWithDevice[]>([])
const punchTotal = ref(0)
const punchPage = ref(1)
const punchPerPage = 50
const isLoadingPunches = ref(false)
// **既定は JST の今日。** `toISOString().slice(0, 10)` は UTC の日付なので、
// JST 00:00〜09:00 のあいだ「昨日」を開いてしまう (範囲は `+09:00` で正しく
// 作っているのに、その範囲を間違った日に当てることになる)
const filterDate = ref(jstTodayDate())
const filterEmployeeId = ref('')

/** 打刻履歴の 1 行。打刻と点呼を同じ形に均して並べる。 */
interface HistoryRow {
  key: string
  /** 並び替えと表示に使う時刻 (ISO) */
  at: string
  employeeName: string
  deviceName: string
  /** `punch` = 打刻、`tenko` = 点呼 */
  origin: 'punch' | 'tenko'
  /**
   * かざしたカードの種別 (Refs ippoan/rust-alc-api#644)。「区分」(打刻か点呼か)
   * とは別の軸 — 既存の「区分」列とは混同しないこと。
   */
  cardKind: ReturnType<typeof cardKindOf>
  /** 打刻に結ばれた点呼 (Refs ippoan/alc-app#436)。結ばれていない行は null */
  tenko: ReturnType<typeof punchTenkoOf>
  /** 打刻日時が端末の時計か受信の時刻か (サーバが返さなければ null) */
  timeSource: ReturnType<typeof punchTimeSourceOf>
}

/**
 * 打刻 + 点呼を新しい順に並べたもの。
 *
 * **ソースは `GET /api/timecard/punches` の 1 本だけ。** かつては
 * `time_punches` (中継が作った打刻) と `hub_measurements` (端末が送った記録) を
 * 画面で union し、秒 + 乗務員名で重複を落としていたが、サーバ側が
 * `hub_measurements` から直接導出するようになったので**重複の元が無くなった**
 * (Refs ippoan/alc-app-s3#134)。乗務員の解決もサーバがやる (カードの付け替えに
 * 引きずられないよう、打刻時点の解決結果が凍結されている)。
 *
 * 打刻と点呼の区別は **`kind` 列**でしかできない — 同じ表に並ぶので
 * (始業点呼 = 始業打刻)。
 */
const historyRows = computed<HistoryRow[]>(() =>
  punches.value
    .map(p => ({
      key: `p:${p.id}`,
      at: p.punched_at,
      employeeName: displayName(p),
      deviceName: p.device_name ?? NO_DEVICE,
      // 打刻から点呼に移った行 (measurement_id で結ばれた行) も点呼として出す (Refs ippoan/alc-app#436)
      origin: p.kind === 'license' || p.measurement_id ? ('tenko' as const) : ('punch' as const),
      cardKind: cardKindOf(p.card_kind),
      tenko: punchTenkoOf(p),
      timeSource: punchTimeSourceOf(p),
    }))
    // 表示は日付で絞ってあるので、同日内の新しい順に並べれば足りる
    .sort((a, b) => b.at.localeCompare(a.at)),
)

/**
 * 表示名。**未解決のタップは行ごと落とさず、どのカードかを出す** — 落とすと
 * 「かざしたのに履歴に出ない」になり、カードの登録漏れに気付けない。
 */
function displayName(p: TimePunchWithDevice): string {
  if (p.employee_name) return p.employee_name
  if (!p.card_id) return '不明'
  return p.kind === 'license' ? `未登録の免許証 ${p.card_id}` : `未登録カード ${p.card_id}`
}

async function loadPunches() {
  isLoadingPunches.value = true
  try {
    const dateFrom = `${filterDate.value}T00:00:00+09:00`
    const dateTo = `${filterDate.value}T23:59:59+09:00`
    const res = await listTimePunches({
      date_from: dateFrom,
      date_to: dateTo,
      employee_id: filterEmployeeId.value || undefined,
      page: punchPage.value,
      per_page: punchPerPage,
    }, 'tenko-monitor')
    punches.value = res.punches
    punchTotal.value = res.total
  }
  catch { /* ignore */ }
  finally { isLoadingPunches.value = false }
}

watch(subTab, (tab) => {
  if (tab === 'punches') loadPunches()
})

/**
 * 打刻更新の購読 (Refs ippoan/alc-app-s3#134)。**キオスクと同じ composable。**
 * 端末・キオスク・この画面のどこで打たれても、合図を受けて引き直す。
 *
 * 引き直すのは打刻履歴タブを開いているときだけ (カード登録タブでは無駄)。
 * **絞り込みが今日以外でも引き直す** — 条件付きにすると「今日を見ているときだけ
 * 更新される」という説明の要る挙動になり、引き直しは安い。
 *
 *
 * トークン (Refs ippoan/alc-app#387): dev端末 (開発用の鍵) では管理者ログインがあっても
 * 端末のトークンで購読する。打刻の合図は dev / 本番で分かれているので、管理者のトークンで
 * 繋ぐと dev端末の画面が本番の打刻で引き直しに行き、自分の (dev の) 打刻では引き直さない。
 *
 * **dev の印が無い端末は従来のまま: 管理者のトークンだけ。** 無ければ null (WS を張らず
 * ポーリングのみ) で、端末の鍵は取りに行かない — `selectSendToken` に丸ごと乗せると、
 * 管理者のトークンが無い本番の端末が端末の鍵で購読し始める (挙動が変わる)。
 */
const { accessToken } = useAuth()
const { getDeviceJwt } = useDeviceToken()
function watchToken(): string | null | Promise<string | null> {
  if (usesAdminToken(accessToken.value, 'kiosk')) return accessToken.value
  // dev端末で取れなくても管理者のトークンへは戻さない (本番の合図を購読しない)
  return isDevDevice('kiosk') ? getDeviceJwt() : null
}
const punchWatch = useTimecardWatch({
  getToken: watchToken,
  onChange: () => { if (subTab.value === 'punches') void loadPunches() },
})

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function employeeName(employeeId: string): string {
  return employeeMap.value[employeeId]?.name ?? employeeId.slice(0, 8)
}

async function exportCsv() {
  const dateFrom = `${filterDate.value}T00:00:00+09:00`
  const dateTo = `${filterDate.value}T23:59:59+09:00`
  await downloadTimePunchesCsv({
    date_from: dateFrom,
    date_to: dateTo,
    employee_id: filterEmployeeId.value || undefined,
  }, 'tenko-monitor')
}
</script>

<template>
  <div>
    <!-- サブタブ -->
    <div class="flex gap-1 bg-gray-100 rounded-lg p-1 mb-4 w-fit">
      <button
        v-for="t in ([{ key: 'punches' as const, label: '打刻履歴' }, { key: 'cards' as const, label: 'カード登録' }])"
        :key="t.key"
        class="px-4 py-2 rounded-md text-sm font-medium transition-colors"
        :class="subTab === t.key ? 'bg-white text-gray-800 shadow-sm' : 'text-gray-600 hover:text-gray-800'"
        @click="subTab = t.key"
      >
        {{ t.label }}
      </button>
    </div>

    <!-- カード登録タブ -->
    <template v-if="subTab === 'cards'">
      <!-- 登録フォーム -->
      <div class="bg-white border rounded-lg p-4 mb-4">
        <h3 class="text-sm font-medium text-gray-700 mb-3">カード登録</h3>
        <div class="flex flex-wrap gap-3 items-end">
          <div>
            <label class="block text-xs text-gray-500 mb-1">社員</label>
            <EmployeeSearchSelect v-model="selectedEmployeeId" :employees="employees" placeholder="乗務員を選択 (名前・社員番号で検索)" />
          </div>
          <div>
            <label class="block text-xs text-gray-500 mb-1">カードID</label>
            <input
              :value="nfcCardId ?? ''"
              readonly
              placeholder="カードをかざしてください"
              class="border rounded px-3 py-2 text-sm bg-gray-50 w-56"
            >
          </div>
          <div>
            <label class="block text-xs text-gray-500 mb-1">ラベル (任意)</label>
            <input
              v-model="cardLabel"
              placeholder="例: 社員証"
              class="border rounded px-3 py-2 text-sm w-32"
            >
          </div>
          <button
            :disabled="!selectedEmployeeId || !nfcCardId || isRegistering"
            class="px-4 py-2 bg-blue-600 text-white text-sm rounded hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
            @click="registerCard"
          >
            {{ isRegistering ? '登録中...' : '登録' }}
          </button>
        </div>
        <div class="mt-2 flex items-center gap-2 text-xs">
          <span
            class="w-2 h-2 rounded-full"
            :class="nfc.isConnected.value ? 'bg-green-500' : 'bg-red-500'"
          />
          <span class="text-gray-500">{{ nfc.isConnected.value ? 'NFC 接続中' : 'NFC 未接続' }}</span>
        </div>
        <p v-if="cardError" class="text-red-600 text-sm mt-2">{{ cardError }}</p>
      </div>

      <!-- カード一覧 -->
      <div class="bg-white border rounded-lg overflow-hidden">
        <table class="w-full text-sm">
          <thead class="bg-gray-50">
            <tr>
              <th class="text-left px-4 py-2 font-medium text-gray-600">社員名</th>
              <th class="text-left px-4 py-2 font-medium text-gray-600">カードID</th>
              <th class="text-left px-4 py-2 font-medium text-gray-600">ラベル</th>
              <th class="text-left px-4 py-2 font-medium text-gray-600">登録日</th>
              <th class="px-4 py-2"></th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="isLoadingCards">
              <td colspan="5" class="px-4 py-6 text-center text-gray-500">読み込み中...</td>
            </tr>
            <tr v-else-if="cards.length === 0">
              <td colspan="5" class="px-4 py-6 text-center text-gray-500">登録カードなし</td>
            </tr>
            <tr v-for="card in cards" :key="card.id" class="border-t">
              <td class="px-4 py-2">{{ employeeName(card.employee_id) }}</td>
              <td class="px-4 py-2 font-mono text-xs">{{ card.card_id }}</td>
              <td class="px-4 py-2">{{ card.label ?? '-' }}</td>
              <td class="px-4 py-2">{{ new Date(card.created_at).toLocaleDateString('ja-JP') }}</td>
              <td class="px-4 py-2 text-right">
                <button
                  class="text-red-600 hover:text-red-800 text-xs"
                  :disabled="deletingCardId === card.id"
                  @click="removeCard(card.id)"
                >
                  {{ deletingCardId === card.id ? '削除中...' : '削除' }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <!-- 打刻履歴タブ -->
    <template v-if="subTab === 'punches'">
      <div class="flex flex-wrap gap-3 items-end mb-4">
        <div>
          <label class="block text-xs text-gray-500 mb-1">日付</label>
          <input v-model="filterDate" type="date" class="border rounded px-3 py-2 text-sm">
        </div>
        <div>
          <label class="block text-xs text-gray-500 mb-1">社員</label>
          <EmployeeSearchSelect v-model="filterEmployeeId" :employees="employees" />
        </div>
        <button
          class="px-4 py-2 bg-blue-600 text-white text-sm rounded hover:bg-blue-700"
          @click="loadPunches"
        >
          検索
        </button>
        <button
          class="px-4 py-2 bg-gray-200 text-gray-700 text-sm rounded hover:bg-gray-300"
          @click="exportCsv"
        >
          CSV出力
        </button>
      </div>

      <div class="bg-white border rounded-lg overflow-x-auto" data-testid="punch-table-scroll">
        <table class="w-full text-sm">
          <thead class="bg-gray-50">
            <tr>
              <th class="text-left px-4 py-2 font-medium text-gray-600">社員名</th>
              <th class="text-left px-4 py-2 font-medium text-gray-600">打刻日時</th>
              <th class="text-left px-4 py-2 font-medium text-gray-600">区分</th>
              <th class="text-left px-4 py-2 font-medium text-gray-600">カード</th>
              <th class="text-left px-4 py-2 font-medium text-gray-600">デバイス</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="isLoadingPunches">
              <td colspan="5" class="px-4 py-6 text-center text-gray-500">読み込み中...</td>
            </tr>
            <tr v-else-if="historyRows.length === 0">
              <td colspan="5" class="px-4 py-6 text-center text-gray-500">打刻記録なし</td>
            </tr>
            <tr v-for="row in historyRows" :key="row.key" class="border-t">
              <td class="px-4 py-2">{{ row.employeeName }}</td>
              <td class="px-4 py-2 whitespace-nowrap" data-testid="punch-at-cell">
                {{ formatTime(row.at) }}<span
                  v-if="row.timeSource"
                  data-testid="punch-time-source"
                  class="ml-1 text-xs text-gray-400"
                  :title="row.timeSource.title"
                >{{ row.timeSource.label }}</span>
              </td>
              <td class="px-4 py-2 whitespace-nowrap" data-testid="punch-kind-cell">
                <span
                  v-if="row.tenko?.typeLabel"
                  data-testid="punch-tenko-type"
                  class="mr-1 px-2 py-0.5 rounded text-xs font-medium bg-gray-100 text-gray-700"
                >{{ row.tenko.typeLabel }}</span>
                <span
                  class="px-2 py-0.5 rounded text-xs font-medium"
                  :class="row.origin === 'tenko' ? 'bg-blue-100 text-blue-800' : 'bg-gray-100 text-gray-700'"
                >{{ row.origin === 'tenko' ? (row.tenko?.methodLabel ?? '点呼') : '打刻' }}</span>
                <template v-if="row.tenko?.alcohol">
                  <span v-if="row.tenko.alcohol.value" data-testid="punch-alcohol-value" class="ml-1 tabular-nums text-gray-700">{{ row.tenko.alcohol.value }}</span>
                  <span
                    data-testid="punch-alcohol-result"
                    class="ml-1 px-2 py-0.5 rounded text-xs font-medium"
                    :class="row.tenko.alcohol.cls"
                  >{{ row.tenko.alcohol.label }}</span>
                </template>
                <span v-if="row.tenko?.statusLabel" data-testid="punch-tenko-status" class="ml-1 px-2 py-0.5 text-xs" :class="row.tenko.statusCls">{{ row.tenko.statusLabel }}</span>
              </td>
              <td class="px-4 py-2">
                <span
                  v-if="row.cardKind === 'license'"
                  class="px-2 py-0.5 rounded text-xs font-medium bg-green-100 text-green-800"
                >免許</span>
                <span v-else-if="row.cardKind === 'other'" class="text-gray-500">ICカード</span>
                <span v-else-if="row.cardKind === 'manual'" class="px-2 py-0.5 rounded text-xs font-medium bg-amber-100 text-amber-800">手入力</span>
                <span v-else-if="row.cardKind === 'phone'" class="px-2 py-0.5 rounded text-xs font-medium bg-indigo-100 text-indigo-800">携帯</span>
                <span v-else class="text-gray-400">—</span>
              </td>
              <td class="px-4 py-2 text-gray-500" :title="row.deviceName === NO_DEVICE ? undefined : row.deviceName" data-testid="punch-device">{{ deviceLabel(row.deviceName) }}</td>
            </tr>
          </tbody>
        </table>
        <div v-if="punchTotal > punchPerPage" class="px-4 py-2 border-t text-sm text-gray-500 flex gap-2 items-center">
          <button :disabled="punchPage <= 1" class="px-2 py-1 border rounded disabled:opacity-50" @click="punchPage--; loadPunches()">前へ</button>
          <span>{{ punchPage }} / {{ Math.ceil(punchTotal / punchPerPage) }}</span>
          <button :disabled="punchPage * punchPerPage >= punchTotal" class="px-2 py-1 border rounded disabled:opacity-50" @click="punchPage++; loadPunches()">次へ</button>
        </div>
      </div>
    </template>
  </div>
</template>
