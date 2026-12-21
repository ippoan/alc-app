<script setup lang="ts">
/**
 * 管理画面「プリンター」(Refs ippoan/alc-app#1191): 点呼端末 (用途 kiosk の機体の鍵) ごとに、
 * 通常点呼の画面の「日報」「ETC」ボタンで印刷するプリンターの IP アドレスを入れる。
 * 宛先の規則は auth-worker と同じ (`normalizePrinterAddress`)。保存前に画面でも弾き、サーバーの 400 も出す。
 *
 * テスト印刷: 取得済みの運行 (営業所で絞らず全車両・直近 7 日) から書類を 1 つ選び、行の「テスト印刷」で
 * その端末の**保存済み**の設定 (宛先・片面両面・縮小・送り方) のまま、**いま開いている PC の**拠点カメラ拡張へ送る。
 * 送り方は通常点呼の表と同じ (`sendPrintDoc`)。一覧と PDF は管理者の JWT で読む。
 * 結果 (失敗は止まった段・生の理由・宛先) は直近 {@link TEST_HISTORY_MAX} 件を画面に残す。
 *
 * 「拠点 PC で刷る」: 同じ書類を、その端末 (拠点の PC のキオスクの画面) に命令 (`print_doc`) で刷らせる
 * (`utils/remote-print.ts`)。結果は履歴に「遠隔」と付けて出す。管理者の命令を受けられる版より古い画面・版の分からない端末
 * (「端末のファーム」の一覧の画面の版で見る。画面の更新と同じ gate) は押させない
 */
import { apiErrorCode, listDevicePrinters, listFirmwareDevices, listRecentPrintDocs, saveDevicePrinter, type DevicePrinter } from '~/utils/api'
import { formatJst } from '~/utils/cam-clips'
import { KIOSK_OP_MIN_VERSION, KIOSK_PAGE_UPDATE_OP, kioskVersionAtLeast } from '~/utils/kiosk-remote'
import { runRemotePrint } from '~/utils/remote-print'
import {
  INVALID_PRINTER_MESSAGE, LPR_NOTE, normalizePrinterAddress, PRINT_DOC_LABELS, PRINTER_PROTOCOL_LABELS, PRINTER_PROTOCOLS, PRINTER_SIDES, PRINTER_SIDES_LABELS,
  type PrintDoc, type PrintDocKind, type PrinterProtocol, type PrinterSides,
} from '~/utils/print-docs'
import { sendPrintDoc } from '~/utils/print-send'

/** テスト印刷の書類を探す期間 (分)。7 日 */
const TEST_DOCS_MINUTES = 10_080
/** 上の期間を受け付けない (400) 版のサーバーで読み直す期間 (分)。2 日 */
const TEST_DOCS_FALLBACK_MINUTES = 2_880
/** 画面に残すテスト印刷の結果の件数 */
const TEST_HISTORY_MAX = 5

const devices = ref<DevicePrinter[]>([])
/** 入力欄の文字 (端末 ID → 文字) */
const inputs = reactive<Record<string, string>>({})
/** 片面・両面の選択 (端末 ID → 値) */
const sidesInputs = reactive<Record<string, PrinterSides>>({})
/** 用紙に合わせて縮小する (端末 ID → 値) */
const fitInputs = reactive<Record<string, boolean>>({})
/** 自動印刷 (端末 ID → 値) */
const autoInputs = reactive<Record<string, boolean>>({})
/** 送り方 (端末 ID → 値) */
const protocolInputs = reactive<Record<string, PrinterProtocol>>({})
const rowMessage = reactive<Record<string, { ok: boolean, text: string }>>({})
const saving = ref<string | null>(null)
const loading = ref(false)
const loadError = ref('')

/** テスト印刷に選べる運行 (新しい順) */
const testDocs = ref<PrintDoc[]>([])
/** 選んだ運行 (unko_no) と書類の種類。既定はいちばん新しい運行 */
const testUnkoNo = ref('')
const testKind = ref<PrintDocKind>('daily')
const testDocsError = ref('')
/** テスト印刷を送っている行 (端末 ID) */
const testing = ref<string | null>(null)
/** テスト印刷の結果 (新しい順) */
const testHistory = ref<Array<{ id: number, at: string, device: string, doc: string, ok: boolean, text: string }>>([])
let testSeq = 0

