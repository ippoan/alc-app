<script setup lang="ts">
/**
 * 通常点呼の画面の「日報・ETC の印刷」の表 (Refs ippoan/alc-app#1191)。
 *
 * この端末 (キオスクの鍵の端末 ID) が所属する点呼の営業所の車両のうち、直近 1 時間に読み取った運行を
 * 「車両番号 | 日報 | ETC」で並べ、ボタンで印刷する。PDF はサーバーから取り、拠点カメラ拡張 (alc-cam) 経由で
 * この端末のプリンターへ送る。
 *
 * - 端末がどの営業所にも所属していない・営業所の車両が 0 台・営業所が読めない → 表ごと出さない
 * - 一覧は 3 分ごとに読み直す。表に無い種類のボタンは出さない
 */
import { getTenkoOffices, listRecentPrintDocs, fetchPrintDocPdf, getDevicePrinter, bytesToBase64 } from '~/utils/api'
import { extensionSendMessage, requestExtension } from '~/utils/alc-cam-extension'
import {
  filterPrintDocs, officeRegistrationNumbers, PRINT_DOC_JOB_NAMES, PRINT_DOC_LABELS, PRINT_MESSAGES, printReplyMessage,
  type PrintDoc, type PrintDocKind,
} from '~/utils/print-docs'
import { lastDeviceId } from '~/utils/token-selection'

/** 一覧を読み直す間隔 */
const RELOAD_MS = 3 * 60_000
/** 拡張の返事を待つ上限 (PDF をプリンターへ送り終えるまで) */
const PRINT_REPLY_TIMEOUT_MS = 60_000
const KINDS: PrintDocKind[] = ['daily', 'etc']

/** 営業所の車両の登録番号 (揃えた形)。null = 表を出さない */
const registrations = ref<Set<string> | null>(null)
const docs = ref<PrintDoc[]>([])
const loadError = ref('')
/** 送信中のボタン (`<unko_no>/<kind>`) */
const sending = ref<string | null>(null)
/** 運行ごとの結果の 1 行 */
const results = reactive<Record<string, { ok: boolean, text: string }>>({})
let timer: ReturnType<typeof setInterval> | null = null
let alive = true

async function loadDocs() {
  try {
    const list = await listRecentPrintDocs(60)
    if (!alive) return
    docs.value = filterPrintDocs(list, registrations.value!)
    loadError.value = ''
  }
  catch {
    if (alive) loadError.value = '一覧を取得できませんでした'
  }
}

async function init() {
  const deviceId = lastDeviceId('kiosk')
  if (!deviceId) return
  try {
    const regs = officeRegistrationNumbers(await getTenkoOffices('default'), deviceId)
    if (!alive || regs.size === 0) return
    registrations.value = regs
  }
  catch {
    return
  }
  await loadDocs()
  if (alive) timer = setInterval(loadDocs, RELOAD_MS)
}

async function print(doc: PrintDoc, kind: PrintDocKind) {
  sending.value = `${doc.unko_no}/${kind}`
  results[doc.unko_no] = await sendPrint(doc, kind)
  sending.value = null
}

async function sendPrint(doc: PrintDoc, kind: PrintDocKind): Promise<{ ok: boolean, text: string }> {
  try {
    const { printer, sides } = await getDevicePrinter()
    if (!printer) return { ok: false, text: PRINT_MESSAGES.noPrinter }
    if (!extensionSendMessage()) return { ok: false, text: PRINT_MESSAGES.extensionOld }
    const pdf = await fetchPrintDocPdf(doc.unko_no, kind)
    const reply = await requestExtension({
      type: 'print_pdf',
      printer,
      sides,
      pdf_base64: bytesToBase64(pdf),
      job_name: `${PRINT_DOC_JOB_NAMES[kind]} ${doc.registration_number}`,
    }, PRINT_REPLY_TIMEOUT_MS)
    const { ok, message } = printReplyMessage(reply)
    return { ok, text: message }
  }
  catch (e) {
    return { ok: false, text: `印刷できませんでした: ${(e as Error).message}` }
  }
}

onMounted(init)
onUnmounted(() => {
  alive = false
  if (timer) clearInterval(timer)
})
</script>

<template>
  <div v-if="registrations" class="bg-white rounded-2xl shadow-sm border overflow-hidden" data-testid="print-docs">
    <div class="px-4 py-3 bg-gray-50 border-b">
      <h2 class="text-sm font-medium text-gray-600">日報・ETC の印刷 (直近 1 時間)</h2>
    </div>
    <p v-if="loadError" class="px-4 py-2 text-sm text-red-600" data-testid="print-docs-error">{{ loadError }}</p>
    <p v-else-if="docs.length === 0" class="px-4 py-3 text-sm text-gray-500" data-testid="print-docs-empty">直近 1 時間の運行はありません</p>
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
