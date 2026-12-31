<script setup lang="ts">
import { isWebSerialSupported } from '~/utils/webserial'
import { MEDICAL_AUTO_NEXT_DELAY_MS, TEMPERATURE_MISSING_NOTICE_MS } from '~/utils/medical-inputs'
import { isOverTolerance } from '~/utils/medical-diffs'
import type { VitalsOutOfRangeAction } from '~/types'

/**
 * スキップの口を出すか。既定 true (従来どおり)。
 * 自動点呼の体温・血圧ステップだけは「押しても必ず 400 になる」選択肢だったため、
 * `TenkoKiosk.vue` から `false` を渡して隠す (Refs #322)。他の利用箇所
 * (通常点呼・血圧測定端末) はサーバへ何も送らない生きた導線なので既定のまま出す。
 */
const props = withDefaults(defineProps<{
  allowSkip?: boolean
  /**
   * 血圧計の「未使用 / 未確認」の表示を隠す。既定 false (従来どおり)。血圧を測定台で測る
   * 自動点呼の体温・血圧ステップだけ `TenkoKiosk.vue` から `true` を渡す。
   */
  hideBpStatus?: boolean
  /**
   * 点呼に結ぶ予定の今日の血圧 (測定台で測った値。自動点呼の体温・血圧ステップだけ
   * `TenkoKiosk.vue` から渡す。Refs ippoan/alc-app#987)。機器から血圧が届いていなければ
   * 「血圧」の枠にこれを出す。自動で次へ進む条件 (`autoNextReady`) には入れない
   * (今日の血圧はサーバーが点呼に結ぶので、画面で到着を待つものではない)
   */
  standBp?: { systolic: number; diastolic: number; pulse: number | null; measured_at: string; over: boolean } | null
  /**
   * 乗務員の体温の平時の値と許容幅 (自動点呼の体温・血圧ステップだけ `TenkoKiosk.vue` から渡す。
   * Refs ippoan/alc-app#983)。測った体温が外れていれば体温の枠を赤にする。無ければ今までどおり緑
   */
  temperatureBaseline?: { baseline: number; tolerance: number } | null
  /**
   * 体温・血圧が平時の範囲外のときの動き (企業設定の 3 択。Refs yhonda-ohishi-alc/alc-app#676)。
   * 赤い文言と数え下げの文言に使う。読めないときは ① `interrupt`
   */
  vitalsAction?: VitalsOutOfRangeAction
  /**
   * 画面が許容外と判断したら {@link VITALS_CHOICE_S} 秒数えて、体温が無くても送る (`vitalsNext`)。
   * 自動点呼の体温・血圧ステップだけ `TenkoKiosk.vue` から `true` を渡す (Refs yhonda-ohishi-alc/alc-app#676)
   */
  vitalsCountdown?: boolean
  /**
   * 体温が {@link TEMPERATURE_MISSING_NOTICE_MS} 届かなければ赤い案内を出す。体温を測る段
   * (自動点呼・通常の測定) だけ `true` を渡す。血圧の測定台は体温を測らないので既定 false
   */
  temperatureNotice?: boolean
}>(), {
  allowSkip: true,
  hideBpStatus: false,
  vitalsAction: 'interrupt',
  vitalsCountdown: false,
  temperatureNotice: false,
})

const emit = defineEmits<{
  skip: []
  next: []
  /** 許容外の数え下げから送る。`thenRemote` は ① 中断の設定で「遠隔点呼へ移行」を押したとき true */
  vitalsNext: [thenRemote: boolean]
}>()

const {
  isConnected,
  error,
  thermometerConnected,
  bloodPressureConnected,
  latestTemperature,
  latestBloodPressure,
  hasMedicalData,
  transport,
  connect,
  startAutoConnect,
  clearReadings,
  resetGateway,
  sendCommand,
} = useBleGateway()

/**
 * 血圧 UI を出すか / 出さないときの理由 (Refs ippoan/alc-app#347)。
 * 判定は `useBpUiEnabled()` 1 か所に寄せてある — 以前ここで書いていた
 * `bpEnabled || hasBpHardware` は CoreS3 キオスクで両方 false になり、
 * ボンド済みの血圧計が「未確認」と出ていた。
 */
