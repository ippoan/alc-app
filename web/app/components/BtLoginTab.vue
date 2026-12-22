<script setup lang="ts">
/**
 * 運行管理者の画面の「スマホでログイン」タブ (Refs ippoan/alc-app#1228)。
 * ペアリング済みの機器から自分の携帯を選び、1 回呼び出して応答したら有効にできる。
 * 仕組みは `~/utils/bt-login` と `~/composables/useBtLogin` の先頭のコメント。
 */
import QRCode from 'qrcode'
import { loadLineworksAddress } from '~/utils/lineworks-login'
import {
  BT_LOGIN_INSTALL_URL, BT_LOGIN_RANGES, btLoginUnsupportedMessage, fetchBtPaired, fetchBtPairUrl, probeBtPhone, removePrototypeSettings, validateBtNumbers,
  type BtFailure, type BtPhone,
} from '~/utils/bt-login'

const unsupported = btLoginUnsupportedMessage()
const { settings, deskMin, keptUntil, message, saveNumbers, saveDeskMin, enable, disable } = useBtLoginControls()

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

// --- QR でのペアリング ---
const QR_POLL_MS = 3000
const QR_LIMIT_MS = 3 * 60 * 1000
const qrImage = ref<string | null>(null)
const qrStarting = ref(false)
const qrMessage = ref<string | null>(null)
/** 3 分たって閉じた (読み直しなら登録は済んでいるので、失敗の色にしない) */
const qrTimedOut = ref(false)
let qrPollTimer: ReturnType<typeof setTimeout> | undefined
let qrLimitTimer: ReturnType<typeof setTimeout> | undefined
/** 閉じた・出し直したら進める (待っていた古い返事を捨てる) */
let qrGeneration = 0

function closeQr() {
  qrGeneration++
  clearTimeout(qrPollTimer)
  clearTimeout(qrLimitTimer)
  qrImage.value = null
  qrStarting.value = false
  qrMessage.value = null
  qrTimedOut.value = false
}

/** QR を出し、出している間だけ、始める前に無かった機器が増えるのを見る */
async function startQr() {
  closeQr()
  const gen = qrGeneration
  qrStarting.value = true
  const local = await fetchBtPairUrl()
  const before = local.ok ? await fetchBtPaired() : local
  if (gen !== qrGeneration) return
  if (!local.ok || !before.ok) {
    qrStarting.value = false
    qrMessage.value = (before as BtFailure).message
    return
  }
  const image = await QRCode.toDataURL(local.url, { width: 280, margin: 2 })
  if (gen !== qrGeneration) return
  qrStarting.value = false
  qrImage.value = image
  const known = new Set(before.devices.map(d => d.address))
  qrPollTimer = setTimeout(() => { void pollQr(gen, known) }, QR_POLL_MS)
  qrLimitTimer = setTimeout(() => {
    closeQr()
    qrTimedOut.value = true
    qrMessage.value = '3 分たったので QR を閉じました。携帯に「ペアリングできました」と出ていれば、登録は済んでいます。まだ有効にしていなければ、下の一覧から携帯を選んでください。出ていなければ、もう一度 QR を出してください'
  }, QR_LIMIT_MS)
}

async function pollQr(gen: number, known: Set<string>) {
  const got = await fetchBtPaired()
  if (gen !== qrGeneration) return
  const added = got.ok ? got.devices.find(d => !known.has(d.address)) : undefined
  if (got.ok && added) {
    closeQr()
    devices.value = got.devices
    failure.value = null
    void select(added)
    return
  }
  qrPollTimer = setTimeout(() => { void pollQr(gen, known) }, QR_POLL_MS)
}
onUnmounted(closeQr)

