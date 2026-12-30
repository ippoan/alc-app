<script setup lang="ts">
import QRCode from 'qrcode'
import type { Device, DeviceRegistrationRequest, SeatAlarmDelivery } from '~/types'
import {
  listDevices, listPendingDeviceRegistrations,
  createDeviceUrlToken, createPermanentQr, createDeviceOwnerToken,
  approveDevice, rejectDevice, testFcmAll, triggerUpdate,
  stopSeatAlarms, listSeatAlarmDeliveries,
} from '~/utils/api'
import type { TestFcmAllResult } from '~/utils/api'
import { formatJst } from '~/utils/cam-clips'
import { isDeveloperGoogleLogin } from '~/utils/alert-mail-developers'
import { signalingCallUrl } from '~/utils/signaling-call-url'

const { user, accessToken } = useAuth()
const isDeveloper = computed(() => isDeveloperGoogleLogin(user.value?.email))
const registrationMode = ref<'dev' | 'owner'>('dev')

// この端末をキオスクにする (#434 P1 / 方式1): ログイン中の access token で
// device-kiosk credential を self-pair し端末に保存する。ログアウト後この端末は
// device 認証 (/api/proxy) で動作し、通常の管理者セッションとは分離される。
const { hasKioskCredential, setupAsKiosk } = useDeviceToken()
const kioskName = ref('')
const kioskSetupBusy = ref(false)
const kioskSetupMsg = ref('')
// キオスクの鍵に dev_device を付けるか (Refs ippoan/alc-app#387)。開発者にだけ出す。
// 下の registrationMode (アプリの更新の受け取り方) とは別物なので state を分ける。
const kioskRecordsDev = ref(false)
async function setupThisAsKiosk() {
  const token = accessToken.value
  if (!token) {
    kioskSetupMsg.value = 'ログインが必要です'
    return
  }
  kioskSetupBusy.value = true
  kioskSetupMsg.value = ''
  const devDevice = isDeveloper.value && kioskRecordsDev.value
  const result = await setupAsKiosk(token, kioskName.value.trim() || 'kiosk', { devDevice })
  kioskSetupBusy.value = false
  if (result === 'dev_forbidden') {
    kioskSetupMsg.value = '開発用のキオスクは開発者の Google ログインでだけ作れます'
  } else if (result) {
    kioskSetupMsg.value = devDevice
      ? 'この端末を開発用のキオスクに設定しました (記録は本番の記録に入りません)。ログアウトしても、この端末はキオスクとして使えます。'
      : 'この端末をキオスクに設定しました。ログアウトしても、この端末はキオスクとして使えます。'
  } else {
    kioskSetupMsg.value = 'キオスク設定に失敗しました'
  }
}

const devices = ref<Device[]>([])
const pending = ref<DeviceRegistrationRequest[]>([])
const loading = ref(false)
const error = ref('')

// 承認待ち = qr_permanent のみ (url は即承認なので除外)
const pendingForApproval = computed(() =>
  pending.value.filter(r => r.flow_type === 'qr_permanent')
)
// QR一時/URL生成済み未使用トークン
const pendingUrlTokens = computed(() =>
  pending.value.filter(r => r.flow_type === 'url')
)

// URL トークン生成
const urlTokenName = ref('')
const generatedUrl = ref('')
const urlCopied = ref(false)

// QR一時生成
const qrTempName = ref('')
const qrTempCode = ref('')
const qrTempDataUrl = ref('')
const qrTempDeviceName = ref('')

// QR永久生成
const permanentQrName = ref('')
const permanentQrCode = ref('')
const permanentQrDataUrl = ref('')

// Device Owner プロビジョニング
const doDeviceName = ref('')
const doWifiSsid = ref(localStorage.getItem('do_wifi_ssid') || '')
const doWifiPassword = ref(localStorage.getItem('do_wifi_password') || '')
const doWifiSecurity = ref(localStorage.getItem('do_wifi_security') || 'WPA')

watch(doWifiSsid, v => localStorage.setItem('do_wifi_ssid', v))
watch(doWifiPassword, v => localStorage.setItem('do_wifi_password', v))
watch(doWifiSecurity, v => localStorage.setItem('do_wifi_security', v))
const doIncludeApk = ref(true)
const doProvisioningQrDataUrl = ref('')
const doRegistrationCode = ref('')
// APK 署名証明書の SHA-256 (URL-safe base64)。鍵を替えたら assetlinks.json と一緒に直す (2026-12-28 に替えた)
const APK_SIGNATURE_CHECKSUM = 'ctlqGrt2oh9msYEHueUxfNd3Nz2lUq8Xp1vH5sZ9lCc'
const apkDownloadUrl = 'https://ippoan.github.io/AlcoholChecker/app-release.apk'

// QR 拡大モーダル
const zoomedQrSrc = ref('')

// APK 最新バージョン取得
const latestApkVersion = ref('')
onMounted(async () => {
  try {
    const res = await fetch('https://api.github.com/repos/yhonda-ohishi-alc/AlcoholChecker/releases/latest')
    if (res.ok) {
      const data = await res.json()
      latestApkVersion.value = data.tag_name || data.name || ''
    }
  } catch { /* ignore */ }
})