const { bpUiState, showBpUi } = useBpUiEnabled()

/** 平時の値から外れた枠 (体温・血圧で共用) */
const OVER_CARD_CLASS = 'bg-red-50 border border-red-200'
const OVER_VALUE_CLASS = 'text-red-700'
/** 許容外のときに機器が進める先 (企業設定ごと) */
const VITALS_ACTION_LABELS: Record<VitalsOutOfRangeAction, string> = {
  interrupt: '点呼を中断します',
  auto_remote: '遠隔点呼に切り替えます',
  cancel: '点呼を中止します',
}
const vitalsActionLabel = computed(() => VITALS_ACTION_LABELS[props.vitalsAction])
/** 数え下げを待たずに送るボタンの文言 (設定の動きそのもの) */
const VITALS_ACTION_BUTTONS: Record<VitalsOutOfRangeAction, string> = {
  interrupt: '点呼を中断する',
  auto_remote: '遠隔点呼に切り替える',
  cancel: '点呼を中止する',
}
/** 外れた枠の文言。設定の動きは自動点呼 (数え下げあり) のときだけ書く */
const overNotice = computed(() => props.vitalsCountdown
  ? `平時の値から外れています。このまま進むと${vitalsActionLabel.value}。`
  : '平時の値から外れています。')

/** 測った体温が平時の値の許容幅を超えたか (サーバーと同じ「差の絶対値 > 許容幅」) */
const temperatureOver = computed(() => isOverTolerance(
  latestTemperature.value?.value,
  props.temperatureBaseline?.baseline,
  props.temperatureBaseline?.tolerance,
))
/** 血圧の枠に今日の血圧の over の文言が出ているか (体温と両方外れたとき文言を 1 回にするため) */
const standBpOverShown = computed(() => showBpUi.value && !latestBloodPressure.value && Boolean(props.standBp?.over))

