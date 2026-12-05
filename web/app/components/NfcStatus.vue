<script setup lang="ts">
import type { NfcReadEvent, NfcLicenseReadEvent, NfcReadSource } from '~/types'
import { parseLicenseExpiryDate, checkLicenseExpiry, formatExpiryDate, expiryTone, EXPIRY_TONE_CLASS, type LicenseExpiryStatus } from '~/utils/license'
import { isWebSerialSupported } from '~/utils/webserial'
import { nfcAliveState } from '~/utils/nfc-alive'
import { cardEventLookupId } from '~/composables/useAlarmDevice'

const props = defineProps<{
  /** 縦を詰めた表示 (血圧測定で指静脈のボタンと横に並べるとき。Refs ippoan/alc-app#436) */
  compact?: boolean
  /**
   * 運転免許証だけを受ける画面か。true のとき、USB の機体で読んだ社員証などの IC カード
   * (`EVT TIMECARD` の FeliCa / NFC-A) には「受け付けていません」と出す (機体は読めた音を鳴らすので、
   * 黙っていると画面が壊れたように見える)。IC カードを自分で受ける画面 (通常点呼・血圧測定・
   * 運行管理者の入口) は付けない
   */
  licenseOnly?: boolean
  /**
   * 画面確認: 免許証を読んだ直後の表示 (緑の枠・読み取り・有効期限) を見本の値で出す。
   * 値は有効期限の状態。機器からは何も受けない
   */
  previewRead?: LicenseExpiryStatus | null
}>()

const emit = defineEmits<{
  /**
   * `source` は「誰が読んだか」(Refs ippoan/rust-alc-api#644)。
   * `'cores3'` ならサーバ側で打刻が既に記録されているので、受け手は重ねて打たない。
   *
   * `cardType` は**免許証イベントから作られた読み取りにだけ**載る (Refs ippoan/alc-app#387)。
   * その read 自身の値で、前の読み取りのものではない。
   */
  read: [employeeId: string, expiryDate?: Date, source?: NfcReadSource, cardType?: NfcReadEvent['card_type']]
}>()

const { isConnected, error, readers, bridgeVersion, connect, onRead, onLicenseRead } = useNfcReader()
const { latestVersion, checkLatestVersion, isUpdateAvailable } = useNfcBridgeUpdate()
const { isCheckingKioskAccess } = useKioskAccess()

// WebSerial の初回許可はユーザー操作が要る (CoreS3 / 測定台の Atom S3 / Vein Station 直結の
// ポート選択。ピッカーは arbiter が共有するので、どの機体の requestPort() でも同じ)
const coreS3 = useCoreS3Serial()
const canUseSerial = isWebSerialSupported()
// USB 直結で NFC リーダーが繋がっているか。ブリッジの接続状態とは別 (下の案内の条件)。
// 測定台に CoreS3 は挿さらず Atom S3 だけが挿さる (Refs ippoan/alc-app#353)。Vein Station の
// Port A の NFC ユニットも同じ (Refs ippoan/alc-app#436)
const { nfc: nfcHub } = useUsbHub()
const isDirectConnected = nfcHub.isConnected
// 血圧測定台として開いた画面か。判定は `useBpStationMode` 1 か所 (Refs ippoan/alc-app#368) —
// URL の `?station=bp` だけでなく端末の名乗り (`DEVICE bp-station`) も見る。
// 未接続案内で名指しする端末が違うので、ここで出し分ける
const { isBpStation } = useBpStationMode()
const isRequestingPort = ref(false)
async function requestSerialPort() {
  isRequestingPort.value = true
  try {
    await coreS3.requestPort()
  }
  finally {
    isRequestingPort.value = false
  }
}

const lastReadId = ref<string | null>(null)
const readAnimation = ref(false)
const licenseExpiryDate = ref<Date | null>(null)
const licenseExpiryStatus = ref<LicenseExpiryStatus | null>(null)

