<script setup lang="ts">
/**
 * デバイス設定: 携帯の橋渡し (ippoan/hfp-webrtc-bridge の ESP32) をこの端末で使うか、どの携帯を登録するか。
 * 携帯は ESP32 1 台に 15 台まで。履歴は全部の携帯から読み、「着信をすぐ受ける」を選んだ 1 台だけをつないでおく
 */
import { PHONE_MAX, type PhoneBridge } from '~/composables/usePhoneBridgeSerial'
import { listPhoneCalls, setPhoneName } from '~/utils/api'
import type { PhoneCallPhone } from '~/types'
import { phoneReadText } from '~/utils/phone-bridge-frame'

const WRITE_PAGE = 'https://ippoan.github.io/hfp-webrtc-bridge/'

const { enabled, bridges, setEnabled, requestPort, pair, cancelPair, setLive, removePhone, readHistory, checkFirmware } = usePhoneBridgeSerial()

/** 携帯に付けた名前 (着信履歴の表と共通)。読めなければ MAC アドレスで出す */
const names = ref<PhoneCallPhone[]>([])
watch(enabled, (on) => { if (on) void checkFirmware() }, { immediate: true })
onMounted(async () => {
  names.value = await listPhoneCalls(1).then(r => r.phones).catch(() => [])
})
const nameError = ref<string | null>(null)
async function rename(mac: string, value: string) {
  const name = value.trim()
  try {
    await setPhoneName(mac, name)
    names.value = [...names.value.filter(p => p.phone_mac !== mac), ...(name ? [{ phone_mac: mac, name }] : [])]
    nameError.value = null
  }
  catch (e) {
    nameError.value = `携帯の名前を保存できませんでした: ${(e as Error).message}`
  }
}
const phoneName = (mac: string) => names.value.find(p => p.phone_mac === mac)?.name ?? mac

function statusText(b: Readonly<PhoneBridge>): string {
  if (b.isPairing) return '携帯の登録を待っています (携帯の Bluetooth の設定で HFP-Bridge を選び、連絡先と通話履歴を許可する)'
  return b.phones.length ? `登録済みの携帯 ${b.phones.length} 台` : '携帯が登録されていません'
}

/** その携帯の最後の読み取りの結果 */
const resultText = (b: Readonly<PhoneBridge>, mac: string) => b.results[mac] ? phoneReadText(b.results[mac].code, b.results[mac].count) : ''

function onRemove(b: Readonly<PhoneBridge>, mac: string) {
  if (!confirm(`${phoneName(mac)} の登録を消します。着信履歴に残った分は消えません。`)) return
  if (b.liveMac === mac) setLive(b.key, null)
  void removePhone(b.key, mac)
}
</script>

<template>
  <div class="bg-white rounded-xl shadow-sm overflow-hidden" data-testid="phone-bridge-settings">
    <div class="px-4 py-3 bg-gray-50 border-b flex items-center justify-between">
      <div>
        <h3 class="text-sm font-medium text-gray-800">携帯の橋渡し (ESP32)</h3>
        <p class="text-xs text-gray-500">携帯の着信履歴を 5 分おきに読んで残します。携帯は ESP32 1 台に {{ PHONE_MAX }} 台まで登録できます</p>
      </div>
      <button
        v-if="enabled"
        class="shrink-0 px-3 py-1.5 bg-blue-600 text-white rounded-lg text-xs hover:bg-blue-700 transition-colors"
        data-testid="phone-bridge-add"
        @click="requestPort()"
      >
        デバイスを追加
      </button>
    </div>
    <div class="p-4 space-y-2">
      <label class="flex items-center gap-2 text-sm text-gray-800">
        <input
          type="checkbox"
          :checked="enabled"
          data-testid="phone-bridge-enabled"
          @change="setEnabled(($event.target as HTMLInputElement).checked)"
        >
        この端末で使う
      </label>
      <template v-if="enabled">
        <p v-if="nameError" class="text-xs text-red-700" data-testid="phone-bridge-name-error">{{ nameError }}</p>
        <p v-if="bridges.length === 0" class="text-xs text-gray-500" data-testid="phone-bridge-none">ESP32 がつながっていません</p>
        <div v-for="b in bridges" :key="b.key" class="rounded-lg border p-3 space-y-2" data-testid="phone-bridge-row">
          <p v-if="b.isOutdated" class="text-xs text-amber-700" data-testid="phone-bridge-outdated">
            ESP32 のファームが古いため使えません。<a :href="WRITE_PAGE" target="_blank" rel="noopener" class="underline">書き込みページ</a>で更新してください
          </p>
          <template v-else>
            <p v-if="b.version" class="text-xs text-gray-400" data-testid="phone-bridge-version">ファームの版 {{ b.version }}</p>
            <PhoneBridgeFirmwareUpdate :bridge="b" />
            <div class="flex items-center justify-between gap-2">
              <p class="text-xs text-gray-600">{{ statusText(b) }}</p>
              <button
                class="shrink-0 px-2 py-1 text-xs border border-gray-300 rounded hover:bg-gray-50 disabled:opacity-50"
                :disabled="b.callState !== 'idle' || (!b.isPairing && b.phones.length >= PHONE_MAX)"
                data-testid="phone-bridge-pair"
                @click="b.isPairing ? cancelPair(b.key) : pair(b.key)"
              >
                {{ b.isPairing ? '登録をやめる' : '携帯を追加' }}
              </button>
            </div>
            <div v-for="mac in b.phones" :key="mac" class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-700" data-testid="phone-bridge-phone">
              <label class="flex-1 min-w-40">
                <input
                  :value="names.find(p => p.phone_mac === mac)?.name ?? ''"
                  maxlength="100"
                  placeholder="名前 (例: 本社の携帯)"
                  aria-label="携帯の名前"
                  class="w-full rounded border px-2 py-1"
                  data-testid="phone-bridge-name"
                  @change="rename(mac, ($event.target as HTMLInputElement).value)"
                >
                <span class="font-mono text-gray-400">{{ mac }}</span>
              </label>
              <label class="flex items-center gap-1">
                <input type="checkbox" :checked="b.liveMac === mac" data-testid="phone-bridge-live" @change="setLive(b.key, ($event.target as HTMLInputElement).checked ? mac : null)">
                着信をすぐ受ける{{ b.liveMac === mac ? (b.isPhoneConnected ? ' (つながっています)' : ' (つないでいます)') : '' }}
              </label>
              <button class="px-2 py-1 rounded border border-blue-600 text-blue-700 hover:bg-blue-50 disabled:opacity-50" :disabled="b.isReading || b.callState !== 'idle'" data-testid="phone-bridge-read" @click="readHistory(b.key, mac)">{{ b.isReading ? '取得中…' : '取得' }}</button>
              <button class="px-2 py-1 rounded border border-red-200 text-red-600 hover:bg-red-50" data-testid="phone-bridge-remove" @click="onRemove(b, mac)">削除</button>
              <p v-if="resultText(b, mac)" class="w-full text-gray-500" data-testid="phone-bridge-result">{{ resultText(b, mac) }}</p>
            </div>
            <p v-if="b.phones.length" class="text-xs text-gray-400">「着信をすぐ受ける」は ESP32 1 台につき 1 台だけ。鳴った時に知らせ、席から出られます</p>
          </template>
        </div>
      </template>
    </div>
  </div>
</template>