/** 今日の血圧を測った時刻 (日本時間の HH:mm) */
const standBpTime = computed(() => props.standBp
  ? new Date(props.standBp.measured_at).toLocaleTimeString('ja-JP', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit' })
  : '')

/**
 * 体温計をつなぐ USB の機体 (CoreS3 / Vein Station)。Vein Station は BLE の JSON を
 * useBleGateway の transports の外で受けるので (ポートを返さないため)、`isConnected` は
 * 立たない — Vein がつながっていれば接続済みとして扱い、ws 9877 (Android の BLE ブリッジ) には
 * 落ちない (Refs ippoan/alc-app#436)。CoreS3 は従来どおり `isConnected` を見る
 */
const { thermo: thermoHub } = useUsbHub()
const viaVein = computed(() => thermoHub.device.value?.kind === 'vein-station')
const gatewayConnected = computed(() => isConnected.value || viaVein.value)

const autoConnecting = ref(false)
const autoConnectFailed = ref(false)

// ステップ突入時: 古いデータをクリアし自動接続
onMounted(async () => {
  clearReadings()

  // 既に接続済みならスキップ (Vein Station だけのときは探しに行かない)
  if (gatewayConnected.value) return

  autoConnecting.value = true
  const success = await startAutoConnect(5, 3000)
  autoConnecting.value = false
  if (!success) {
    autoConnectFailed.value = true
  }
})

// mount 後に必要な測定値がそろったら、値を少し見せてから自動で次へ進む (Refs #238)。
// 「必要な値」は端末によって変わる — 血圧計を使わない端末は体温だけ、使う端末は
// 血圧が後から届くので両方そろうまで待つ。watcher を 1 本に保つ (分けると、血圧計を
// 繋いでいない端末で自動遷移が丸ごと消えて点呼がそこで止まる)。
// 待つかどうかは**表示と同じ `showBpUi`** で決める (Refs ippoan/alc-app#347) —
// `bpEnabled` だけを見ていたため、CoreS3 キオスクでは血圧の入力欄を出しても
// 体温が届いた瞬間に次の段へ飛び、血圧の到着を待たなかった。
// immediate にしない — 前の運転者の値や mount 前の古い値では発火させず、mount 後の
// clearReadings() を経て新しく届いた値だけを見る。
/**
 * 画面が許容外と判断したか (測定台の今日の血圧の over か、測った体温の外れ)。機器から届いた血圧は
 * 画面に基準値が無いので判断しない (サーバーが送信の後に判断する)
 */
const vitalsOver = computed(() => (showBpUi.value && Boolean(props.standBp?.over)) || temperatureOver.value)
/** 許容外の数え下げをしているか (自動点呼のときだけ) */
const countingDown = computed(() => props.vitalsCountdown && vitalsOver.value)

/** 体温計の測定を待っている (機体につながっていて、体温がまだ無い)。数え下げの間は送る方が先なので待たない */
const waitingTemperature = computed(() =>
  props.temperatureNotice && gatewayConnected.value && !latestTemperature.value && !countingDown.value,
)
/** 体温が届かないまま時間が過ぎたか */
const temperatureMissing = ref(false)
watch(waitingTemperature, (waiting, _prev, onCleanup) => {
  temperatureMissing.value = false
  if (!waiting) return
  const timer = setTimeout(() => { temperatureMissing.value = true }, TEMPERATURE_MISSING_NOTICE_MS)
  onCleanup(() => clearTimeout(timer))
}, { immediate: true })

const autoNextReady = computed(() =>
  Boolean(latestTemperature.value) && (!showBpUi.value || Boolean(latestBloodPressure.value)),
)
let autoNextTimer: ReturnType<typeof setTimeout> | null = null
function clearAutoNextTimer() {
  if (autoNextTimer) {
    clearTimeout(autoNextTimer)
    autoNextTimer = null
  }
}
watch(autoNextReady, (ready) => {
  // 許容外の数え下げの間は数え下げだけが送る (二重に送らない)
  if (!ready || countingDown.value) return
  clearAutoNextTimer()
  autoNextTimer = setTimeout(() => {
    autoNextTimer = null
    emit('next')
  }, MEDICAL_AUTO_NEXT_DELAY_MS)
})
onUnmounted(clearAutoNextTimer)

/**
 * 画面が許容外と判断してから機器が送るまでの秒数 (Refs yhonda-ohishi-alc/alc-app#676)。送った後はサーバーが
 * 企業設定どおりに中断・遠隔点呼・中止にする。本人のボタンは早めるだけ
 */
const VITALS_CHOICE_S = 10
/** 送るまでの残り秒数。数えていなければ null */
const vitalsLeft = ref<number | null>(null)
/** 数え下げから送ったか (送るのは 1 回だけ) */
let vitalsSent = false
let vitalsTimer: ReturnType<typeof setInterval> | null = null
function stopVitalsTimer() {
  if (vitalsTimer !== null) clearInterval(vitalsTimer)
  vitalsTimer = null
  vitalsLeft.value = null
}
watch(countingDown, (counting) => {
  if (!counting) {
    stopVitalsTimer()
    return
  }
  clearAutoNextTimer()
  // 送った後に外れ方が変わっても (測り直し等) 数え直さない
  if (vitalsSent) return
  vitalsLeft.value = VITALS_CHOICE_S
  vitalsTimer = setInterval(() => {
    vitalsLeft.value = vitalsLeft.value! - 1
    if (vitalsLeft.value <= 0) sendVitals(false)
  }, 1000)
}, { immediate: true })
onUnmounted(stopVitalsTimer)

/** 揃っている値で送る (体温が無くても)。`thenRemote` は送った後に遠隔点呼へ移すか */
function sendVitals(thenRemote: boolean) {
  vitalsSent = true
  stopVitalsTimer()
  clearAutoNextTimer()
  emit('vitalsNext', thenRemote)
}

function handleNext() {
  clearAutoNextTimer()
  emit('next')
}
function handleSkip() {
  clearAutoNextTimer()
  emit('skip')
}
function handleRescan() {
  clearAutoNextTimer()
  resetGateway()
  clearReadings()
}

/**
 * Android のアプリのうち、画面が頼んだときだけ体温計・血圧計を探す端末か (Refs ippoan/alc-app#1340)。
 * 点呼端末 (Device Owner) はアプリが自動で探すので、何も頼まない
 */
const android = (window as unknown as { Android?: { isDeviceOwner?: () => boolean } }).Android
const searchesOnRequest = Boolean(android) && android?.isDeviceOwner?.() !== true
/** アプリに頼めるか */
const canRequest = computed(() => searchesOnRequest && transport.value === 'websocket')
/** 画面が見えているか。アプリは裏へ回ると機器を放すので、戻ったら頼み直す */
const pageVisible = ref(!document.hidden)
function readPageVisible() {
  pageVisible.value = !document.hidden
}
onMounted(() => document.addEventListener('visibilitychange', readPageVisible))
onUnmounted(() => document.removeEventListener('visibilitychange', readPageVisible))

/** 必要な値がそろうまで探す。体温だけ届いた後も、血圧を待つ間は探し続ける */
const needsSearch = computed(() => canRequest.value && pageVisible.value && !autoNextReady.value)
watch(needsSearch, (needed) => {
  // つないだ機器を切らないよう、自動で頼むのは reset でなく scan
  if (needed) sendCommand({ command: 'scan' })
}, { immediate: true })
// 測定の画面を離れたら、近くの点呼端末が使えるように放す
onBeforeUnmount(() => {
  if (canRequest.value) sendCommand({ command: 'stop' })
})
</script>

<template>
  <div class="flex flex-col gap-4">
    <!-- 自動接続中 -->
    <div v-if="autoConnecting && !gatewayConnected" class="flex flex-col items-center gap-3 py-4">
      <span class="w-4 h-4 rounded-full bg-blue-500 animate-pulse" />
      <p class="text-blue-600 text-sm">BLE ゲートウェイに接続中...</p>
    </div>

    <!-- 未接続 (自動接続失敗) -->
    <div v-else-if="!gatewayConnected" class="flex flex-col items-center gap-3">
      <p class="text-gray-500 text-sm text-center">
        体温計をつなぐ機体 (CoreS3 / Vein Station) が見つかりません。<br>
        <template v-if="isWebSerialSupported()">
          CoreS3 または Vein Station が USB でつながっているか確認してください。
        </template>
        <template v-else>
          Android BLE ブリッジが起動していることを確認してください。
        </template>
      </p>
      <div class="flex gap-3">
        <button
          class="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm hover:bg-blue-700 transition-colors"
          @click="connect"
        >
          {{ isWebSerialSupported() ? 'USB デバイスを選択' : '再接続' }}
        </button>
        <button
          v-if="allowSkip"
          class="px-4 py-2 bg-gray-200 text-gray-700 rounded-lg text-sm hover:bg-gray-300 transition-colors"
          @click="handleSkip"
        >
          スキップ
        </button>
      </div>
    </div>

      <!-- 接続中: デバイス状態 (測定値と操作は下の共有の枠・接続中の操作へ) -->
      <template v-else>
        <!-- デバイス接続状態 -->
        <p v-if="viaVein" class="text-xs text-gray-500 text-center" data-testid="thermo-hub-label">
          {{ thermoHub.label.value }} につないだ体温計で測定してください
        </p>
        <div class="flex gap-6 justify-center text-sm">
          <span class="flex items-center gap-2">
            <span
              class="w-2.5 h-2.5 rounded-full"
              :class="thermometerConnected ? 'bg-green-500' : 'bg-gray-300'"
            />
            体温計
          </span>
          <span v-if="showBpUi" class="flex items-center gap-2">
            <span
              class="w-2.5 h-2.5 rounded-full"
              :class="bloodPressureConnected ? 'bg-green-500' : 'bg-gray-300'"
            />
            血圧計
          </span>
          <template v-else-if="!hideBpStatus">
            <span v-if="bpUiState === 'unused'" class="text-gray-400">
              血圧計: この端末では未使用
            </span>
            <span v-else-if="bpUiState === 'checking'" class="text-gray-400">
              血圧計: まだ確認できていません
            </span>
            <span v-else-if="bpUiState === 'unregistered'" class="text-amber-600">
              血圧計: 未確認 (この端末は端末登録されていません)
            </span>
            <span v-else class="text-amber-600">
              血圧計: 未確認 (設定を取得できませんでした)
            </span>
          </template>
        </div>
      </template>

        <!--
          測定値カード。3 つの分岐 (接続中 / 未接続 / 自動接続中) で共有する — 未接続でも今日の血圧と
          over の赤い警告 (遠隔点呼への切り替えの合図) は消さない (Refs ippoan/alc-app#987)。
          未接続のときは体温の枠を出さず、今日の血圧があるときだけ血圧の枠を出す
        -->
        <div
          v-if="gatewayConnected || (showBpUi && standBp)"
          class="grid gap-3"
          :class="gatewayConnected && showBpUi ? 'grid-cols-2' : 'grid-cols-1'"
        >
          <!-- 体温 -->
          <div
            v-if="gatewayConnected"
            data-testid="temperature-tile"
            class="rounded-xl p-4 text-center"
            :class="latestTemperature
              ? (temperatureOver ? OVER_CARD_CLASS : 'bg-green-50 border border-green-200')
              : 'bg-gray-50 border border-gray-200'"
          >
            <p class="text-xs text-gray-500 mb-1">体温</p>
            <template v-if="latestTemperature">
              <p
                class="text-2xl font-mono font-bold"
                :class="temperatureOver ? OVER_VALUE_CLASS : 'text-green-700'"
              >
                {{ latestTemperature.value.toFixed(1) }}
                <span class="text-sm font-normal">&#8451;</span>
              </p>
              <p v-if="temperatureOver && !standBpOverShown" data-testid="temperature-over" class="mt-1 text-xs font-semibold text-red-700">
                {{ overNotice }}
              </p>
            </template>
            <p v-else class="text-lg text-gray-300">--.-</p>
          </div>

          <!-- 血圧 (機器から届いた値。無ければ測定台で測った今日の血圧。Refs ippoan/alc-app#987) -->
          <div
            v-if="showBpUi"
            class="rounded-xl p-4 text-center"
            :class="latestBloodPressure
              ? 'bg-blue-50 border border-blue-200'
              : standBp
                ? (standBp.over ? OVER_CARD_CLASS : 'bg-blue-50 border border-blue-200')
                : 'bg-gray-50 border border-gray-200'"
          >
            <p class="text-xs text-gray-500 mb-1">血圧</p>
            <template v-if="latestBloodPressure">
              <p class="text-2xl font-mono font-bold text-blue-700">
                {{ latestBloodPressure.systolic }}<span class="text-sm font-normal">/</span>{{ latestBloodPressure.diastolic }}
              </p>
              <p v-if="latestBloodPressure.pulse" class="text-xs text-gray-500 mt-0.5">
                脈拍 {{ latestBloodPressure.pulse }} bpm
              </p>
            </template>
            <div v-else-if="standBp" data-testid="stand-bp">
              <p
                class="text-2xl font-mono font-bold"
                :class="standBp.over ? OVER_VALUE_CLASS : 'text-blue-700'"
              >
                {{ standBp.systolic }}<span class="text-sm font-normal">/</span>{{ standBp.diastolic }}
              </p>
              <p class="text-xs text-gray-500 mt-0.5">{{ standBpTime }} 測定 (測定台)</p>
              <p v-if="standBp.pulse" class="text-xs text-gray-500 mt-0.5">
                脈拍 {{ standBp.pulse }} bpm
              </p>
              <p v-if="standBp.over" data-testid="stand-bp-over" class="mt-1 text-xs font-semibold text-red-700">
                {{ overNotice }}
              </p>
            </div>
            <p v-else class="text-lg text-gray-300">---/---</p>
          </div>
        </div>

      <!-- 許容外の数え下げ (自動点呼のとき。体温計がつながっていなくても出す) -->
      <div v-if="countingDown && vitalsLeft !== null" data-testid="vitals-countdown" class="flex flex-col gap-3">
        <p data-testid="vitals-countdown-text" class="text-base font-bold text-red-700 text-center">
          あと {{ vitalsLeft }} 秒で{{ vitalsActionLabel }}
        </p>
        <button
          data-testid="vitals-send-now"
          class="w-full px-4 py-3 rounded-xl font-medium text-sm bg-blue-600 text-white hover:bg-blue-700 transition-colors"
          @click="sendVitals(false)"
        >
          {{ VITALS_ACTION_BUTTONS[vitalsAction] }}
        </button>
        <button
          v-if="vitalsAction === 'interrupt'"
          data-testid="vitals-send-remote"
          class="w-full px-4 py-3 rounded-xl font-medium text-sm bg-white border-2 border-blue-600 text-blue-700 hover:bg-blue-50 transition-colors"
          @click="sendVitals(true)"
        >
          遠隔点呼へ移行
        </button>
      </div>

      <template v-if="gatewayConnected">
        <!-- 携帯のアプリは、この画面が見えている間だけ体温計・血圧計を探す -->
        <div v-if="needsSearch" class="flex flex-col items-center gap-2">
          <p v-if="!error" role="status" data-testid="ble-searching" class="text-sm text-blue-600">
            探しています。体温計・血圧計で測ってください
          </p>
          <button
            data-testid="ble-search"
            class="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm hover:bg-blue-700 transition-colors"
            @click="resetGateway"
          >
            もう一度探す
          </button>
        </div>

        <!-- 体温が届かないときの案内 (体温計のエラーは BLE に来ないことがあるので時間で出す) -->
        <p
          v-if="temperatureMissing"
          role="alert"
          data-testid="temperature-missing"
          class="rounded-xl border-2 border-red-300 bg-red-50 p-4 text-base font-bold text-red-700"
        >
          体温が届いていません。体温計に数字のエラーが出ていたら、冷えている可能性があります。暖かい所に置いてから測り直してください。
        </p>
        <p
          v-else-if="!hasMedicalData"
          class="text-sm text-gray-400 text-center"
        >
          {{ standBp ? '体温計で測定するとデータが表示されます' : '医療機器で測定するとデータが表示されます' }}
        </p>

        <!--
          体温だけ届いて血圧を待っている間の案内 (自動で進む条件 autoNextReady と同じ見方)。
          今日の血圧を枠に出しているときは「待っています」と食い違うので出さない (Refs ippoan/alc-app#987)
        -->
        <p
          v-if="showBpUi && latestTemperature && !latestBloodPressure && !standBp"
          class="text-sm text-blue-600 text-center"
          data-testid="bp-waiting-note"
        >
          血圧の測定を待っています。血圧を測ると自動で次へ進みます
        </p>

        <!-- 再測定ボタン (読み値をクリアして測り直す) -->
        <button
          v-if="hasMedicalData"
          class="px-3 py-1.5 bg-amber-50 text-amber-700 border border-amber-200 rounded-lg text-xs hover:bg-amber-100 transition-colors mx-auto"
          @click="handleRescan"
        >
          測り直す
        </button>

        <!-- エラー -->
        <p v-if="error" class="text-sm text-red-600 text-center">{{ error }}</p>

        <!--
          アクションボタン。「次へ」は体温が届くまで押せない — 体温は毎回測る (業務前 七)。血圧だけでは進めない
          (サーバーも体温の無い送信を 400 `temperature_required` で断る。要件 18。Refs ippoan/alc-app#724)
        -->
        <div v-if="!countingDown" class="flex gap-3">
          <button
            class="flex-1 px-4 py-3 rounded-xl font-medium text-sm transition-colors"
            :class="latestTemperature
              ? 'bg-blue-600 text-white hover:bg-blue-700'
              : 'bg-gray-200 text-gray-500 cursor-not-allowed'"
            :disabled="!latestTemperature"
            data-testid="medical-next"
            @click="handleNext"
          >
            次へ
          </button>
          <button
            v-if="allowSkip"
            class="px-4 py-3 bg-gray-100 text-gray-600 rounded-xl font-medium text-sm hover:bg-gray-200 transition-colors"
            @click="handleSkip"
          >
            スキップ
          </button>
        </div>
      </template>
  </div>
</template>
