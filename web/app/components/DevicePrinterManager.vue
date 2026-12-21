<script setup lang="ts">
/**
 * 管理画面「プリンター」(Refs ippoan/alc-app#1191): 点呼端末 (用途 kiosk の機体の鍵) ごとに、
 * 通常点呼の画面の「日報」「ETC」ボタンで印刷するプリンターの IP アドレスを入れる。
 * 宛先の規則は auth-worker と同じ (`normalizePrinterAddress`)。保存前に画面でも弾き、サーバーの 400 も出す
 */
import { apiErrorCode, listDevicePrinters, saveDevicePrinter, type DevicePrinter } from '~/utils/api'
import { INVALID_PRINTER_MESSAGE, normalizePrinterAddress, PRINTER_SIDES, PRINTER_SIDES_LABELS, type PrinterSides } from '~/utils/print-docs'

const devices = ref<DevicePrinter[]>([])
/** 入力欄の文字 (端末 ID → 文字) */
const inputs = reactive<Record<string, string>>({})
/** 片面・両面の選択 (端末 ID → 値) */
const sidesInputs = reactive<Record<string, PrinterSides>>({})
/** 用紙に合わせて縮小する (端末 ID → 値) */
const fitInputs = reactive<Record<string, boolean>>({})
const rowMessage = reactive<Record<string, { ok: boolean, text: string }>>({})
const saving = ref<string | null>(null)
const loading = ref(false)
const loadError = ref('')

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
    await saveDevicePrinter(d.device_id, printer, sides, fit)
    d.printer = printer
    d.sides = sides
    d.fit = fit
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

onMounted(load)
</script>

<template>
  <div class="space-y-4" data-testid="device-printers">
    <div class="flex flex-wrap items-center gap-3">
      <h2 class="text-lg font-bold text-gray-800">プリンター</h2>
      <button class="text-sm text-blue-600 hover:underline" data-testid="device-printers-reload" @click="load">再読み込み</button>
    </div>
    <p class="text-sm text-gray-600">
      通常点呼の画面の「日報」「ETC」ボタンで印刷するプリンターを、点呼端末ごとに入れます。
      プリンターの IP アドレス (例: 192.168.1.20)・片面・両面・用紙に合わせて縮小するかを選んで「保存」を押してください。IP アドレスを空にして保存すると外れます。
    </p>

    <p v-if="loadError" class="text-sm text-red-600" role="alert" data-testid="device-printers-error">{{ loadError }}</p>
    <p v-else-if="loading && !devices.length" class="text-sm text-gray-500" data-testid="device-printers-loading">読み込み中…</p>
    <p v-else-if="!devices.length" class="text-sm text-gray-500" data-testid="device-printers-empty">点呼端末がありません。</p>

    <div v-if="devices.length" class="overflow-x-auto">
      <table class="min-w-full text-sm border">
        <thead class="bg-gray-100 text-left">
          <tr>
            <th class="px-2 py-1">端末</th>
            <th class="px-2 py-1">プリンターの IP アドレス</th>
            <th class="px-2 py-1">片面・両面</th>
            <th class="px-2 py-1">用紙に合わせて縮小</th>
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
              <button
                class="px-3 py-1 rounded bg-blue-600 text-white disabled:opacity-50"
                :disabled="saving !== null"
                data-testid="device-printers-save"
                @click="save(d)"
              >
                保存
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>