/** 後から始めた読み直しだけを一覧に入れる (先に始めた分は、行で変えた設定より古いことがある) */
let refreshSeq = 0
async function refresh() {
  const seq = ++refreshSeq
  loading.value = true
  error.value = ''
  try {
    const [d, p] = await Promise.all([listDevices('tenko-monitor'), listPendingDeviceRegistrations('tenko-monitor')])
    if (seq !== refreshSeq) return
    devices.value = d
    pending.value = p
    fetchWatchers()
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'データの取得に失敗しました'
  } finally {
    if (seq === refreshSeq) loading.value = false
  }
}

/** 行で変えた設定を先に一覧へ入れてから読み直す */
function onDeviceChanged(id: string, patch: Partial<Device>) {
  devices.value = devices.value.map(d => d.id === id ? { ...d, ...patch } : d)
  return refresh()
}

function deviceFlags() {
  if (!isDeveloper.value) return { is_device_owner: true }
  return registrationMode.value === 'dev' ? { is_dev_device: true } : { is_device_owner: true }
}

async function handleCreateUrlToken() {
  try {
    const res = await createDeviceUrlToken(urlTokenName.value || undefined, deviceFlags())
    generatedUrl.value = `${window.location.origin}${res.registration_url}`
    urlTokenName.value = ''
    urlCopied.value = false
    await refresh()
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'トークン生成に失敗しました'
  }
}

async function copyUrl() {
  await navigator.clipboard.writeText(generatedUrl.value)
  urlCopied.value = true
  setTimeout(() => { urlCopied.value = false }, 2000)
}

async function handleCreateQrTemp() {
  try {
    const res = await createDeviceUrlToken(qrTempName.value || undefined, deviceFlags())
    qrTempCode.value = res.registration_code
    qrTempDeviceName.value = qrTempName.value || ''
    const claimUrl = `${window.location.origin}${res.registration_url}`
    qrTempDataUrl.value = await QRCode.toDataURL(claimUrl, { width: 400, margin: 2 })
    qrTempName.value = ''
    await refresh()
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'QR生成に失敗しました'
  }
}

async function handleCreatePermanentQr() {
  try {
    const res = await createPermanentQr(permanentQrName.value || undefined, deviceFlags())
    permanentQrCode.value = res.registration_code
    const claimUrl = `${window.location.origin}/device-claim?token=${res.registration_code}`
    permanentQrDataUrl.value = await QRCode.toDataURL(claimUrl, { width: 400, margin: 2 })
    permanentQrName.value = ''
    await refresh()
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'QR生成に失敗しました'
  }
}

async function handleCreateDeviceOwnerQr() {
  try {
    const res = await createDeviceOwnerToken(doDeviceName.value || undefined, {
      is_dev_device: isDeveloper.value && registrationMode.value === 'dev',
    })
    doRegistrationCode.value = res.registration_code

    const provisioningJson: Record<string, unknown> = {
      'android.app.extra.PROVISIONING_DEVICE_ADMIN_COMPONENT_NAME':
        'com.example.alcoholchecker/com.example.alcoholchecker.admin.AppDeviceAdminReceiver',
      'android.app.extra.PROVISIONING_SKIP_ENCRYPTION': true,
      'android.app.extra.PROVISIONING_ADMIN_EXTRAS_BUNDLE': {
        registration_code: res.registration_code,
        device_name: doDeviceName.value || '',
        is_dev_device: isDeveloper.value && registrationMode.value === 'dev' ? 'true' : 'false',
      },
    }
    // APK ダウンロード + 署名チェックサム (署名鍵が同じなら不変)
    if (doIncludeApk.value) {
      provisioningJson['android.app.extra.PROVISIONING_DEVICE_ADMIN_PACKAGE_DOWNLOAD_LOCATION'] = apkDownloadUrl
      provisioningJson['android.app.extra.PROVISIONING_DEVICE_ADMIN_SIGNATURE_CHECKSUM'] = APK_SIGNATURE_CHECKSUM
    }
    // Wi-Fi (オプション)
    if (doWifiSsid.value) {
      provisioningJson['android.app.extra.PROVISIONING_WIFI_SSID'] = doWifiSsid.value
      provisioningJson['android.app.extra.PROVISIONING_WIFI_SECURITY_TYPE'] = doWifiSecurity.value
      if (doWifiPassword.value) {
        provisioningJson['android.app.extra.PROVISIONING_WIFI_PASSWORD'] = doWifiPassword.value
      }
    }

    console.log('[Provisioning QR]', JSON.stringify(provisioningJson, null, 2))
    doProvisioningQrDataUrl.value = await QRCode.toDataURL(JSON.stringify(provisioningJson), { width: 600, margin: 2 })
    doDeviceName.value = ''
    await refresh()
  }
  catch (e) {
    error.value = e instanceof Error ? e.message : 'プロビジョニングQR生成に失敗しました'
  }
}

async function downloadQrPdf() {
  if (!permanentQrCode.value || !permanentQrDataUrl.value) return
  const { jsPDF } = await import('jspdf')
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' })

  doc.setFontSize(16)
  doc.text('ALC Device Registration', 105, 30, { align: 'center' })

  doc.addImage(permanentQrDataUrl.value, 'PNG', 55, 50, 100, 100)

  doc.setFontSize(10)
  doc.text(`Code: ${permanentQrCode.value}`, 105, 165, { align: 'center' })

  doc.setFontSize(9)
  doc.text('1. Scan QR or open URL on device', 105, 180, { align: 'center' })
  doc.text('2. Enter device name', 105, 188, { align: 'center' })
  doc.text('3. Wait for admin approval', 105, 196, { align: 'center' })

  doc.save(`device-qr-${permanentQrCode.value.slice(0, 8)}.pdf`)
}

