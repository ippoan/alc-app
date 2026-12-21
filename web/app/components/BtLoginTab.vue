<script setup lang="ts">
/**
 * 運行管理者の画面の「スマホでログイン」タブ (Refs ippoan/alc-app#1228)。
 * ペアリング済みの機器から自分の携帯を選び、1 回呼び出して応答したら有効にできる。
 * 仕組みは `~/utils/bt-login` と `~/composables/useBtLogin` の先頭のコメント。
 */
import { loadLineworksAddress } from '~/utils/lineworks-login'
import {
  BT_LOGIN_INSTALL_URL, BT_LOGIN_RANGES, btLoginUnsupportedMessage, fetchBtPaired, probeBtPhone, validateBtNumbers,
  type BtFailure, type BtPhone,
} from '~/utils/bt-login'

const unsupported = btLoginUnsupportedMessage()
const { settings, keptUntil, message, saveNumbers, enable, disable } = useBtLoginControls()

const until = computed(() => keptUntil.value === null
  ? null
  : new Date(keptUntil.value).toLocaleDateString('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: 'numeric', day: 'numeric' }))

// --- 携帯の選択 ---
const devices = ref<BtPhone[]>([])
const loading = ref(false)
const failure = ref<BtFailure | null>(null)
const selected = ref<BtPhone | null>(null)
const probe = ref<'probing' | 'reachable' | { error: string } | null>(null)

async function loadDevices() {
  loading.value = true
  failure.value = null
  selected.value = null
  probe.value = null
  const got = await fetchBtPaired()
  loading.value = false
  if (got.ok) devices.value = got.devices
  else failure.value = got
}

/** 選んだら 1 回呼び出す。待っている間に選び直したら、前の携帯の結果は捨てる */
async function select(phone: BtPhone) {
  selected.value = phone
  probe.value = 'probing'
  const got = await probeBtPhone(phone.address)
  if (selected.value?.address !== phone.address) return
  if (!got.ok) probe.value = { error: got.message }
  else probe.value = got.reachable ? 'reachable' : { error: '携帯が応答しませんでした。携帯の Bluetooth が入っているかを確かめて、もう一度選んでください' }
}

const lwAddress = ref('')
const canEnable = computed(() => probe.value === 'reachable' && !!lwAddress.value.trim())
function onEnable() {
  if (canEnable.value) enable({ ...selected.value! }, lwAddress.value.trim())
}

// --- 数値 ---
const numbers = ref({ intervalSec: 0, maxMisses: 0 })
const numbersMessage = ref('')
function onSaveNumbers() {
  const error = validateBtNumbers(numbers.value)
  if (!error) saveNumbers({ ...numbers.value })
  numbersMessage.value = error ?? '保存しました'
}

onMounted(() => {
  if (unsupported) return
  lwAddress.value = loadLineworksAddress()
  numbers.value = { intervalSec: settings.value.intervalSec, maxMisses: settings.value.maxMisses }
  void loadDevices()
})
</script>

<template>
  <div class="w-full max-w-3xl mx-auto space-y-4">
    <h2 class="text-lg font-bold">
      スマホでログイン
    </h2>

    <p v-if="unsupported" data-testid="bt-unsupported" class="text-red-600">
      {{ unsupported }}
    </p>

    <template v-else>
      <p class="text-sm text-gray-600">
        自分専用のパソコンなら、携帯が近くにある間 (およそ 10m)、運行管理者の画面に自動で入れます。携帯が離れるとログアウトします。共用のパソコンでは使わないでください
      </p>

      <section v-if="settings.phone" data-testid="bt-enabled" class="bg-white rounded-lg shadow p-4 space-y-2">
        <p>「{{ settings.phone.name || settings.phone.address }}」で有効にしています</p>
        <p v-if="until" data-testid="bt-until" class="text-sm text-gray-600">
          {{ until }} まで使えます。過ぎたら、もう一度有効にしてください
        </p>
        <p v-if="message" data-testid="bt-message" class="text-sm text-red-600">
          {{ message }}
        </p>
        <button data-testid="bt-disable" class="px-3 py-1 rounded border border-gray-300 hover:bg-gray-50" @click="disable">
          やめる
        </button>
      </section>

      <section class="bg-white rounded-lg shadow p-4 space-y-3">
        <div class="flex items-center gap-2">
          <h3 class="font-semibold">
            携帯を選ぶ
          </h3>
          <button data-testid="bt-reload" class="px-2 py-1 text-sm rounded bg-gray-100 hover:bg-gray-200 disabled:opacity-50" :disabled="loading" @click="loadDevices">
            読み直す
          </button>
        </div>
        <p v-if="loading" data-testid="bt-loading" class="text-gray-500">
          読んでいます
        </p>
        <p v-else-if="failure" data-testid="bt-failure" class="text-red-600">
          {{ failure.message }}
          <a v-if="failure.absent" :href="BT_LOGIN_INSTALL_URL" target="_blank" rel="noopener" class="underline text-blue-700">入れ方</a>
        </p>
        <p v-else-if="!devices.length" data-testid="bt-no-devices" class="text-gray-500">
          ペアリング済みの機器がありません。Windows の設定の「Bluetooth とデバイス」で携帯をペアリングしてから、読み直してください
        </p>
        <ul v-else class="space-y-1">
          <li v-for="d in devices" :key="d.address">
            <label class="flex items-center gap-2">
              <input type="radio" name="bt-phone" data-testid="bt-device" :checked="selected?.address === d.address" @click="select(d)">
              <span>{{ d.name || '(名前なし)' }}</span>
              <span class="text-xs text-gray-500 font-mono">{{ d.address }}</span>
            </label>
          </li>
        </ul>

        <p v-if="probe === 'probing'" data-testid="bt-probing" class="text-blue-700">
          携帯を呼び出しています
        </p>
        <p v-else-if="probe === 'reachable'" data-testid="bt-reachable" class="text-green-700">
          応答しました。LINE WORKS で 1 回ログインすると有効になります
        </p>
        <p v-else-if="probe" data-testid="bt-probe-error" class="text-red-600">
          {{ probe.error }}
        </p>

        <form v-if="probe === 'reachable'" data-testid="bt-enable-form" class="flex flex-wrap gap-2" @submit.prevent="onEnable">
          <input
            v-model="lwAddress"
            data-testid="bt-lw-address"
            class="flex-1 border rounded px-3 py-2 text-sm"
            placeholder="LINE WORKS の会社 (ドメインかメール)"
            aria-label="LINE WORKS の会社 (ドメインかメール)"
          >
          <button type="submit" data-testid="bt-enable" class="px-4 py-2 rounded bg-green-600 text-white disabled:opacity-50" :disabled="!canEnable">
            有効にする
          </button>
        </form>
      </section>

      <form data-testid="bt-numbers" class="bg-white rounded-lg shadow p-4 space-y-3" novalidate @submit.prevent="onSaveNumbers">
        <h3 class="font-semibold">
          確認のしかた
        </h3>
        <div class="grid grid-cols-2 gap-2 text-sm">
          <label>確認の間隔 (秒。{{ BT_LOGIN_RANGES.intervalSec.min }}〜{{ BT_LOGIN_RANGES.intervalSec.max }})<input v-model.number="numbers.intervalSec" data-testid="bt-interval" type="number" class="block border rounded px-2 py-1 w-full"></label>
          <label>続けて何回応答が無ければログアウトするか ({{ BT_LOGIN_RANGES.maxMisses.min }}〜{{ BT_LOGIN_RANGES.maxMisses.max }})<input v-model.number="numbers.maxMisses" data-testid="bt-misses" type="number" class="block border rounded px-2 py-1 w-full"></label>
        </div>
        <button type="submit" class="px-3 py-1 rounded bg-blue-600 text-white">
          保存
        </button>
        <p v-if="numbersMessage" data-testid="bt-numbers-message" class="text-sm">
          {{ numbersMessage }}
        </p>
      </form>
    </template>
  </div>
</template>
