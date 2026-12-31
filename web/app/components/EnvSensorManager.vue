<script setup lang="ts">
/**
 * 管理画面「環境センサー」: 端末の最新の値と、遠隔での Wi-Fi の入れ替え。
 *
 * 端末をこの PC に USB でつなぐのもここ。つなぐとその端末の Wi-Fi の入力が開き、送るとその場で渡る。
 * 離れた端末には、いまの Wi-Fi につながっていれば 1 分以内に、いなければ USB でつないだ拠点の PC から渡る。
 * 端末は送信できたときだけ切り替え、だめなら元の Wi-Fi に戻る
 */
import type { EnvSensorDevice } from '~/types/env-sensor'
import { listEnvSensors, setEnvSensorWifi } from '~/utils/api'

const REFRESH_MS = 30_000
const STATE_TEXT = {
  pending: '端末に渡すのを待っています',
  ok: '切り替わりました',
  failed: 'つながらなかったので、元の Wi-Fi に戻りました',
  expired: '7 日のあいだ渡せなかったので取り消しました',
} as const

const { mac, reported, sendWifi } = useEnvSensorSerial()
const devices = ref<EnvSensorDevice[] | null>(null)
const error = ref<string | null>(null)
/** Wi-Fi を入れている端末の id */
const editing = ref<string | null>(null)
const ssid = ref('')
const password = ref('')
const saving = ref(false)

async function load(): Promise<void> {
  try {
    devices.value = await listEnvSensors()
    error.value = null
  }
  catch (e) {
    error.value = (e as Error).message
  }
}

function edit(id: string | null): void {
  editing.value = id
  ssid.value = ''
  password.value = ''
}

async function save(id: string): Promise<void> {
  saving.value = true
  try {
    const rev = await setEnvSensorWifi(id, ssid.value, password.value)
    // 端末の id は MAC と同じ
    if (mac.value === id) await sendWifi({ rev, wifi: { ssid: ssid.value, password: password.value } })
    edit(null)
    await load()
  }
  catch (e) {
    error.value = (e as Error).message
  }
  finally {
    saving.value = false
  }
}

const value = (v: number | null, unit: string) => v === null ? '—' : `${v.toFixed(1)} ${unit}`
const time = (ms: number | null) => ms === null ? 'まだ届いていません' : new Date(ms).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' })

/** この PC につないだ端末。登録が無ければ知らせる */
const unknownMac = computed(() => mac.value && devices.value && !devices.value.some(d => d.id === mac.value) ? mac.value : null)
// つないだら、そのまま Wi-Fi を入れられるように開く
watch(mac, (id) => { if (id) edit(id) }, { immediate: true })
// 端末が結果を返したら読み直す
watch(reported, () => void load())

let timer: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  void load()
  timer = setInterval(() => void load(), REFRESH_MS)
})
onUnmounted(() => clearInterval(timer))
</script>

<template>
  <div class="space-y-4" data-testid="env-sensor-manager">
  <EnvSensorSettings />
  <div class="bg-white rounded-xl p-4 shadow-sm space-y-3">
    <h2 class="text-sm font-medium text-gray-800">環境センサー</h2>
    <p v-if="error" class="text-sm text-red-700" data-testid="env-sensor-manager-error">{{ error }}</p>
    <p v-if="devices?.length === 0" class="text-sm text-gray-500">登録された端末がありません</p>
    <p v-if="unknownMac" class="text-sm text-red-700" data-testid="env-sensor-unknown">つないだ端末 ({{ unknownMac }}) は登録されていません</p>
    <div v-for="d in devices ?? []" :key="d.id" class="border rounded-lg p-3 space-y-2" data-testid="env-sensor-row">
      <div class="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <span class="font-medium text-gray-800">{{ d.name }}</span>
        <span v-if="mac === d.id" class="px-2 py-0.5 rounded-full bg-green-100 text-green-800 text-xs">この PC につながっています</span>
        <span>{{ value(d.temperature_c, '℃') }}</span>
        <span>{{ value(d.humidity_pct, '%') }}</span>
        <span>{{ value(d.pressure_hpa, 'hPa') }}</span>
        <button class="ml-auto text-sm text-blue-700 underline" data-testid="env-sensor-edit" @click="edit(editing === d.id ? null : d.id)">
          {{ editing === d.id ? 'やめる' : 'Wi-Fi を入れる' }}
        </button>
      </div>
      <p class="text-xs text-gray-500">測定 {{ time(d.recorded_at) }} / {{ d.id }} / 版 {{ d.version ?? '—' }}</p>
      <p v-if="d.wifi_state" class="text-xs" :class="d.wifi_state === 'failed' ? 'text-red-700' : 'text-gray-600'" data-testid="env-sensor-wifi-state">
        Wi-Fi「{{ d.wifi_ssid }}」: {{ STATE_TEXT[d.wifi_state] }} ({{ time(d.wifi_at) }})
      </p>
      <form v-if="editing === d.id" class="flex flex-wrap items-center gap-2" @submit.prevent="save(d.id)">
        <input v-model="ssid" required maxlength="32" placeholder="Wi-Fi の名前 (2.4GHz)" autocomplete="off" class="border rounded px-2 py-1.5 text-sm" data-testid="env-sensor-ssid">
        <input v-model="password" type="password" maxlength="63" placeholder="パスワード" autocomplete="new-password" class="border rounded px-2 py-1.5 text-sm" data-testid="env-sensor-password">
        <button type="submit" :disabled="saving" class="px-3 py-1.5 rounded-lg bg-blue-600 text-white text-sm disabled:opacity-50">送る</button>
      </form>
    </div>
  </div>
  </div>
</template>