async function handleApprove(id: string) {
  try {
    await approveDevice(id)
    await refresh()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '承認に失敗しました'
  }
}

async function handleReject(id: string) {
  try {
    await rejectDevice(id)
    await refresh()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '拒否に失敗しました'
  }
}

// 生成済みトークンのQR再表示用
const tokenQrUrls = ref<Record<string, string>>({})

async function toggleQr(code: string) {
  if (tokenQrUrls.value[code]) {
    delete tokenQrUrls.value[code]
    tokenQrUrls.value = { ...tokenQrUrls.value }
    return
  }
  const claimUrl = `${window.location.origin}/device-claim?token=${code}`
  tokenQrUrls.value[code] = await QRCode.toDataURL(claimUrl, { width: 400, margin: 2 })
}

const signalingUrl = useRuntimeConfig().public.signalingUrl as string || ''
/** アプリを開いている端末。聞けていない (ログインの無い席など) なら null */
const connectedDeviceIds = ref<Set<string> | null>(null)

async function fetchWatchers() {
  if (!signalingUrl) return
  try {
    const res = await fetch(signalingCallUrl(signalingUrl, '/watchers', accessToken.value))
    if (res.ok) {
      const data = await res.json() as { count: number; watchers: { deviceId: string }[] }
      connectedDeviceIds.value = new Set(data.watchers.map(w => w.deviceId).filter(id => id !== '(no tag)'))
    }
  } catch { /* ignore */ }
}

// 鳴っている席の警報を全部止める (Refs ippoan/alc-app#1340)。携帯ごとの入切・試しは DeviceRow
const seatAlarmStopping = ref(false)
const seatAlarmStopResult = ref<{ ok: boolean; message: string } | null>(null)

async function stopAllSeatAlarms() {
  seatAlarmStopping.value = true
  seatAlarmStopResult.value = null
  try {
    const { sent, errors } = await stopSeatAlarms()
    seatAlarmStopResult.value = errors > 0
      ? { ok: false, message: `${errors} 台に送れませんでした。鳴っている携帯で「止める」を押してください` }
      : sent > 0 ? { ok: true, message: '止める合図を送りました' } : { ok: false, message: '送れる携帯がありません' }
  } catch {
    seatAlarmStopResult.value = { ok: false, message: '送れませんでした。もう一度押してください' }
  } finally {
    seatAlarmStopping.value = false
  }
}

// 警報と呼び出しの記録: 開いたときに 1 回読み、後は「読み直す」を押したときだけ (自動では読み直さない)
const deliveries = ref<SeatAlarmDelivery[]>([])
const deliveriesLoading = ref(false)
const deliveriesError = ref('')

async function loadDeliveries() {
  deliveriesLoading.value = true
  deliveriesError.value = ''
  try {
    deliveries.value = await listSeatAlarmDeliveries()
  } catch {
    deliveriesError.value = '記録を読めませんでした。「読み直す」を押してください'
  } finally {
    deliveriesLoading.value = false
  }
}
onMounted(loadDeliveries)

const CALL_RESULTS: Record<NonNullable<SeatAlarmDelivery['result']>, string> = {
  answered: '出た',
  answered_elsewhere: 'ほかの端末が出た',
  rejected: '拒否',
  missed: '不在',
  gone: '相手が切った',
}

/** 記録 1 行の、警報と呼び出しで言い方が変わる欄 */
function deliveryView(d: SeatAlarmDelivery) {
  const call = d.kind === 'call'
  const seat = d.seat_id === '*' ? 'すべて' : d.seat_id === 'test' ? '警報の試し' : d.seat_id
  const failed = d.sent_ok === false ? ' (送れませんでした)' : ''
  return {
    // 呼び出しの seat_id は部屋の ID なので出さない
    seat: call ? '—' : d.label || seat,
    kind: call
      ? d.seat_id === 'test' ? '呼び出しの試し' : '呼び出し'
      : d.action === 'start' ? '警報の始まり' : '警報の停止',
    // 古いアプリは呼び出しが届いても知らせないので、「未着」と言わない
    received: d.received_at ? formatJst(d.received_at) : (call ? '知らせなし' : '未着') + failed,
    receivedClass: d.received_at ? '' : call ? 'text-gray-400' : 'text-red-600',
    result: !call ? '—' : d.result ? CALL_RESULTS[d.result] : '結果なし',
  }
}
const deliveryRows = computed(() => deliveries.value.map(d => ({ d, view: deliveryView(d) })))

/** 送ってから届くまでの秒 */
function deliverySeconds(d: SeatAlarmDelivery): string {
  if (!d.received_at) return '—'
  return `${(Math.max(0, Date.parse(d.received_at) - Date.parse(d.sent_at)) / 1000).toFixed(1)} 秒`
}

/** 全部に送る試しの失敗。押したボタンのそばに出す */
const testAllError = ref('')