/** 画面確認の見本の有効期限 (今日からの日数) */
const PREVIEW_EXPIRY_DAYS: Record<LicenseExpiryStatus, number> = { valid: 1000, expiring_soon: 20, expired: -10 }
watch(() => props.previewRead, (status) => {
  if (!status) {
    lastReadId.value = null
    readAnimation.value = false
    licenseExpiryDate.value = null
    licenseExpiryStatus.value = null
    return
  }
  const expiry = new Date()
  expiry.setDate(expiry.getDate() + PREVIEW_EXPIRY_DAYS[status])
  lastReadId.value = '見本-0123456789'
  readAnimation.value = true
  licenseExpiryDate.value = expiry
  licenseExpiryStatus.value = status
}, { immediate: true })

const showUpdateBanner = computed(() => {
  if (isAndroidApp.value) return false
  if (!isConnected.value || !latestVersion.value) return false
  // USB 直結 (CoreS3 / 測定台の Atom S3 / Vein Station) にブリッジは要らない
  if (isDirectConnected.value) return false
  // version 未送信（旧ブリッジ）→ 常にアップデート促す
  if (!bridgeVersion.value) return true
  return isUpdateAvailable(bridgeVersion.value)
})

// 接続したら最新バージョンをチェック
watch(isConnected, async (connected) => {
  if (connected) {
    await checkLatestVersion()
  }
})

onMounted(() => {
  connect()
})

/**
 * **空のままにする。ここでポートを手放さないこと** (Refs ippoan/rust-alc-api#644)。
 *
 * この component の unmount は「画面が切り替わった」だけで、アプリは生きている。
 * ここで `coreS3.release()` すると arbiter が 10 秒後に開き直し
 * (`useSerialArbiter` の `RESCAN_INTERVAL`)、**その open が ESP32-S3 を
 * 再起動させうる**。ポートを BLE ゲートウェイと共有しているので手放さない、という
 * `useCoreS3Serial` の方針とも揃う。
 *
 * ページ自体を閉じる / 読み込み直すときの後始末は
 * `closeArbitratedPortsForUnload()` が `app.vue` の pagehide/beforeunload で行う。
 */
onBeforeUnmount(() => {
})

onLicenseRead((event: NfcLicenseReadEvent) => {
  if (event.expiry_date && event.card_type === 'driver_license') {
    const expiry = parseLicenseExpiryDate(event.expiry_date)
    licenseExpiryDate.value = expiry
    licenseExpiryStatus.value = expiry ? checkLicenseExpiry(expiry) : null
  } else {
    licenseExpiryDate.value = null
    licenseExpiryStatus.value = null
  }
})

/** 免許証だけを受ける画面で、免許証以外の IC カードをかざしたときの案内 */
const IC_NOT_ACCEPTED_MESSAGE = '免許証以外の IC カードは受け付けていません。運転免許証をタッチしてください'
/** 案内を出しておく時間 (ms)。次に免許証を読めばその時点で消す */
const IC_NOT_ACCEPTED_SHOW_MS = 8000
const icNotAccepted = ref(false)
let icNotAcceptedTimer: ReturnType<typeof setTimeout> | null = null
function clearIcNotAccepted() {
  if (icNotAcceptedTimer !== null) clearTimeout(icNotAcceptedTimer)
  icNotAcceptedTimer = null
  icNotAccepted.value = false
}
// 受け口は免許証だけの画面でだけ張る (この値は画面ごとに決まっていて途中で変わらない)
const offIcCard = props.licenseOnly
  ? nfcHub.onEvent((name, args) => {
    if (name !== 'TIMECARD' || !cardEventLookupId(name, args)) return
    clearIcNotAccepted()
    icNotAccepted.value = true
    icNotAcceptedTimer = setTimeout(clearIcNotAccepted, IC_NOT_ACCEPTED_SHOW_MS)
  })
  : null
onUnmounted(() => {
  offIcCard?.()
  clearIcNotAccepted()
})

onRead((event: NfcReadEvent) => {
  clearIcNotAccepted()
  lastReadId.value = event.employee_id
  readAnimation.value = true
  emit('read', event.employee_id, licenseExpiryDate.value ?? undefined, event.source, event.card_type)

  setTimeout(() => {
    readAnimation.value = false
  }, 1500)
})

