<script setup lang="ts">
/**
 * 管理画面「環境センサー」: 端末の最新の値と、遠隔での Wi-Fi の入れ替え。
 *
 * 端末をこの PC に USB でつなぐ・新しい端末にファームを書いて登録するのもここ。つなぐとその端末の Wi-Fi の入力が開き、送るとその場で渡る。
 * 離れた端末には、いまの Wi-Fi につながっていれば 1 分以内に、いなければ USB でつないだ拠点の PC から渡る。
 * 端末は送信できたときだけ切り替え、だめなら元の Wi-Fi に戻る。
 * 新しいファームが配布されていれば「更新」を出す。Wi-Fi で届くので USB は要らない
 */
import type { EnvSensorDevice, EnvWifiNetwork } from '~/types/env-sensor'
import { listEnvSensors, renameEnvSensor, setEnvSensorWifi, updateEnvSensor } from '~/utils/api'
import { confirmEnvFlash, latestEnvVersion } from '~/utils/env-sensor-flash'

const REFRESH_MS = 30_000
/** 更新中は、進み具合が見えるように短くする */
const REFRESH_UPDATING_MS = 5_000
const STATE_TEXT = {
  pending: '端末に渡すのを待っています',
  ok: '切り替わりました',
  failed: 'つながらなかったので、元の Wi-Fi に戻りました',
  expired: '7 日のあいだ渡せなかったので取り消しました',
} as const

const { mac, hasToken, reported, flashing, scanWifi, sendWifi, register, flash } = useEnvSensorSerial()
/** 配布中の版。取れなければ null (更新のボタンを出さない) */
const latest = ref<string | null>(null)
const devices = ref<EnvSensorDevice[] | null>(null)
const error = ref<string | null>(null)
/** Wi-Fi を入れている端末の id */
const editing = ref<string | null>(null)
const ssid = ref('')
const password = ref('')
const saving = ref(false)
/** この PC につないだ端末から見える Wi-Fi */
const networks = ref<EnvWifiNetwork[]>([])
const scanning = ref(false)
const scanError = ref<string | null>(null)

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
  networks.value = []
  scanError.value = null
  if (id !== null && id === mac.value) void scan()
}

/** 新しい版にできる端末 (指示して待っている間は除く。一度も送ってきていない端末は対象外) */
const outdated = computed(() => (devices.value ?? []).filter(d => latest.value !== null && d.version !== null && d.version !== latest.value && d.update !== 'sending'))

/** Wi-Fi で更新させる */
async function update(ids: string[]): Promise<void> {
  saving.value = true
  try {
    for (const id of ids) await updateEnvSensor(id)
    clearTimeout(timer)
    await refresh()
  }
  catch (e) {
    error.value = (e as Error).message
  }
  finally {
    saving.value = false
  }
}

/** 端末に周りの Wi-Fi を探させる (この PC につないだ端末だけ) */
async function scan(): Promise<void> {
  scanning.value = true
  scanError.value = null
  try {
    networks.value = await scanWifi()
  }
  catch (e) {
    networks.value = []
    scanError.value = (e as Error).message
  }
  finally {
    scanning.value = false
  }
}

/** 名前を変えている端末の id と、入力中の名前 */
const renaming = ref<string | null>(null)
const label = ref('')

function startRename(d: EnvSensorDevice): void {
  renaming.value = d.id
  label.value = d.name
}

async function rename(id: string): Promise<void> {
  saving.value = true
  try {
    await renameEnvSensor(id, label.value)
    renaming.value = null
    await load()
  }
  catch (e) {
    error.value = (e as Error).message
  }
  finally {
    saving.value = false
  }
}

/** 電波の強さの目安 */
const signal = (rssi: number) => rssi >= -60 ? '強い' : rssi >= -72 ? '普通' : '弱い'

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

/** この PC につないだ端末の登録が要るか (一覧に無いか、端末に鍵が無い) */
const known = computed(() => devices.value?.find(d => d.id === mac.value))
const needsRegister = computed(() => mac.value !== null && devices.value !== null && (!known.value || !hasToken.value))
const newName = ref('')
watch(known, (d) => { if (d) newName.value = d.name })