// すべての端末の呼び出しを試す (アプリを開いている端末)
const testingAll = ref(false)
const testAllResults = ref<{ device_id: string; sent: boolean; blocked: boolean; reason: string }[]>([])

async function testCallAll() {
  if (!signalingUrl) {
    testAllError.value = '呼び出しを送れませんでした'
    return
  }
  if (!confirm('アプリを開いているすべての端末を鳴らします。ほかの営業所の端末にも届きます。よろしいですか?')) return
  testingAll.value = true
  testAllError.value = ''
  testAllResults.value = []
  try {
    const res = await fetch(signalingCallUrl(signalingUrl, '/test-call-all', accessToken.value), { method: 'POST' })
    if (res.ok) {
      const data = await res.json() as { ok: boolean; results: typeof testAllResults.value }
      testAllResults.value = data.results
      setTimeout(() => { testAllResults.value = [] }, 5000)
    } else {
      testAllError.value = '呼び出しを送れませんでした'
    }
  } catch {
    testAllError.value = '呼び出しを送れませんでした'
  } finally {
    testingAll.value = false
  }
}

// すべての端末の呼び出しを試す (通知の届く端末)
const fcmTestingAll = ref(false)
const fcmTestAllResults = ref<TestFcmAllResult[]>([])

async function testFcmCallAll() {
  if (!confirm('通知が届くすべての端末を鳴らします。ほかの営業所の端末にも届きます。よろしいですか?')) return
  fcmTestingAll.value = true
  testAllError.value = ''
  fcmTestAllResults.value = []
  try {
    const res = await testFcmAll()
    fcmTestAllResults.value = res.results
    setTimeout(() => { fcmTestAllResults.value = [] }, 5000)
  } catch {
    testAllError.value = '呼び出しを送れませんでした'
  } finally {
    fcmTestingAll.value = false
  }
}

// OTA 一括アップデート
const otaUpdating = ref(false)
const otaUpdateResults = ref<TestFcmAllResult[]>([])

async function triggerOtaUpdate() {
  otaUpdating.value = true
  otaUpdateResults.value = []
  try {
    const res = await triggerUpdate()
    otaUpdateResults.value = res.results
    setTimeout(() => { otaUpdateResults.value = [] }, 8000)
  } catch {
    error.value = 'OTAアップデートの送信に失敗しました'
  } finally {
    otaUpdating.value = false
  }
}

// 更新用 QR コード
const updateQrDataUrl = ref('')
const apkLatestUrl = 'https://github.com/ippoan/AlcoholChecker/releases/latest/download/app-release.apk'

async function showUpdateQr() {
  if (updateQrDataUrl.value) {
    updateQrDataUrl.value = ''
    return
  }
  updateQrDataUrl.value = await QRCode.toDataURL(apkLatestUrl, { width: 400, margin: 2 })
}

// アプリダウンロード QR (新規インストール用、常設表示)
const appDownloadQrDataUrl = ref('')
onMounted(async () => {
  appDownloadQrDataUrl.value = await QRCode.toDataURL(apkDownloadUrl, { width: 300, margin: 2 })
})

onMounted(() => refresh())
</script>