/** 一覧から選んだ (QR を出していたら閉じる) */
function onPick(phone: BtPhone) {
  closeQr()
  void select(phone)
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
  removePrototypeSettings()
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
        自分専用のパソコンなら、{{ deskMin === null ? '携帯が近くにある間 (およそ 10m)、運行管理者の画面に自動で入れます。携帯が離れるとログアウトします' : '携帯を机の上に置いている間、運行管理者の画面に自動で入れます' }}。共用のパソコンでは使わないでください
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

      <template v-if="settings.phone">
        <BtDeskPanel :address="settings.phone.address" :desk-min="deskMin" @save="saveDeskMin" />
        <BtSignalPanel :address="settings.phone.address" :desk-min="deskMin" />
      </template>

      <section class="bg-white rounded-lg shadow p-4 space-y-3">
        <div class="flex items-center gap-2">
          <h3 class="font-semibold">
            携帯を選ぶ
          </h3>
          <button data-testid="bt-reload" class="px-2 py-1 text-sm rounded bg-gray-100 hover:bg-gray-200 disabled:opacity-50" :disabled="loading" @click="loadDevices">
            読み直す
          </button>
          <button data-testid="bt-qr-start" class="px-2 py-1 text-sm rounded bg-blue-600 text-white disabled:opacity-50" :disabled="qrStarting || !!qrImage" @click="startQr">
            QR で携帯を登録する
          </button>
        </div>
        <p v-if="qrMessage" data-testid="bt-qr-message" :class="qrTimedOut ? 'text-gray-700' : 'text-red-600'">
          {{ qrMessage }}
        </p>
        <div v-if="qrImage" data-testid="bt-qr" class="flex flex-wrap items-start gap-4 rounded-lg border border-blue-200 bg-blue-50 p-4">
          <img :src="qrImage" alt="携帯で読む QR" class="w-56 h-56">
          <div class="flex-1 min-w-64 space-y-3">
            <ol class="list-decimal pl-5 space-y-1">
              <li>携帯のアプリ「アルコールチェッカー」で、運行者 → ☰ →「QR を読む」を押し、この QR を読む</li>
              <li>携帯に出る確認で「ペア設定する」を押す</li>
              <li>PC の右下に出る「デバイスの追加」の通知を押し、番号が同じなら「はい」を押す</li>
            </ol>
            <p data-testid="bt-qr-hurry" class="rounded-lg border-2 border-amber-500 bg-amber-100 p-3 text-lg font-bold text-amber-900">
              30 秒以内に両方を押してください。間に合わなければ、もう一度 QR を読んでください
            </p>
            <p class="text-sm text-gray-600">
              ペアリングできると、自動で次へ進みます
            </p>
            <!-- 前からある機器の読み直しは、PC からは分からない -->
            <p data-testid="bt-qr-reread" class="text-sm text-gray-600">
              前に登録した携帯で読み直したときは、自動では進みません。携帯に「ペアリングできました」と出たら、「閉じる」を押してください
            </p>
            <button data-testid="bt-qr-close" class="px-3 py-1 rounded border border-gray-300 bg-white hover:bg-gray-50" @click="closeQr">
              閉じる
            </button>
          </div>
        </div>
        <p v-if="loading" data-testid="bt-loading" class="text-gray-500">
          読んでいます
        </p>
        <p v-else-if="failure" data-testid="bt-failure" class="text-red-600">
          {{ failure.message }}
          <a v-if="failure.absent" :href="BT_LOGIN_INSTALL_URL" target="_blank" rel="noopener" class="underline text-blue-700">入れ方</a>
        </p>
        <p v-else-if="!devices.length" data-testid="bt-no-devices" class="text-gray-500">
          ペアリング済みの機器がありません。「QR で携帯を登録する」を押すか、Windows の設定の「Bluetooth とデバイス」で携帯をペアリングしてから、読み直してください
        </p>
        <ul v-else class="space-y-1">
          <li v-for="d in devices" :key="d.address">
            <label class="flex items-center gap-2">
              <input type="radio" name="bt-phone" data-testid="bt-device" :checked="selected?.address === d.address" @click="onPick(d)">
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