const testDoc = computed(() => testDocs.value.find(d => d.unko_no === testUnkoNo.value) ?? null)

/** 書類の選択肢の文言: 車両 (登録番号、無ければ車両名) と読取日時 */
function testDocLabel(d: PrintDoc): string {
  return `${d.registration_number ?? d.vehicle_name} ${formatJst(d.read_at)}`
}

/** 運行を選び直したら、その運行に無い種類は在る方へ寄せる */
function pickTestDoc(unkoNo: string) {
  testUnkoNo.value = unkoNo
  const kinds = testDoc.value?.kinds ?? []
  if (!kinds.includes(testKind.value) && kinds.length) testKind.value = kinds[0]!
}

async function loadTestDocs() {
  testDocsError.value = ''
  try {
    let list: PrintDoc[]
    try {
      list = await listRecentPrintDocs(TEST_DOCS_MINUTES, 'admin')
    }
    catch (e) {
      if ((e as { status?: number }).status !== 400) throw e
      list = await listRecentPrintDocs(TEST_DOCS_FALLBACK_MINUTES, 'admin')
    }
    testDocs.value = list
    pickTestDoc(list.some(d => d.unko_no === testUnkoNo.value) ? testUnkoNo.value : (list[0]?.unko_no ?? ''))
  }
  catch (e) {
    testDocsError.value = `印刷する書類の一覧を取得できませんでした: ${(e as Error).message}`
  }
}

/** 端末の画面の版 (「端末のファーム」の一覧。recorder の id `alarm-<指紋>` → 版)。読めなければ空 */
const pageVersions = ref<Record<string, string>>({})

async function loadPageVersions() {
  try {
    const { devices: list } = await listFirmwareDevices()
    pageVersions.value = Object.fromEntries(list.filter(f => f.app_version).map(f => [f.device_id, f.app_version!]))
  }
  catch {
    pageVersions.value = {}
  }
}

/** 拠点の端末の画面の版 (鍵の端末 ID `alarm:<指紋>` → recorder の id `alarm-<指紋>`)。分からなければ null */
function pageVersionOf(d: DevicePrinter): string | null {
  return pageVersions.value[d.device_id.replace(/^alarm:/, 'alarm-')] ?? null
}

/** 拠点の端末の画面が、管理者の命令を受けられる版か */
function remoteReady(d: DevicePrinter): boolean {
  return kioskVersionAtLeast(pageVersionOf(d), KIOSK_OP_MIN_VERSION[KIOSK_PAGE_UPDATE_OP])
}

function remoteTitle(d: DevicePrinter): string | undefined {
  if (!d.printer) return 'プリンターを保存すると押せます'
  if (!remoteReady(d)) return `拠点の端末の画面が古いか、開いていません (画面 ${pageVersionOf(d) ?? '不明'})`
  return undefined
}

/** `here` = この PC の拡張で刷る / `remote` = 拠点の端末に刷らせる */
async function testPrint(d: DevicePrinter, where: 'here' | 'remote') {
  const doc = testDoc.value!
  testing.value = `${where}:${d.device_id}`
  const kind = testKind.value
  const target = { printer: d.printer, sides: d.sides, fit: d.fit, protocol: d.protocol }
  const { ok, text } = where === 'remote'
    ? await runRemotePrint(d.device_id, doc, kind)
    : await sendPrintDoc(async () => target, doc, kind, 'admin')
  const label = `${where === 'remote' ? '遠隔 ' : ''}${testDocLabel(doc)} ${PRINT_DOC_LABELS[kind]}`
  testHistory.value = [
    { id: ++testSeq, at: formatJst(new Date().toISOString()).slice(11), device: deviceName(d), doc: label, ok, text },
    ...testHistory.value,
  ].slice(0, TEST_HISTORY_MAX)
  testing.value = null
}

function reload() {
  load()
  loadTestDocs()
  loadPageVersions()
}

/** 同じ名前の機体を見分けられるよう、鍵の指紋の頭 8 桁を添える (点呼の営業所の画面と同じ) */
function deviceName(d: DevicePrinter): string {
  return `${d.label || '名前の無い機体'} ${d.device_id.slice(6, 14)}`
}