async function onRegister(): Promise<void> {
  saving.value = true
  try {
    await register(newName.value)
    await load()
  }
  catch (e) {
    error.value = (e as Error).message
  }
  finally {
    saving.value = false
  }
}
// つないだら、そのまま Wi-Fi を入れられるように開く
watch(mac, (id) => { if (id) edit(id) }, { immediate: true })
// つないだままファームが新しくなったら、古い版のときの「一覧を出せません」を残さず探し直す
watch(() => known.value?.version, (now, before) => { if (now && before && editing.value === mac.value) void scan() })
// 端末が結果を返したら読み直す
watch(reported, () => void load())

let timer: ReturnType<typeof setTimeout> | undefined
let stopped = false
async function refresh(): Promise<void> {
  await load()
  if (stopped) return
  timer = setTimeout(() => void refresh(), devices.value?.some(d => d.update === 'sending') ? REFRESH_UPDATING_MS : REFRESH_MS)
}
onMounted(() => {
  void refresh()
  latestEnvVersion().then((v) => { latest.value = v }, (e: Error) => console.warn('[env-sensor] 配布中の版を取れません:', e.message))
})
onUnmounted(() => {
  stopped = true
  clearTimeout(timer)
})
</script>

<template>
  <div class="space-y-4" data-testid="env-sensor-manager">
  <EnvSensorSettings />
  <div class="bg-white rounded-xl p-4 shadow-sm space-y-3">
    <div class="flex items-center gap-3">
      <h2 class="text-sm font-medium text-gray-800">環境センサー</h2>
      <button v-if="outdated.length > 1" :disabled="saving" class="ml-auto px-3 py-1.5 rounded-lg bg-blue-600 text-white text-sm disabled:opacity-50" data-testid="env-sensor-update-all" @click="update(outdated.map(d => d.id))">
        {{ outdated.length }} 台とも更新
      </button>
    </div>
    <p v-if="error" class="text-sm text-red-700" data-testid="env-sensor-manager-error">{{ error }}</p>
    <p v-if="devices?.length === 0" class="text-sm text-gray-500">登録された端末がありません</p>
    <form v-if="needsRegister" class="flex flex-wrap items-center gap-2 border rounded-lg p-3 bg-amber-50" data-testid="env-sensor-register" @submit.prevent="onRegister()">
      <span class="text-sm text-gray-800">つないだ端末を登録します</span>
      <input v-model="newName" required maxlength="40" placeholder="名前 (置き場所など)" class="border rounded px-2 py-1.5 text-sm" data-testid="env-sensor-name">
      <button type="submit" :disabled="saving" class="px-3 py-1.5 rounded-lg bg-blue-600 text-white text-sm disabled:opacity-50">登録する</button>
    </form>
    <div v-for="d in devices ?? []" :key="d.id" class="border rounded-lg p-3 space-y-2" data-testid="env-sensor-row">
      <div class="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <form v-if="renaming === d.id" class="flex items-center gap-2" data-testid="env-sensor-rename-form" @submit.prevent="rename(d.id)">
          <input v-model="label" required maxlength="40" aria-label="端末の名前" class="border rounded px-2 py-1.5 text-sm" data-testid="env-sensor-rename-input">
          <button type="submit" :disabled="saving || !label.trim()" class="px-3 py-1.5 rounded-lg bg-blue-600 text-white text-sm disabled:opacity-50">保存</button>
          <button type="button" class="px-3 py-1.5 border border-gray-300 rounded-lg text-sm hover:bg-gray-50" data-testid="env-sensor-rename-cancel" @click="renaming = null">やめる</button>
        </form>
        <template v-else>
          <span class="font-medium text-gray-800">{{ d.name }}</span>
          <button class="px-3 py-1.5 border border-gray-300 rounded-lg text-sm hover:bg-gray-50" data-testid="env-sensor-rename" @click="startRename(d)">名前を変える</button>
        </template>
        <span v-if="mac === d.id" class="px-2 py-0.5 rounded-full bg-green-100 text-green-800 text-xs">この PC につながっています</span>
        <span>{{ value(d.temperature_c, '℃') }}</span>
        <span>{{ value(d.humidity_pct, '%') }}</span>
        <span>{{ value(d.pressure_hpa, 'hPa') }}</span>
        <button class="ml-auto px-3 py-1.5 border border-gray-300 rounded-lg text-sm hover:bg-gray-50" data-testid="env-sensor-edit" @click="edit(editing === d.id ? null : d.id)">
          {{ editing === d.id ? 'やめる' : 'Wi-Fi を入れる' }}
        </button>
      </div>
      <p class="text-xs text-gray-500">
        測定 {{ time(d.recorded_at) }} / {{ d.id }} / 版 {{ d.version ?? '—' }}<template v-if="d.sensor_id"> / センサー {{ d.sensor_id }}</template>
        <button v-if="outdated.includes(d)" :disabled="saving" class="ml-2 px-3 py-1.5 rounded-lg bg-blue-600 text-white text-sm hover:bg-blue-700 disabled:opacity-50" data-testid="env-sensor-update" @click="update([d.id])">
          新しい版に更新
        </button>
        <button v-if="mac === d.id && latest !== null && d.version !== latest && flashing === null" class="ml-2 px-3 py-1.5 border border-gray-300 rounded-lg text-sm hover:bg-gray-50" data-testid="env-sensor-flash-row" @click="flash(confirmEnvFlash)">
          USB で新しい版を書き込む
        </button>
        <span v-if="latest !== null && d.version === latest" class="ml-2 text-green-700">最新</span>
      </p>
      <p v-if="d.recorded_at !== null && d.calibrated_at === null" class="text-xs text-amber-700" data-testid="env-sensor-uncalibrated">
        このセンサーは校正していません (新しいか、差し替わりました)。値は補正なしです
      </p>
      <p v-if="d.update" class="text-xs" :class="d.update === 'failed' ? 'text-red-700' : 'text-gray-600'" data-testid="env-sensor-update-state">
        {{ d.update === 'failed' ? '更新できず、前の版のまま動いています' : d.ota_percent === null ? d.ota_offers > 0 ? '端末が更新を受け取りました。進み具合を待っています (古い版の端末は送ってきません)' : '更新の指示を出しました。端末が受け取るのを待っています (1 分以内)' : `更新しています… ${d.ota_percent}% (電源を切らないでください)` }}
        <span v-if="d.ota_error">(直前の失敗: {{ d.ota_error }})</span>
      </p>
      <progress v-if="d.update === 'sending' && d.ota_percent !== null" :value="d.ota_percent" max="100" class="w-full max-w-sm h-2" data-testid="env-sensor-update-progress" />
      <p v-if="d.wifi_state" class="text-xs" :class="d.wifi_state === 'failed' ? 'text-red-700' : 'text-gray-600'" data-testid="env-sensor-wifi-state">
        Wi-Fi「{{ d.wifi_ssid }}」: {{ STATE_TEXT[d.wifi_state] }} ({{ time(d.wifi_at) }})
      </p>
      <div v-if="editing === d.id && mac === d.id" class="space-y-1" data-testid="env-sensor-networks">
        <div class="flex items-center gap-3 text-sm text-gray-700">
          <span>{{ scanning ? '端末から見える Wi-Fi を探しています…' : `端末から見える Wi-Fi (${networks.length} 件)` }}</span>
          <button v-if="!scanning" type="button" class="px-3 py-1.5 border border-gray-300 rounded-lg text-sm hover:bg-gray-50" data-testid="env-sensor-rescan" @click="scan()">探し直す</button>
        </div>
        <p v-if="scanError" class="text-sm text-red-700" data-testid="env-sensor-scan-error">{{ scanError }}</p>
        <div class="flex flex-wrap gap-2">
          <button
            v-for="n in networks"
            :key="n.ssid"
            type="button"
            class="px-3 py-1.5 border rounded-lg text-sm"
            :class="ssid === n.ssid ? 'border-blue-600 bg-blue-50 text-blue-800' : 'border-gray-300 hover:bg-gray-50'"
            data-testid="env-sensor-network"
            @click="ssid = n.ssid"
          >
            {{ n.ssid }} <span class="text-xs text-gray-500">{{ signal(n.rssi) }}{{ n.auth ? '' : '・鍵なし' }}</span>
          </button>
        </div>
      </div>
      <form v-if="editing === d.id" class="flex flex-wrap items-center gap-2" @submit.prevent="save(d.id)">
        <input v-model="ssid" required maxlength="32" placeholder="Wi-Fi の名前 (2.4GHz)" autocomplete="off" class="border rounded px-2 py-1.5 text-sm" data-testid="env-sensor-ssid">
        <input v-model="password" type="password" maxlength="63" placeholder="パスワード" autocomplete="new-password" class="border rounded px-2 py-1.5 text-sm" data-testid="env-sensor-password">
        <button type="submit" :disabled="saving" class="px-3 py-1.5 rounded-lg bg-blue-600 text-white text-sm disabled:opacity-50">送る</button>
      </form>
    </div>
  </div>
  <EnvSensorHistory v-if="devices?.length" :devices="devices" />
  </div>
</template>