// Vein Station の NFC の読み取りが回っているか (`EVT NFC_ALIVE` が途絶えたら止まった)。
// 途絶えは時間で決まるので 5 秒ごとに見直す
const veinSerial = useVeinSerial()
const aliveNow = ref(Date.now())
let aliveTimer: ReturnType<typeof setInterval> | null = null
onMounted(() => { aliveTimer = setInterval(() => { aliveNow.value = Date.now() }, 5000) })
onBeforeUnmount(() => { if (aliveTimer) clearInterval(aliveTimer) })
const nfcAlive = computed(() => veinSerial.isConnected.value
  ? nfcAliveState(veinSerial.nfcAliveAt?.value ?? null, aliveNow.value, veinSerial.nfcInitNgAt?.value ?? null)
  : 'unknown')
// 赤にする (NFC が止まった・ユニットが見つからない)
const nfcStalled = computed(() => nfcAlive.value === 'stale' || nfcAlive.value === 'missing')

const statusText = computed(() => {
  // 起動時の CoreS3 探索中 (上限 3 秒) は「未検出」と確定させない (Refs #238)
  if (isCheckingKioskAccess.value) return '確認中…'
  if (error.value) return error.value
  if (!isConnected.value) return 'NFC リーダー未接続'
  if (nfcAlive.value === 'missing') return 'NFC 未検出 (NFC ユニットの配線・電源を確認してください)'
  if (nfcAlive.value === 'stale') return 'NFC 応答なし (端末が自動で再起動します)'
  if ((readers.value?.length ?? 0) === 0) return 'NFC リーダー未検出'
  return 'NFC 待機中'
})

// KYOCERA NFC位置ガイド
const { isAndroidApp, deviceModel } = useFingerprint()
const KYOCERA_MODELS = ['KC-T305CN', 'KC-305CN', 'KYT35', 'A404KC', 'KC-T306']
const isKyoceraTablet = computed(() => {
  if (!deviceModel.value) return false
  return KYOCERA_MODELS.some(m => deviceModel.value!.includes(m))
})
const showNfcGuide = ref(false)
</script>