async function load() {
  loading.value = true
  loadError.value = ''
  try {
    devices.value = await listDevicePrinters()
    for (const d of devices.value) {
      inputs[d.device_id] = d.printer ?? ''
      sidesInputs[d.device_id] = d.sides
      fitInputs[d.device_id] = d.fit
      autoInputs[d.device_id] = d.auto
      protocolInputs[d.device_id] = d.protocol
    }
  }
  catch (e) {
    loadError.value = `端末の一覧を取得できませんでした: ${(e as Error).message}`
  }
  loading.value = false
}

async function save(d: DevicePrinter) {
  const text = (inputs[d.device_id] ?? '').trim()
  const printer = text ? normalizePrinterAddress(text) : null
  if (text && !printer) {
    rowMessage[d.device_id] = { ok: false, text: INVALID_PRINTER_MESSAGE }
    return
  }
  saving.value = d.device_id
  try {
    const sides = sidesInputs[d.device_id]!
    const fit = fitInputs[d.device_id]!
    const auto = autoInputs[d.device_id]!
    const protocol = protocolInputs[d.device_id]!
    await saveDevicePrinter(d.device_id, printer, sides, fit, auto, protocol)
    d.printer = printer
    d.sides = sides
    d.fit = fit
    d.auto = auto
    d.protocol = protocol
    inputs[d.device_id] = printer ?? ''
    rowMessage[d.device_id] = { ok: true, text: printer ? '保存しました' : 'プリンターを外しました' }
  }
  catch (e) {
    rowMessage[d.device_id] = {
      ok: false,
      text: apiErrorCode(e) === 'invalid_printer' ? INVALID_PRINTER_MESSAGE : `保存できませんでした: ${(e as Error).message}`,
    }
  }
  saving.value = null
}

onMounted(reload)
</script>

