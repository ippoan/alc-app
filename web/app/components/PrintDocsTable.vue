<script setup lang="ts">
/**
 * 通常点呼の画面の「日報・ETC の印刷」の表 (Refs ippoan/alc-app#1191)。
 *
 * この端末 (キオスクの鍵の端末 ID) が所属する点呼の営業所の車両のうち、直近 N 時間 (1〜48 時間から選ぶ。
 * 選んだ値はこの端末に覚える) に読み取った運行を「車両番号 | 日報 | ETC」で並べ、ボタンで印刷する。
 * 営業所の車両は measurements の `device-vehicles` (手で選んだ所属 → 無ければ車検証の組) で引く。PDF はサーバーから取り、拠点カメラ拡張 (alc-cam) 経由で
 * この端末のプリンターへ送る。
 *
 * - 端末 ID が無い・営業所の車両が 0 台 (所属していないも含む)・読めない → 表ごと出さない
 * - 一覧は 3 分ごとに読み直す。表に無い種類のボタンは出さない
 *
 * 自動印刷 (端末の設定の `auto`。読み込みのたび (最初の読み込みを含む) に端末の設定を読む):
 * - 一覧のうち、読取から {@link AUTO_PRINT_WITHIN_MS} 以内で、まだ刷っていない (運行, 種類) を読取の古い順に 1 件ずつ刷る
 *   (画面を閉じていた間の分も、開いたときに刷る)
 * - 刷った・諦めたものは localStorage に覚え (2 日)、画面の読み込み直し・期間の切り替えでも二重に刷らない。
 *   二重印刷を防ぐのはこの覚えだけ。失敗は 1 回だけ次の読み直しで刷り直し、それも失敗したら覚えて止め、
 *   機器故障の記録 (`printer_error`。通知メールの「機器故障」の宛先へ届く) に止まった段と宛先を残す
 */
import { getDeviceVehicles, listRecentPrintDocs, getDevicePrinter } from '~/utils/api'
import {
  AUTO_PRINT_WITHIN_MS, filterPrintDocs, loadAutoPrinted, normalizeRegistrationNumber, parseRangeHours, printDocKey, PRINT_DOC_LABELS,
  PRINT_DOCS_RANGE_HOURS, PRINT_DOCS_RANGE_KEY, PRINT_STAGE_LABELS, printOutcomeText, printSentDetail, rememberAutoPrinted,
  type PrintDoc, type PrintDocKind,
} from '~/utils/print-docs'
import { attemptPrintDoc, sendPrintDoc } from '~/utils/print-send'
import { reportFailure } from '~/utils/equipment-failure-report'
import { lastDeviceId } from '~/utils/token-selection'

/** 一覧を読み直す間隔 */
const RELOAD_MS = 3 * 60_000
const KINDS: PrintDocKind[] = ['daily', 'etc']

/** 営業所の車両の登録番号 (揃えた形)。null = 表を出さない */
const registrations = ref<Set<string> | null>(null)
const docs = ref<PrintDoc[]>([])
/** 表示の期間 (時間) */
const rangeHours = ref(parseRangeHours(localStorage.getItem(PRINT_DOCS_RANGE_KEY)))
const loadError = ref('')
/** 送信中のボタン (`<unko_no>/<kind>`)。自動印刷の間は {@link AUTO_BUSY} か刷っている書類 */
const sending = ref<string | null>(null)
/** 自動印刷が端末の設定を読んでいる間 (ボタンを止める) */
const AUTO_BUSY = 'auto'
/** 運行ごとの結果の 1 行 */
const results = reactive<Record<string, { ok: boolean, text: string }>>({})
let timer: ReturnType<typeof setInterval> | null = null
let alive = true
/** 最後に出した読み込みの番号 (期間を変えた直後に古い応答で上書きしない) */
let loadSeq = 0
/** 自動印刷で 1 回失敗した鍵 (次の読み直しで 1 回だけ刷り直す) */
const retryOnce = new Set<string>()

async function loadDocs() {
  const seq = ++loadSeq
  try {
    const list = await listRecentPrintDocs(rangeHours.value * 60)
    if (!alive || seq !== loadSeq) return
    docs.value = filterPrintDocs(list, registrations.value!)
    loadError.value = ''
  }
  catch {
    if (alive && seq === loadSeq) loadError.value = '一覧を取得できませんでした'
    return
  }
  await autoPrint(seq)
}