<template>
  <div class="flex flex-col gap-3">
    <!-- 接続ステータス (title: 見出しを同じ行の左に置く。状態は右に寄る) -->
    <div class="flex items-center gap-2 text-sm">
      <slot name="title" />
      <span
        class="w-3 h-3 rounded-full"
        :class="{
          'bg-red-500': !isConnected || nfcStalled,
          'bg-yellow-500': isConnected && !nfcStalled && (readers?.length ?? 0) === 0,
          'bg-green-500': isConnected && !nfcStalled && (readers?.length ?? 0) > 0,
        }"
      />
      <span class="text-gray-600">{{ statusText }}</span>
    </div>

    <!-- カードタッチエリア -->
    <div
      class="flex flex-col items-center justify-center border-2 border-dashed rounded-2xl transition-colors"
      :class="{
        'p-8': !compact,
        'px-3 py-4': compact,
        'border-gray-300 bg-gray-50': !readAnimation,
        'border-green-400 bg-green-50': readAnimation,
      }"
    >
      <svg xmlns="http://www.w3.org/2000/svg" class="text-gray-400" :class="compact ? 'w-8 h-8 mb-1' : 'w-12 h-12 mb-3'" fill="none" viewBox="0 0 24 24" stroke="currentColor">
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M2.25 8.25h19.5M2.25 9h19.5m-16.5 5.25h6m-6 2.25h3m-3.75 3h15a2.25 2.25 0 002.25-2.25V6.75A2.25 2.25 0 0019.5 4.5h-15a2.25 2.25 0 00-2.25 2.25v10.5A2.25 2.25 0 004.5 19.5z" />
      </svg>
      <p class="text-gray-500 font-medium" :class="{ 'text-sm text-center': compact }">
        NFC カードをタッチしてください
      </p>
      <button
        v-if="isKyoceraTablet"
        class="mt-2 px-3 py-1.5 bg-blue-100 text-blue-700 text-xs font-medium rounded-lg hover:bg-blue-200 transition-colors"
        @click="showNfcGuide = true"
      >
        NFC 位置ガイド
      </button>
      <NfcPositionGuide v-model:visible="showNfcGuide" />
      <p v-if="icNotAccepted" data-testid="nfc-ic-not-accepted" class="mt-2 text-sm font-medium text-center text-red-600">
        {{ IC_NOT_ACCEPTED_MESSAGE }}
      </p>
      <p v-if="lastReadId" class="mt-2 text-green-600 font-mono text-sm">
        読み取り: {{ lastReadId }}
      </p>
      <!-- 免許証有効期限 -->
      <div v-if="licenseExpiryDate" class="mt-2 text-sm">
        <p class="text-gray-600">
          免許証有効期限: {{ formatExpiryDate(licenseExpiryDate) }}
        </p>
        <p
          v-if="licenseExpiryStatus === 'expired'"
          class="mt-1 px-3 py-1 font-medium"
          :class="EXPIRY_TONE_CLASS.text[expiryTone('expired').tone]"
        >
          免許証の有効期限が切れています
        </p>
        <p
          v-if="licenseExpiryStatus === 'expiring_soon'"
          class="mt-1 px-3 py-1 font-medium"
          :class="EXPIRY_TONE_CLASS.text[expiryTone('expiring_soon').tone]"
        >
          免許証の有効期限が近づいています
        </p>
      </div>
    </div>

    <!-- 未接続時の案内 -->
    <!-- USB 直結 (WebSerial): 常駐アプリは要らない。NFC ブリッジの接続状態とは切り離す —
         NFC ブリッジ (bridge/Android) が繋がっていても機体の USB 許可はまだかもしれない。
         測定台では CoreS3 ではなく Atom S3 が挿さるので、名指しする端末を出し分ける -->
    <template v-if="canUseSerial && !isDirectConnected && !isCheckingKioskAccess">
      <div class="flex flex-col items-center gap-2">
        <p v-if="isBpStation" class="text-sm text-center text-gray-500">
          測定台の ATOM S3 (VoiceS3R) が USB でつながっているか確認してください。<br>
          初めて使う端末では、下のボタンで USB デバイスの使用を許可してください。
        </p>
        <p v-else class="text-sm text-center text-gray-500">
          NFC リーダーをつないだ機体 (CoreS3 / Vein Station) が USB でつながっているか確認してください。<br>
          初めて使う端末では、下のボタンで USB デバイスの使用を許可してください。
        </p>
        <button
          class="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm hover:bg-blue-700 transition-colors disabled:bg-gray-300"
          :disabled="isRequestingPort"
          @click="requestSerialPort"
        >
          USB デバイスを選択
        </button>
      </div>
    </template>
    <!-- WebSerial が使えない環境は従来の NFC ブリッジ -->
    <p v-else-if="!isConnected && !isAndroidApp" class="text-sm text-center text-gray-500">
      NFC ブリッジがインストールされていない場合は
      <a
        href="https://github.com/yhonda-ohishi-alc/rust-nfc-bridge/releases/latest"
        target="_blank"
        rel="noopener noreferrer"
        class="text-blue-600 underline hover:text-blue-800"
      >こちらからダウンロード</a>
    </p>

    <!-- NFC ブリッジ更新通知 -->
    <p v-if="showUpdateBanner" class="text-sm text-center text-amber-600">
      NFC ブリッジの新しいバージョン (v{{ latestVersion }}) があります。
      <a
        href="https://github.com/yhonda-ohishi-alc/rust-nfc-bridge/releases/latest"
        target="_blank"
        rel="noopener noreferrer"
        class="text-blue-600 underline hover:text-blue-800"
      >こちらからアップデート</a>
      <span v-if="bridgeVersion" class="text-gray-400 text-xs ml-1">(現在: v{{ bridgeVersion }})</span>
    </p>

    <!-- エラー表示 -->
    <p v-if="error" class="text-red-500 text-sm text-center">
      {{ error }}
    </p>
  </div>
</template>