<template>
  <div class="space-y-4" data-testid="device-printers">
    <div class="flex flex-wrap items-center gap-3">
      <h2 class="text-lg font-bold text-gray-800">プリンター</h2>
      <button class="text-sm text-blue-600 hover:underline" data-testid="device-printers-reload" @click="reload">再読み込み</button>
    </div>
    <p class="text-sm text-gray-600">
      通常点呼の画面の「日報」「ETC」ボタンで印刷するプリンターを、点呼端末ごとに入れます。
      プリンターの IP アドレス (例: 192.168.1.20)・片面・両面・用紙に合わせて縮小するか・自動で印刷するか・送り方を選んで「保存」を押してください。IP アドレスを空にして保存すると外れます。
    </p>

    <p v-if="loadError" class="text-sm text-red-600" role="alert" data-testid="device-printers-error">{{ loadError }}</p>
    <p v-else-if="loading && !devices.length" class="text-sm text-gray-500" data-testid="device-printers-loading">読み込み中…</p>
    <p v-else-if="!devices.length" class="text-sm text-gray-500" data-testid="device-printers-empty">点呼端末がありません。</p>

    <div class="space-y-1 text-sm" data-testid="device-printers-test">
      <div class="flex flex-wrap items-center gap-2">
        <span class="text-gray-700">テスト印刷する書類</span>
        <select
          class="border rounded px-2 py-1"
          :value="testUnkoNo"
          :disabled="!testDocs.length"
          data-testid="device-printers-test-doc"
          @change="pickTestDoc(($event.target as HTMLSelectElement).value)"
        >
          <option v-if="!testDocs.length" value="">直近 7 日の運行がありません</option>
          <option v-for="doc in testDocs" :key="doc.unko_no" :value="doc.unko_no">{{ testDocLabel(doc) }}</option>
        </select>
        <select v-model="testKind" class="border rounded px-2 py-1" :disabled="!testDoc" data-testid="device-printers-test-kind">
          <option v-for="k in testDoc?.kinds ?? []" :key="k" :value="k">{{ PRINT_DOC_LABELS[k] }}</option>
        </select>
      </div>
      <p class="text-gray-600">「この PC で刷る」は、この PC と同じネットワークのプリンターにだけ届きます。離れた拠点のプリンターは「拠点 PC で刷る」で、その拠点の端末の画面から刷ります。</p>
      <p v-if="testDocsError" class="text-red-600" data-testid="device-printers-test-error">{{ testDocsError }}</p>
      <ul v-if="testHistory.length" class="text-xs space-y-0.5" data-testid="device-printers-test-history">
        <li
          v-for="h in testHistory"
          :key="h.id"
          class="break-all"
          :class="h.ok ? 'text-green-700' : 'text-red-600'"
          data-testid="device-printers-test-result"
        >
          {{ h.at }} {{ h.device }} / {{ h.doc }} — {{ h.text }}
        </li>
      </ul>
    </div>

    <div v-if="devices.length" class="overflow-x-auto">
      <table class="min-w-full text-sm border">
        <thead class="bg-gray-100 text-left">
          <tr>
            <th class="px-2 py-1">端末</th>
            <th class="px-2 py-1">プリンターの IP アドレス</th>
            <th class="px-2 py-1">片面・両面</th>
            <th class="px-2 py-1">用紙に合わせて縮小</th>
            <th class="px-2 py-1" title="通常点呼の画面で、新しく読み取った運行を自動で印刷します">自動印刷</th>
            <th class="px-2 py-1">送り方</th>
            <th class="px-2 py-1" />
          </tr>
        </thead>
        <tbody>
          <tr v-for="d in devices" :key="d.device_id" class="border-t align-top" data-testid="device-printers-row">
            <td class="px-2 py-1" :title="d.device_id" data-testid="device-printers-name">{{ deviceName(d) }}</td>
            <td class="px-2 py-1">
              <input
                v-model="inputs[d.device_id]"
                type="text"
                inputmode="decimal"
                placeholder="192.168.1.20"
                class="border rounded px-2 py-1 w-44"
                data-testid="device-printers-input"
                @keydown.enter="save(d)"
              >
              <p
                v-if="rowMessage[d.device_id]"
                class="text-xs mt-1"
                :class="rowMessage[d.device_id]!.ok ? 'text-green-700' : 'text-red-600'"
                data-testid="device-printers-message"
              >
                {{ rowMessage[d.device_id]!.text }}
              </p>
            </td>
            <td class="px-2 py-1">
              <select v-model="sidesInputs[d.device_id]" class="border rounded px-2 py-1" data-testid="device-printers-sides">
                <option v-for="s in PRINTER_SIDES" :key="s" :value="s">{{ PRINTER_SIDES_LABELS[s] }}</option>
              </select>
            </td>
            <td class="px-2 py-1">
              <label class="inline-flex items-center gap-1">
                <input v-model="fitInputs[d.device_id]" type="checkbox" data-testid="device-printers-fit">
                縮小する
              </label>
            </td>
            <td class="px-2 py-1">
              <label class="inline-flex items-center gap-1">
                <input v-model="autoInputs[d.device_id]" type="checkbox" data-testid="device-printers-auto">
                自動で印刷
              </label>
            </td>
            <td class="px-2 py-1">
              <select v-model="protocolInputs[d.device_id]" class="border rounded px-2 py-1" data-testid="device-printers-protocol">
                <option v-for="p in PRINTER_PROTOCOLS" :key="p" :value="p">{{ PRINTER_PROTOCOL_LABELS[p] }}</option>
              </select>
              <p v-if="protocolInputs[d.device_id] === 'lpr'" class="text-xs mt-1 text-gray-600" data-testid="device-printers-lpr-note">{{ LPR_NOTE }}</p>
            </td>
            <td class="px-2 py-1">
              <button
                class="px-3 py-1 rounded bg-blue-600 text-white disabled:opacity-50"
                :disabled="saving !== null"
                data-testid="device-printers-save"
                @click="save(d)"
              >
                保存
              </button>
              <button
                class="ml-2 px-3 py-1 rounded border border-blue-600 text-blue-700 disabled:opacity-50"
                :disabled="!d.printer || !testDoc || testing !== null"
                :title="d.printer ? undefined : 'プリンターを保存すると押せます'"
                data-testid="device-printers-test-print"
                @click="testPrint(d, 'here')"
              >
                {{ testing === `here:${d.device_id}` ? '送信中…' : 'この PC で刷る' }}
              </button>
              <button
                class="ml-2 px-3 py-1 rounded border border-blue-600 text-blue-700 disabled:opacity-50"
                :disabled="!d.printer || !testDoc || testing !== null || !remoteReady(d)"
                :title="remoteTitle(d)"
                data-testid="device-printers-remote-print"
                @click="testPrint(d, 'remote')"
              >
                {{ testing === `remote:${d.device_id}` ? '拠点で印刷中…' : '拠点 PC で刷る' }}
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>