/** まだ刷っていない新しい書類を自動で刷る (端末の設定が auto のときだけ) */
async function autoPrint(seq: number) {
  const current = docs.value
  // 手で刷っている・前の自動印刷が続いている: 次の読み直しで拾う
  if (sending.value !== null) return
  sending.value = AUTO_BUSY
  try {
    const target = await getDevicePrinter().catch(() => null)
    if (!target || !alive || seq !== loadSeq) return
    // プリンターが未設定なら刷らない (刷り直しの回数も使わない)
    if (!target.auto || !target.printer) {
      retryOnce.clear()
      return
    }
    const printed = loadAutoPrinted()
    const now = Date.now()
    const jobs = [...current]
      .sort((a, b) => Date.parse(a.read_at) - Date.parse(b.read_at))
      .flatMap(d => d.kinds.map(kind => ({ d, kind, key: printDocKey(d.unko_no, kind) })))
      .filter(j => !printed[j.key] && now - Date.parse(j.d.read_at) <= AUTO_PRINT_WITHIN_MS)
    for (const { d, kind, key } of jobs) {
      if (!alive) return
      sending.value = key
      const { target: to, outcome } = await attemptPrintDoc(async () => target, d, kind)
      sending.value = AUTO_BUSY
      results[d.unko_no] = outcome.ok
        ? { ok: true, text: `自動で印刷しました${printSentDetail(to, outcome.format)}` }
        : { ok: false, text: printOutcomeText(to, outcome) }
      if (outcome.ok || retryOnce.has(key)) {
        retryOnce.delete(key)
        rememberAutoPrinted(key)
        // 刷り直しても失敗して止めた: 機器故障として残す (同じ失敗は同じ文言 = 運行・時刻・生の理由を入れない)
        if (!outcome.ok) {
          reportFailure({ type: 'printer_error', description: `自動印刷に失敗しました (${PRINT_STAGE_LABELS[outcome.stage]})`, device: `プリンター ${target.printer}` })
        }
      }
      else {
        retryOnce.add(key)
      }
    }
  }
  finally {
    sending.value = null
  }
}

async function init() {
  const deviceId = lastDeviceId('kiosk')
  if (!deviceId) return
  try {
    const regs = new Set((await getDeviceVehicles()).map(normalizeRegistrationNumber).filter(Boolean))
    if (!alive || regs.size === 0) return
    registrations.value = regs
  }
  catch {
    return
  }
  await loadDocs()
  if (alive) timer = setInterval(loadDocs, RELOAD_MS)
}

function changeRange(event: Event) {
  rangeHours.value = parseRangeHours((event.target as HTMLSelectElement).value)
  localStorage.setItem(PRINT_DOCS_RANGE_KEY, String(rangeHours.value))
  loadDocs()
}

async function print(doc: PrintDoc, kind: PrintDocKind) {
  sending.value = printDocKey(doc.unko_no, kind)
  results[doc.unko_no] = await sendPrintDoc(getDevicePrinter, doc, kind)
  sending.value = null
}

onMounted(init)
onUnmounted(() => {
  alive = false
  if (timer) clearInterval(timer)
})
</script>

<template>
  <div v-if="registrations" class="bg-white rounded-2xl shadow-sm border overflow-hidden" data-testid="print-docs">
    <div class="px-4 py-3 bg-gray-50 border-b flex items-center justify-between gap-2">
      <h2 class="text-sm font-medium text-gray-600">日報・ETC の印刷</h2>
      <label class="text-sm text-gray-600 flex items-center gap-1">
        直近
        <select class="border rounded px-1 py-0.5 bg-white" :value="rangeHours" data-testid="print-docs-range" @change="changeRange">
          <option v-for="h in PRINT_DOCS_RANGE_HOURS" :key="h" :value="h">{{ h }} 時間</option>
        </select>
      </label>
    </div>
    <p v-if="loadError" class="px-4 py-2 text-sm text-red-600" data-testid="print-docs-error">{{ loadError }}</p>
    <p v-else-if="docs.length === 0" class="px-4 py-3 text-sm text-gray-500" data-testid="print-docs-empty">直近 {{ rangeHours }} 時間の運行はありません</p>
    <table v-if="docs.length" class="w-full text-sm">
      <thead class="text-left text-gray-500">
        <tr>
          <th class="px-4 py-2 font-medium">車両番号</th>
          <th v-for="k in KINDS" :key="k" class="px-2 py-2 font-medium">{{ PRINT_DOC_LABELS[k] }}</th>
        </tr>
      </thead>
      <tbody>
        <template v-for="d in docs" :key="d.unko_no">
          <tr class="border-t" data-testid="print-docs-row">
            <td class="px-4 py-2" data-testid="print-docs-vehicle">{{ d.registration_number }}</td>
            <td v-for="k in KINDS" :key="k" class="px-2 py-2">
              <button
                v-if="d.kinds.includes(k)"
                type="button"
                class="px-3 py-1 rounded bg-blue-600 text-white disabled:opacity-50"
                :disabled="sending !== null"
                :data-testid="`print-docs-${k}`"
                @click="print(d, k)"
              >
                {{ sending === `${d.unko_no}/${k}` ? '送信中…' : PRINT_DOC_LABELS[k] }}
              </button>
            </td>
          </tr>
          <tr v-if="results[d.unko_no]">
            <td
              colspan="3"
              class="px-4 pb-2 text-xs"
              :class="results[d.unko_no]!.ok ? 'text-green-700' : 'text-red-600'"
              data-testid="print-docs-result"
            >
              {{ results[d.unko_no]!.text }}
            </td>
          </tr>
        </template>
      </tbody>
    </table>
  </div>
</template>