<template>
  <div class="space-y-6">
    <p v-if="error" class="text-red-600 text-sm">{{ error }}</p>

    <!-- Android アプリのダウンロード -->
    <div class="bg-white rounded-xl shadow-sm p-4">
      <h3 class="text-sm font-medium text-gray-800 mb-2">Android アプリのダウンロード</h3>
      <p class="text-xs text-gray-500 mb-3">端末カメラでQRを読み込むとAPKの直接ダウンロードが始まります (「提供元不明のアプリ」を許可してインストール)。</p>
      <div v-if="appDownloadQrDataUrl" class="text-center space-y-2">
        <img
          :src="appDownloadQrDataUrl"
          alt="Androidアプリダウンロード用QR"
          class="mx-auto cursor-pointer w-[180px]"
          @click="zoomedQrSrc = appDownloadQrDataUrl"
        />
        <p v-if="latestApkVersion" class="text-xs text-gray-500">最新バージョン: {{ latestApkVersion }}</p>
      </div>
    </div>

    <!-- この端末をキオスクにする (#434 P1 / 方式1) -->
    <div class="bg-white rounded-xl shadow-sm p-4">
      <h3 class="text-sm font-medium text-gray-800 mb-2">この端末をキオスクにする</h3>
      <p class="text-xs text-gray-500 mb-3">
        この端末を点呼のキオスクとして登録します。
        登録した後にログアウトしても、この端末はキオスクとして使えます。
      </p>
      <p v-if="hasKioskCredential" class="text-xs text-green-600 mb-2">
        ✓ この端末はキオスク設定済みです (もう一度押すと設定し直します)
      </p>
      <div class="flex gap-2 items-center">
        <input
          v-model="kioskName"
          type="text"
          placeholder="端末名 (任意)"
          class="flex-1 px-3 py-2 border border-gray-300 rounded-lg text-sm"
        >
        <button
          class="px-3 py-2 rounded-lg text-sm font-medium bg-indigo-600 text-white disabled:opacity-50"
          :disabled="kioskSetupBusy || !accessToken"
          @click="setupThisAsKiosk"
        >
          {{ kioskSetupBusy ? '設定中…' : 'キオスクにする' }}
        </button>
      </div>
      <label v-if="isDeveloper" class="flex items-center gap-2 text-xs text-gray-700 mt-2">
        <input v-model="kioskRecordsDev" type="checkbox" data-testid="kiosk-records-dev">
        記録を開発用にする (本番の記録に入りません)
      </label>
      <p v-if="kioskSetupMsg" class="text-xs mt-2 text-gray-700">{{ kioskSetupMsg }}</p>
    </div>

    <!-- 登録モード選択 (開発者のみ) -->
    <div v-if="isDeveloper" class="rounded-xl shadow-sm p-3" :class="registrationMode === 'dev' ? 'bg-indigo-50' : 'bg-amber-50'">
      <div class="flex gap-2 mb-2">
        <button
          class="px-3 py-1 rounded-lg text-xs font-medium"
          :class="registrationMode === 'dev' ? 'bg-indigo-600 text-white' : 'bg-white text-gray-600 border border-gray-300'"
          @click="registrationMode = 'dev'"
        >開発者用</button>
        <button
          class="px-3 py-1 rounded-lg text-xs font-medium"
          :class="registrationMode === 'owner' ? 'bg-amber-600 text-white' : 'bg-white text-gray-600 border border-gray-300'"
          @click="registrationMode = 'owner'"
        >Device Owner用</button>
      </div>
      <p class="text-xs" :class="registrationMode === 'dev' ? 'text-indigo-500' : 'text-amber-500'">
        {{ registrationMode === 'dev' ? 'GitHub Actions で即反映されるデバイスを登録します' : 'FCM で更新通知を受けるデバイスを登録します' }}
      </p>
    </div>
    <div v-else class="bg-amber-50 rounded-xl shadow-sm p-3">
      <p class="text-sm font-medium text-amber-700">Device Owner 用デバイス登録</p>
      <p class="text-xs text-amber-500">FCM で更新通知を受けるデバイスを登録します</p>
    </div>

    <!-- URL トークン生成 -->
    <div class="bg-white rounded-xl shadow-sm p-4">
      <h3 class="text-sm font-medium text-gray-800 mb-2">URL で端末登録 (即承認)</h3>
      <p class="text-xs text-gray-500 mb-3">URLを生成して端末に共有 (LINE等)。端末がURLを開いてデバイス名を入力すると即登録されます。有効期限24時間。</p>
      <div class="flex gap-2">
        <input
          v-model="urlTokenName"
          type="text"
          placeholder="デバイス名 (任意)"
          class="flex-1 px-3 py-2 border border-gray-300 rounded-lg text-sm"
        />
        <button
          class="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm hover:bg-blue-700 whitespace-nowrap"
          @click="handleCreateUrlToken"
        >
          URL生成
        </button>
      </div>
      <div v-if="generatedUrl" class="mt-3 bg-gray-50 rounded-lg p-3">
        <p class="text-xs text-gray-500 mb-1">端末にこのURLを共有してください:</p>
        <div class="flex gap-2 items-center">
          <code class="flex-1 text-xs text-gray-700 break-all">{{ generatedUrl }}</code>
          <button
            class="px-3 py-1 text-xs border border-gray-300 rounded hover:bg-white whitespace-nowrap"
            @click="copyUrl"
          >
            {{ urlCopied ? 'OK' : 'Copy' }}
          </button>
        </div>
      </div>
    </div>

    <!-- QR一時 (管理者がQR生成→端末スキャン) -->
    <div class="bg-white rounded-xl shadow-sm p-4">
      <h3 class="text-sm font-medium text-gray-800 mb-2">QRコードで端末登録 (即承認)</h3>
      <p class="text-xs text-gray-500 mb-3">QRコードを生成して端末にスキャンさせると即登録。有効期限24時間。</p>
      <div class="flex gap-2">
        <input
          v-model="qrTempName"
          type="text"
          placeholder="デバイス名 (任意)"
          class="flex-1 px-3 py-2 border border-gray-300 rounded-lg text-sm"
        />
        <button
          class="px-4 py-2 bg-green-600 text-white rounded-lg text-sm hover:bg-green-700 whitespace-nowrap"
          @click="handleCreateQrTemp"
        >
          QR生成
        </button>
      </div>
      <div v-if="qrTempDataUrl" class="mt-3 text-center space-y-2">
        <p v-if="qrTempDeviceName" class="text-sm font-medium text-gray-800">{{ qrTempDeviceName }}</p>
        <img :src="qrTempDataUrl" alt="QR Temp" class="mx-auto cursor-pointer w-[200px]" @click="zoomedQrSrc = qrTempDataUrl" />
        <p class="text-xs text-gray-500">Code: {{ qrTempCode.slice(0, 8) }}...</p>
      </div>

      <!-- 生成済みQR (未登録) -->
      <div v-if="pendingUrlTokens.length > 0" class="mt-4 border-t pt-3">
        <h4 class="text-xs font-medium text-gray-600 mb-2">生成済み・未登録 ({{ pendingUrlTokens.length }})</h4>
        <div class="space-y-2">
          <div v-for="req in pendingUrlTokens" :key="req.id" class="bg-gray-50 rounded-lg p-3">
            <div class="flex items-center justify-between">
              <div>
                <p class="text-sm text-gray-800">{{ req.device_name || '(名前なし)' }}</p>
                <p class="text-xs text-gray-400">{{ req.created_at?.slice(0, 16) }}</p>
              </div>
              <div class="flex gap-2">
                <button
                  class="px-3 py-1 text-xs border border-gray-300 rounded hover:bg-white"
                  @click="toggleQr(req.registration_code)"
                >
                  {{ tokenQrUrls[req.registration_code] ? 'QR非表示' : 'QR表示' }}
                </button>
                <button
                  class="px-3 py-1 border border-red-300 text-red-600 rounded text-xs hover:bg-red-50"
                  @click="handleReject(req.id)"
                >
                  取消
                </button>
              </div>
            </div>
            <div v-if="tokenQrUrls[req.registration_code]" class="mt-2 text-center">
              <img :src="tokenQrUrls[req.registration_code]" alt="QR" class="mx-auto cursor-pointer w-[200px]" @click="zoomedQrSrc = tokenQrUrls[req.registration_code] ?? ''" />
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- QR永久生成 -->
    <div class="bg-white rounded-xl shadow-sm p-4">
      <h3 class="text-sm font-medium text-gray-800 mb-2">QR永久コード (承認あり)</h3>
      <p class="text-xs text-gray-500 mb-3">印刷用QRを生成。端末がQRを読み取って申請後、管理者が下の「承認待ち」から承認すると登録完了。有効期限なし。</p>
      <div class="flex gap-2">
        <input
          v-model="permanentQrName"
          type="text"
          placeholder="デバイス名 (任意)"
          class="flex-1 px-3 py-2 border border-gray-300 rounded-lg text-sm"
        />
        <button
          class="px-4 py-2 bg-purple-600 text-white rounded-lg text-sm hover:bg-purple-700 whitespace-nowrap"
          @click="handleCreatePermanentQr"
        >
          QR生成
        </button>
      </div>
      <div v-if="permanentQrDataUrl" class="mt-3 text-center space-y-2">
        <img :src="permanentQrDataUrl" alt="Permanent QR" class="mx-auto cursor-pointer w-[200px]" @click="zoomedQrSrc = permanentQrDataUrl" />
        <p class="text-xs text-gray-500">Code: {{ permanentQrCode.slice(0, 8) }}...</p>
        <button
          class="px-4 py-2 bg-gray-700 text-white rounded-lg text-xs hover:bg-gray-800"
          @click="downloadQrPdf"
        >
          PDF保存
        </button>
      </div>
    </div>

    <!-- Device Owner プロビジョニング -->
    <div class="bg-white rounded-xl shadow-sm p-4">
      <h3 class="text-sm font-medium text-gray-800 mb-2">Device Owner プロビジョニング</h3>
      <p class="text-xs text-gray-500 mb-3">工場出荷リセット時にスキャンするQRを生成。アプリインストール+自動登録が行われます。</p>
      <div class="space-y-2">
        <input
          v-model="doDeviceName"
          type="text"
          placeholder="デバイス名 (任意)"
          class="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
        />
        <div class="flex gap-2">
          <input
            v-model="doWifiSsid"
            type="text"
            placeholder="Wi-Fi SSID"
            class="flex-1 px-3 py-2 border border-gray-300 rounded-lg text-sm"
          />
          <select
            v-model="doWifiSecurity"
            class="px-3 py-2 border border-gray-300 rounded-lg text-sm"
          >
            <option value="WPA">WPA/WPA2/WPA3</option>
            <option value="WEP">WEP</option>
            <option value="NONE">なし</option>
          </select>
        </div>
        <input
          v-if="doWifiSecurity !== 'NONE'"
          v-model="doWifiPassword"
          type="password"
          placeholder="Wi-Fi パスワード"
          class="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
        />
        <label class="flex items-center gap-2 text-xs text-gray-600">
          <input v-model="doIncludeApk" type="checkbox" />
          APK自動ダウンロード (外すと手動インストール)
        </label>
        <button
          class="w-full px-4 py-2 bg-indigo-600 text-white rounded-lg text-sm hover:bg-indigo-700"
          @click="handleCreateDeviceOwnerQr"
        >
          プロビジョニングQR生成
        </button>
      </div>
      <div v-if="doProvisioningQrDataUrl" class="mt-3 text-center space-y-2">
        <img :src="doProvisioningQrDataUrl" alt="Provisioning QR" class="mx-auto cursor-pointer w-[280px]" @click="zoomedQrSrc = doProvisioningQrDataUrl" />
        <p class="text-xs text-gray-500">Registration Code: {{ doRegistrationCode.slice(0, 8) }}...</p>
        <p v-if="latestApkVersion" class="text-xs text-gray-500">APK: {{ latestApkVersion }}</p>
        <p class="text-xs text-gray-400">端末を工場出荷リセットし、初期設定画面でこのQRをスキャンしてください</p>
        <details class="text-left">
          <summary class="text-xs text-gray-400 cursor-pointer">QR JSON</summary>
          <pre class="text-[10px] text-gray-500 bg-gray-50 p-2 rounded overflow-x-auto whitespace-pre-wrap break-all">APK: {{ apkDownloadUrl }}
Signature Checksum: {{ APK_SIGNATURE_CHECKSUM }}
Latest Release: {{ latestApkVersion || '取得中...' }}</pre>
        </details>
      </div>
    </div>

    <!-- 承認待ちリクエスト (QR永久のみ) -->
    <div v-if="pendingForApproval.length > 0" class="bg-white rounded-xl shadow-sm overflow-hidden">
      <div class="px-4 py-3 bg-yellow-50 border-b">
        <h3 class="text-sm font-medium text-yellow-800">承認待ち ({{ pendingForApproval.length }})</h3>
      </div>
      <div class="divide-y divide-gray-100">
        <div v-for="req in pendingForApproval" :key="req.id" class="px-4 py-3 flex items-center justify-between">
          <div>
            <p class="text-sm text-gray-800">{{ req.device_name || '(名前なし)' }}</p>
            <p class="text-xs text-gray-500">
              QR永久
              <span v-if="req.phone_number"> / {{ req.phone_number }}</span>
            </p>
          </div>
          <div class="flex gap-2">
            <button
              class="px-3 py-1 bg-green-600 text-white rounded text-xs hover:bg-green-700"
              @click="handleApprove(req.id)"
            >
              承認
            </button>
            <button
              class="px-3 py-1 border border-red-300 text-red-600 rounded text-xs hover:bg-red-50"
              @click="handleReject(req.id)"
            >
              拒否
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- デバイス一覧 -->
    <div class="bg-white rounded-xl shadow-sm overflow-hidden">
      <div class="px-4 py-3 bg-gray-50 border-b flex flex-wrap items-center justify-between gap-2">
        <h3 class="text-sm font-medium text-gray-800">登録済みデバイス ({{ devices.length }})</h3>
        <div class="flex gap-2 items-center">
          <button
            class="px-3 py-1 text-xs rounded"
            :class="otaUpdating
              ? 'bg-yellow-100 text-yellow-700'
              : 'bg-orange-500 text-white hover:bg-orange-600'"
            :disabled="otaUpdating"
            @click="triggerOtaUpdate"
          >
            {{ otaUpdating ? '送信中...' : '一括アップデート' }}
          </button>
          <button
            class="px-3 py-1 text-xs rounded"
            :class="updateQrDataUrl
              ? 'bg-gray-500 text-white'
              : 'bg-gray-700 text-white hover:bg-gray-800'"
            @click="showUpdateQr"
          >
            {{ updateQrDataUrl ? 'QR閉じる' : '更新QR' }}
          </button>
          <button class="text-xs text-blue-600 hover:underline" @click="refresh">更新</button>
        </div>
      </div>
      <!-- 席の警報を止める -->
      <div class="px-4 py-2 border-b flex items-center gap-2">
        <button
          class="px-3 py-1 text-xs rounded bg-red-600 text-white hover:bg-red-700 disabled:opacity-50"
          data-testid="seat-alarm-stop"
          :disabled="seatAlarmStopping"
          @click="stopAllSeatAlarms"
        >
          {{ seatAlarmStopping ? '送信中...' : '鳴っている警報を止める' }}
        </button>
        <span
          v-if="seatAlarmStopResult"
          class="text-xs"
          :class="seatAlarmStopResult.ok ? 'text-green-700' : 'text-red-600'"
        >{{ seatAlarmStopResult.message }}</span>
      </div>
      <!-- 更新用QRコード -->
      <div v-if="updateQrDataUrl" class="px-4 py-3 bg-gray-50 border-b text-center">
        <p class="text-xs text-gray-600 mb-2">端末でスキャンして最新APKをダウンロード</p>
        <img :src="updateQrDataUrl" alt="更新用QR" class="mx-auto w-48 h-48" />
        <p class="text-[10px] text-gray-400 mt-1 break-all">{{ apkLatestUrl }}</p>
      </div>
      <!-- OTAアップデート結果 -->
      <div v-if="otaUpdateResults.length > 0" class="px-4 py-2 bg-orange-50 border-b">
        <p class="text-xs font-medium text-orange-600 mb-1">アップデート送信結果</p>
        <div class="flex flex-wrap gap-2">
          <span
            v-for="r in otaUpdateResults" :key="r.device_id"
            class="inline-flex items-center px-2 py-0.5 rounded text-xs"
            :class="r.success ? (r.error === 'already up-to-date' ? 'bg-gray-100 text-gray-500' : 'bg-green-100 text-green-700') : 'bg-red-100 text-red-700'"
          >
            {{ r.device_name || r.device_id.slice(0, 8) }}:
            {{ r.error === 'already up-to-date' ? '最新' : r.success ? '送信済' : r.error || '失敗' }}
          </span>
        </div>
      </div>
      <!-- 読み直す間も行を残す (行の「その他」や結果の文が消えないように) -->
      <div v-if="loading && devices.length === 0" class="p-4 text-center text-sm text-gray-500">読み込み中...</div>
      <div v-else-if="devices.length === 0" class="p-4 text-center text-sm text-gray-400">デバイスなし</div>
      <div v-else class="divide-y divide-gray-100">
        <DeviceRow
          v-for="dev in devices"
          :key="dev.id"
          :device="dev"
          :connected="connectedDeviceIds?.has(dev.id) ?? null"
          @changed="onDeviceChanged(dev.id, $event)"
        />
      </div>
      <!-- 全部の端末に送る試し (押し間違えないように一覧の下に置き、確認を出す) -->
      <div v-if="devices.length > 0" class="border-t bg-gray-50 px-4 py-3" data-testid="call-test-all">
        <p class="text-sm text-gray-700">すべての端末の呼び出しを試す</p>
        <p class="mt-0.5 text-xs text-gray-500">1 台だけ試すときは、上の一覧の「試す」を押してください。</p>
        <div class="mt-2 flex flex-wrap gap-2">
          <button
            class="px-3 py-1.5 text-xs border border-gray-300 rounded bg-white text-gray-700 hover:bg-gray-100 disabled:opacity-50"
            data-testid="call-test-all-push"
            :disabled="fcmTestingAll"
            @click="testFcmCallAll"
          >
            {{ fcmTestingAll ? '送信中...' : '通知が届くすべての端末を鳴らす' }}
          </button>
          <button
            class="px-3 py-1.5 text-xs border border-gray-300 rounded bg-white text-gray-700 hover:bg-gray-100 disabled:opacity-50"
            data-testid="call-test-all-open"
            :disabled="testingAll"
            @click="testCallAll"
          >
            {{ testingAll ? '送信中...' : 'アプリを開いているすべての端末を鳴らす' }}
          </button>
        </div>
        <p v-if="testAllError" class="mt-2 text-xs text-red-600">{{ testAllError }}</p>
        <!-- 送った結果 (アプリを開いている端末) -->
        <div v-if="testAllResults.length > 0" class="mt-2">
          <p class="text-xs font-medium text-gray-600 mb-1">送った結果 (アプリを開いている端末)</p>
          <div class="flex flex-wrap gap-2">
            <span
              v-for="r in testAllResults" :key="r.device_id"
              class="inline-flex items-center px-2 py-0.5 rounded text-xs"
              :class="r.sent ? 'bg-green-100 text-green-700' : r.blocked ? 'bg-yellow-100 text-yellow-700' : 'bg-gray-100 text-gray-500'"
            >
              {{ devices.find(d => d.id === r.device_id)?.device_name || r.device_id.slice(0, 8) }}:
              {{ r.sent ? '送りました' : r.reason || '送れませんでした' }}
            </span>
          </div>
        </div>
        <!-- 送った結果 (通知) -->
        <div v-if="fcmTestAllResults.length > 0" class="mt-2">
          <p class="text-xs font-medium text-gray-600 mb-1">送った結果 (通知)</p>
          <div class="flex flex-wrap gap-2">
            <span
              v-for="r in fcmTestAllResults" :key="r.device_id"
              class="inline-flex items-center px-2 py-0.5 rounded text-xs"
              :class="r.success ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'"
            >
              {{ r.device_name || r.device_id.slice(0, 8) }}:
              {{ r.success ? '送りました' : '送れませんでした' }}
            </span>
          </div>
        </div>
      </div>
    </div>

    <!-- 警報と呼び出しの記録 -->
    <div class="bg-white rounded-xl shadow-sm overflow-hidden" data-testid="seat-alarm-deliveries">
      <div class="px-4 py-3 bg-gray-50 border-b flex items-center justify-between">
        <h3 class="text-sm font-medium text-gray-800">警報と呼び出しの記録</h3>
        <button
          class="text-xs text-blue-600 hover:underline disabled:opacity-50"
          data-testid="seat-alarm-reload"
          :disabled="deliveriesLoading"
          @click="loadDeliveries"
        >
          {{ deliveriesLoading ? '読み込み中...' : '読み直す' }}
        </button>
      </div>
      <p class="px-4 pt-3 text-xs text-gray-500">呼び出しの記録は、アプリ 1.4.39 から残ります</p>
      <p v-if="deliveriesError" class="p-4 text-sm text-red-600">{{ deliveriesError }}</p>
      <p v-else-if="deliveries.length === 0" class="p-4 text-center text-sm text-gray-400">{{ deliveriesLoading ? '読み込み中...' : '記録なし' }}</p>
      <div v-else class="overflow-x-auto">
        <table class="w-full text-xs text-left whitespace-nowrap">
          <thead class="text-gray-500 border-b">
            <tr>
              <th v-for="h in ['送った時刻', '携帯', '席', '種類', '届いた時刻', 'かかった時間', '結果', '止めた・終わった時刻']" :key="h" class="px-3 py-2 font-medium">{{ h }}</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-gray-100 text-gray-800">
            <tr v-for="{ d, view } in deliveryRows" :key="d.id">
              <td class="px-3 py-2">{{ formatJst(d.sent_at) }}</td>
              <td class="px-3 py-2">{{ d.device_name || d.device_id.slice(0, 8) }}</td>
              <td class="px-3 py-2">{{ view.seat }}</td>
              <td class="px-3 py-2">{{ view.kind }}</td>
              <td class="px-3 py-2" :class="view.receivedClass">{{ view.received }}</td>
              <td class="px-3 py-2">{{ deliverySeconds(d) }}</td>
              <td class="px-3 py-2">{{ view.result }}</td>
              <td class="px-3 py-2">{{ formatJst(d.stopped_at) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- QR 拡大モーダル -->
    <div
      v-if="zoomedQrSrc"
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/60"
      @click="zoomedQrSrc = ''"
    >
      <img :src="zoomedQrSrc" alt="QR" class="max-w-[90vw] max-h-[90vh] rounded-lg bg-white p-4" />
    </div>
  </div>
</template>
