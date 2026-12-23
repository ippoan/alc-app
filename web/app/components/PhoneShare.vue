<script setup lang="ts">
import QRCode from 'qrcode'
import { canSendScreenshot } from '~/utils/device-screenshot'
import { CAMERA_STEP, PHONE_GUIDE, PHONE_LOCATION_TEXT, PHONE_STEPS, loadPhoneWifi, phoneEventText, phoneNumberDigits, phoneShotName, savePhoneWifi, wifiQrText, type PhoneStep } from '~/utils/phone-share'
import { getShareKey } from '~/composables/useShareKeyResponder'
import { createPointerSender, type PhoneInputId } from '~/utils/remote-pointer'
import { DEV_DEVICE_MARK_EVENT } from '~/utils/token-selection'

/**
 * 右下の「スマホの画面を共有」。USB でつないだ会社の携帯の画面を映して操作し、決まった手順の画面をボタンで開く
 * (`usePhoneShare`)。指静脈の機体がつながっている PC・開発用の端末と、一時鍵 (`usePhoneShareKey`) がある間に出す。
 * 流れ: このボタンを押す → システム管理者が画面を開く → 一時鍵を受け取る → 機体を抜いて携帯をつなぐ。
 * Wi-Fi の名前とパスワードはこの PC の localStorage にだけ覚える (`loadPhoneWifi`)
 */
const share = usePhoneShare()
const { phase, error, model, status, lastTap, phoneLog, record, events, recordError } = share

const hint = ref('')
const busy = ref(false)
const wifiSaved = ref(false)
const ssid = ref('')
const password = ref('')
const memo = ref('')
const number = ref('')

// --- ボタンを押すと、システム管理者タブの「画面共有」にこの PC が出る。管理者が開いた時点で一時鍵を受け取り、
// 機体の USB を抜いて携帯をつなぐと、管理者が見ている同じ画面に携帯が映る ---
const cast = useScreenShare()
/** 機体の USB を抜いた後に使う鍵 */
const phoneKey = usePhoneShareKey()
const obtaining = ref(false)
const keyFailed = ref(false)
const vein = useVeinSerial()
const signalingUrl = String(useRuntimeConfig().public.signalingUrl)
const castError = ref('')
const audio = ref<HTMLAudioElement | null>(null)
let copyTimer: ReturnType<typeof setInterval> | null = null
/** 管理者へ送るコマの間隔 */
const COPY_MS = 66

/**
 * 管理者へ送る映像。携帯が映っていればその写し、まだなら待っている旨の絵。携帯の画面が動かない間も、
 * 後から見始めた人に届くように描き直し続ける
 */
function castStream(): MediaStream {
  const copy = document.createElement('canvas')
  const ctx = copy.getContext('2d')
  const draw = () => {
    const src = phase.value === 'live' ? canvas.value : null
    const { width, height } = src?.width && src.height ? src : { width: 360, height: 720 }
    if (copy.width !== width || copy.height !== height) Object.assign(copy, { width, height })
    if (!ctx) return
    if (src) {
      ctx.drawImage(src, 0, 0)
      return
    }
    ctx.fillStyle = '#111827'
    ctx.fillRect(0, 0, width, height)
    ctx.fillStyle = '#ffffff'
    ctx.font = '20px sans-serif'
    ctx.textAlign = 'center'
    ctx.fillText('携帯をつなぐのを待っています', width / 2, height / 2)
  }
  draw()
  copyTimer = setInterval(draw, COPY_MS)
  return copy.captureStream(15)
}

function stopCast() {
  if (copyTimer) clearInterval(copyTimer)
  copyTimer = null
  cast.stopSharing()
}

/** 管理者の一覧にこの PC を出す。機体がつながっていればその鍵、抜いた後なら一時鍵で入る */
async function startCast() {
  if (cast.isSharing.value || cast.isStarting.value) return
  castError.value = ''
  const token = phoneKey.current() ?? await getShareKey()
  if (!open.value) return
  if (!token) {
    castError.value = 'この PC の鍵が読めないので、システム管理者には出していません。指静脈の機体をつないで、開き直してください'
    return
  }
  if (copyTimer) clearInterval(copyTimer)
  await cast.startSharing(signalingUrl, 'sysadmin', token, castStream())
  // 始めている間に閉じられた
  if (!open.value) stopCast()
}

/** ★ 一時鍵は、システム管理者が画面を開いてから受け取る (機体がつながっている間に) */
async function receiveKey() {
  if (phoneKey.current() || obtaining.value) return
  obtaining.value = true
  keyFailed.value = !await phoneKey.obtain()
  obtaining.value = false
}
watch(cast.isPeerConnected, (on) => { if (on) void receiveKey() })

/** サーバーとの接続が切れたら、自動で一覧に出し直す */
const RECAST_MS = 3000
let recastTimer: ReturnType<typeof setTimeout> | null = null
watch(cast.isConnected, (on) => {
  if (on || !cast.isSharing.value) return
  if (recastTimer) clearTimeout(recastTimer)
  recastTimer = setTimeout(() => {
    if (!open.value || cast.isConnected.value) return
    stopCast()
    void startCast()
  }, RECAST_MS)
})
onUnmounted(() => { if (recastTimer) clearTimeout(recastTimer) })
watch(cast.remoteStream, (stream) => { if (audio.value) audio.value.srcObject = stream })
/** 管理者が画面に置いている指 (離す前に切れたら、こちらで離す) */
let adminFinger: { x: number, y: number } | null = null
onUnmounted(cast.onPointer((p) => {
  if (p.t === 'touch') {
    share.touchAt(p.a, p)
    adminFinger = p.a === 1 ? null : p
  }
  else if (p.t === 'wheel') share.scrollAt(p, p.d)
  else if (p.t === 'button') void buttons.value.find(b => b.id === p.id)?.run()
  else if (p.t === 'input') void adminInput(p.id, p.text, p.secret)
}))
watch(cast.isPeerConnected, (on) => {
  if (on || !adminFinger) return
  share.touchAt(1, adminFinger)
  adminFinger = null
})

/** 管理者が自分の画面で入れた文字。キオスクの欄で入れたのと同じことをする */
async function adminInput(id: PhoneInputId, text: string, secret: string) {
  if (phase.value !== 'live') return
  if (id === 'wifi') {
    if (!text) return
    // 名前が同じでパスワードが空なら、保存してあるパスワードのまま
    if (secret || text !== ssid.value) password.value = secret
    ssid.value = text
    await showWifiQr()
    hint.value = 'キオスクに Wi-Fi の QR を出しました。携帯のカメラを向けてもらってください'
  }
  else if (id === 'type') {
    await share.typeText(secret)
    hint.value = '携帯で選んでいる入力欄に打ち込みました'
  }
  else if (id === 'number') {
    number.value = text
    await saveNumber()
  }
  else {
    memo.value = text
    await saveMemo()
  }
}

/** 管理者の画面にも出すボタン。管理者から届くのはこの id だけで、することはこちらで決める */
const buttons = computed(() => phase.value !== 'live' ? [] : [
  { id: 'back', group: 'nav' as const, label: '戻る', run: () => share.key(4) },
  { id: 'home', group: 'nav' as const, label: 'ホーム', run: () => share.key(3) },
  { id: 'recents', group: 'nav' as const, label: '履歴', run: () => share.key(187) },
  { id: 'wake', group: 'nav' as const, label: '画面をつける', run: () => share.wake() },
  { id: CAMERA_STEP.id, group: 'camera' as const, label: 'カメラを開く', run: () => step(CAMERA_STEP) },
  ...PHONE_STEPS.map(s => ({ id: s.id, group: 'tool' as const, label: s.label, run: () => step(s) })),
  { id: 'finish', group: 'end' as const, label: 'USB デバッグをオフにして終わる', run: () => share.finish() },
])

const castText = computed(() => {
  if (castError.value || cast.error.value) return castError.value || cast.error.value
  if (cast.endedByAdmin.value) return 'システム管理者が共有を終了しました'
  if (!cast.isSharing.value) return ''
  return cast.isPeerConnected.value ? '● システム管理者が見ています (操作もできます)' : 'システム管理者を待っています'
})

const shown = ref(false)
const open = ref(false)
const canvas = ref<HTMLCanvasElement | null>(null)
const qr = ref('')
let touching = false

function refresh() {
  // 指静脈の機体がつながっている PC に出す。機体を抜いた後は、一時鍵がある間だけ出す
  shown.value = import.meta.dev || canSendScreenshot() || vein.isConnected.value || !!phoneKey.current()
}
watch([phoneKey.until, vein.isConnected], refresh)

/** 説明ページを開き、システム管理者を待つ */
function openGuide() {
  open.value = true
  void startCast()
}
/** 開発用の端末だけ、管理者を待たずに 2 枚目へ進める */
const canSkip = import.meta.dev || canSendScreenshot()
const skipped = ref(false)
const hasKey = computed(() => !!phoneKey.until.value && !!phoneKey.current())
const ready = computed(() => hasKey.value || skipped.value)
/** 待っても進まない理由 */
const keyProblem = computed(() => {
  if (castError.value || cast.error.value || cast.endedByAdmin.value) return castText.value
  return keyFailed.value ? '鍵を受け取れませんでした' : ''
})
const keyText = computed(() => {
  if (hasKey.value) {
    const at = new Date(phoneKey.until.value).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })
    return `鍵を受け取りました (${at} まで使えます)`
  }
  if (skipped.value) return ''
  return keyProblem.value || (obtaining.value ? '鍵を受け取っています' : '管理者を待っています')
})

onMounted(() => {
  refresh()
  readWifi()
  window.addEventListener(DEV_DEVICE_MARK_EVENT, refresh)
})
onUnmounted(() => {
  window.removeEventListener(DEV_DEVICE_MARK_EVENT, refresh)
  stopCast()
  void share.stop()
})

// つながったら、パスワードの入った QR は用が済んでいるので消す
watch(() => status.value?.wifiConnected, (on) => { if (on) qr.value = '' })

const phaseText = computed(() => ({
  idle: '',
  connecting: 'Chrome の窓で携帯を選んでください',
  authorizing: '携帯に「USB デバッグを許可しますか？」が出たら「許可」を押してください',
  starting: '携帯の画面を映しています...',
  live: '',
}[phase.value]))

watch([cast.isChatOpen, buttons, hint, error, recordError, wifiSaved, phase, keyText, () => status.value?.wifiConnected, () => status.value?.location, () => record.value?.phone_number], () => {
  if (!cast.isChatOpen.value) return
  cast.sendPhoneInfo({
    model: phase.value === 'live' ? model.value : '(まだつながっていません)',
    buttons: buttons.value.map(({ id, label, group }) => ({ id, label, group })),
    // つなぐ前は、鍵を渡せたか・いま何を待っているかを管理者にも出す
    hint: error.value || (phase.value === 'live' ? recordError.value || hint.value : phaseText.value || keyText.value),
    ssid: wifiSaved.value ? ssid.value : '',
    wifiConnected: status.value?.wifiConnected,
    location: status.value?.location,
    phoneNumber: record.value?.phone_number ?? '',
  })
})

async function close() {
  open.value = false
  skipped.value = false
  keyFailed.value = false
  stopCast()
  await share.stop()
  hint.value = ''
  qr.value = ''
}

async function step(s: PhoneStep) {
  if (busy.value) return
  busy.value = true
  hint.value = s.hint
  const done = await share.openStep(s)
  busy.value = false
  if (done) hint.value = done
  else if (error.value) hint.value = ''
}

function readWifi() {
  const saved = loadPhoneWifi()
  ssid.value = saved?.ssid ?? ''
  password.value = saved?.password ?? ''
  wifiSaved.value = !!saved
}

function forgetWifi() {
  savePhoneWifi(null)
  qr.value = ''
  readWifi()
}

async function showWifiQr() {
  savePhoneWifi({ ssid: ssid.value, password: password.value })
  wifiSaved.value = true
  qr.value = await QRCode.toDataURL(wifiQrText(ssid.value, password.value), { width: 320, margin: 2 })
  await share.openWifiScanner()
}

async function saveNumber() {
  const digits = phoneNumberDigits(number.value)
  if (!digits) {
    hint.value = '電話番号は数字 10〜15 桁で入れてください'
    return
  }
  await share.setPhoneNumber(digits)
  number.value = ''
  if (!recordError.value) hint.value = '電話番号を保存しました'
}

async function saveMemo() {
  if (!memo.value.trim() || !await share.addMemo(memo.value)) return
  memo.value = ''
  hint.value = 'メモを残しました'
}

/** 映っている画面を PNG で保存する (手順書用) */
async function shot() {
  const blob = await share.screenshot()
  if (!blob) {
    hint.value = 'まだ画面が映っていません'
    return
  }
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = phoneShotName(model.value, new Date())
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
  hint.value = `スクショを保存しました (${a.download})。番号や名前が写っていないか確かめてください`
}

const eventTime = (iso: string) => new Date(iso).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })

function sendPassword() {
  hint.value = '携帯で選んでいる入力欄に打ち込みました'
  void share.typeText(password.value)
}

function touch(action: 0 | 1 | 2, e: PointerEvent) {
  const el = canvas.value
  if (!el || (action !== 0 && !touching)) return
  if (action === 0) el.setPointerCapture(e.pointerId)
  touching = action !== 1
  share.touch(action, { x: e.clientX, y: e.clientY }, el.getBoundingClientRect())
}

const localPointer = createPointerSender((p) => {
  if (p.t === 'wheel') share.scrollAt(p, p.d)
  return true
})
function wheel(e: WheelEvent) {
  const r = canvas.value!.getBoundingClientRect()
  localPointer.wheel({ x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }, e.deltaY)
}
</script>

<template>
  <div v-if="shown">
    <button
      type="button"
      class="flex items-center gap-1.5 p-2 sm:px-3 sm:py-0 sm:w-48 sm:h-8 rounded-full shadow bg-white/90 border border-gray-200 hover:bg-gray-50 text-gray-600 text-xs font-medium transition-colors"
      aria-label="スマホの画面を共有"
      title="スマホの画面を共有"
      data-testid="phone-share-open"
      @click="openGuide"
    >
      <svg class="w-5 h-5 sm:w-3.5 sm:h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 18h.01M8 21h8a2 2 0 002-2V5a2 2 0 00-2-2H8a2 2 0 00-2 2v14a2 2 0 002 2z" />
      </svg>
      <span class="hidden sm:inline">スマホの画面を共有</span>
    </button>
    <Teleport to="body">
      <div v-if="open" class="fixed inset-0 z-[60] bg-black/60 flex items-center justify-center p-3" data-testid="phone-share">
        <div v-if="phase === 'idle'" class="bg-white rounded-xl shadow-xl w-full max-w-3xl max-h-full overflow-auto p-6 text-gray-800" data-testid="phone-share-guide">
          <div class="flex items-center justify-between gap-4">
            <h2 class="text-xl font-bold">スマホの画面を共有</h2>
            <button type="button" class="px-4 py-2 rounded-lg border" data-testid="phone-share-close" @click="close">閉じる</button>
          </div>
          <p class="mt-2">会社の携帯を USB でつなぐと、携帯の画面をここに映して、Wi-Fi の設定や管理ツール (KDDI Safety Manager) の更新ができます。</p>
          <p v-if="error" class="mt-3 p-3 rounded bg-red-50 text-red-700" data-testid="phone-share-error">{{ error }}</p>

          <!-- 1 枚目: 管理者が開いて鍵が渡るまで。機体を抜かせない -->
          <div v-if="!ready" class="mt-6 flex flex-col items-center gap-4 text-center" data-testid="phone-share-waiting">
            <div v-if="!keyProblem" class="animate-spin h-12 w-12 border-4 border-teal-600 border-t-transparent rounded-full" />
            <p class="text-2xl font-bold" :class="keyProblem ? 'text-red-700' : ''" data-testid="phone-share-key">{{ keyText }}</p>
            <p v-if="!keyProblem">システム管理者に、「画面共有」の一覧からこの PC を開いてもらってください。</p>
            <p class="p-3 rounded bg-yellow-50 text-yellow-900 font-medium">指静脈の機体の USB は、まだ抜かないでください</p>
            <button v-if="keyFailed" type="button" class="px-6 py-3 rounded-xl bg-teal-700 text-white font-medium" data-testid="phone-share-key-retry" @click="receiveKey">もう一度</button>
            <button v-if="canSkip" type="button" class="text-sm underline text-gray-500" data-testid="phone-share-skip" @click="skipped = true">管理者を待たずにつなぐ (開発用の端末だけ)</button>
          </div>

          <!-- 2 枚目: 鍵が渡ったら、つなぐまでの手順 -->
          <div v-else data-testid="phone-share-steps">
            <p v-if="keyText" class="mt-4 p-3 rounded bg-green-50 text-green-800 font-medium" data-testid="phone-share-key">{{ keyText }}</p>
            <ol class="mt-4 space-y-4">
              <li v-for="(g, n) in PHONE_GUIDE" :key="g.title" class="flex gap-3">
                <span class="shrink-0 w-8 h-8 rounded-full bg-teal-700 text-white font-bold flex items-center justify-center">{{ n + 1 }}</span>
                <div>
                  <p class="text-lg font-bold">{{ g.title }}</p>
                  <p v-for="line in g.lines" :key="line">{{ line }}</p>
                </div>
              </li>
            </ol>
            <button
              type="button"
              class="mt-5 w-full px-4 py-4 rounded-xl bg-teal-700 text-white text-lg font-medium hover:bg-teal-800"
              data-testid="phone-share-start"
              @click="canvas && share.start(canvas)"
            >
              携帯につなぐ
            </button>
            <p class="mt-3 p-3 rounded bg-yellow-50 text-yellow-900 text-sm">つないでいる間は、携帯の通知や開いているアプリが、ここと<strong>システム管理者の画面</strong>に映り、システム管理者も操作できます。声もつながります。映像は保存しません (「スクショ」を押した 1 枚だけ保存します)。つないだ携帯の機種・OS・電話番号と、したことは記録に残ります。</p>
            <p class="mt-2 text-sm text-gray-500">携帯が窓に出ないとき: 充電専用のケーブルでないか、USB デバッグがオンか、ほかの adb・scrcpy が動いていないかを確かめてください。</p>
          </div>
        </div>
        <div v-show="phase !== 'idle'" class="bg-white rounded-xl shadow-xl max-h-full overflow-auto p-4 flex flex-wrap gap-4">
          <div class="flex flex-col items-center gap-2">
            <canvas
              ref="canvas"
              width="360"
              height="720"
              class="bg-gray-900 rounded-lg touch-none select-none max-w-full"
              :class="phase === 'live' ? 'cursor-pointer' : 'opacity-30'"
              style="height: min(76vh, 760px); min-width: 240px"
              data-testid="phone-share-canvas"
              @pointerdown.prevent="touch(0, $event)"
              @pointermove.prevent="touch(2, $event)"
              @pointerup.prevent="touch(1, $event)"
              @pointercancel.prevent="touch(1, $event)"
              @wheel.prevent="wheel"
              @contextmenu.prevent
            />
            <div v-if="phase === 'live'" class="flex flex-wrap justify-center gap-2 max-w-sm">
              <button type="button" class="px-3 py-2 rounded-lg border text-sm" @click="share.key(4)">戻る</button>
              <button type="button" class="px-3 py-2 rounded-lg border text-sm" @click="share.key(3)">ホーム</button>
              <button type="button" class="px-3 py-2 rounded-lg border text-sm" @click="share.key(187)">履歴</button>
              <button type="button" class="px-3 py-2 rounded-lg border text-sm" @click="share.wake()">画面をつける</button>
              <button type="button" class="px-3 py-2 rounded-lg border text-sm" data-testid="phone-share-shot" @click="shot">スクショ</button>
            </div>
          </div>

          <div class="w-80 flex flex-col gap-3 text-sm text-gray-800">
            <div class="flex items-center justify-between">
              <p class="font-bold text-base">スマホの画面を共有 <span class="font-normal text-gray-500">{{ model }}</span></p>
              <button type="button" class="px-3 py-1 rounded-lg border" data-testid="phone-share-stop" @click="share.stop()">やめる</button>
            </div>
            <p v-if="error" class="p-2 rounded bg-red-50 text-red-700">{{ error }}</p>
            <p v-if="phase === 'live' && castText" class="p-2 rounded" :class="cast.isPeerConnected.value ? 'bg-red-50 text-red-700 font-medium' : 'bg-gray-50 text-gray-600'" data-testid="phone-share-cast">{{ castText }}</p>
            <audio ref="audio" autoplay />
            <p v-if="phaseText" class="p-2 rounded bg-blue-50 text-blue-800">{{ phaseText }}</p>

            <template v-if="phase === 'live'">
              <p v-if="hint" class="p-2 rounded bg-yellow-50 text-yellow-900" data-testid="phone-share-hint">{{ hint }}</p>
              <!-- つながっていれば閉じておく (押すと開く) -->
              <details :open="!status?.wifiConnected" data-testid="phone-wifi">
                <summary class="cursor-pointer font-medium">Wi-Fi<span v-if="status?.wifiConnected" class="font-normal text-teal-700">: 接続済み</span></summary>
                <form class="mt-2 flex flex-col gap-2" autocomplete="off" @submit.prevent="showWifiQr">
                  <div v-if="wifiSaved" class="flex items-center justify-between text-gray-500">
                    <span>この PC に保存済み</span>
                    <button type="button" class="underline" data-testid="phone-wifi-forget" @click="forgetWifi">保存を消す</button>
                  </div>
                  <input v-model="ssid" class="border rounded px-2 py-1.5" placeholder="Wi-Fi の名前" autocomplete="off" data-testid="phone-wifi-ssid">
                  <input v-model="password" type="password" class="border rounded px-2 py-1.5" placeholder="パスワード" autocomplete="new-password" data-testid="phone-wifi-password">
                  <div class="grid grid-cols-2 gap-2">
                    <button type="submit" class="px-2 py-2 rounded-lg bg-teal-700 text-white disabled:opacity-40" :disabled="!ssid" data-testid="phone-wifi-qr">QR で入れる</button>
                    <button type="button" class="px-2 py-2 rounded-lg border disabled:opacity-40" :disabled="!password" data-testid="phone-wifi-type" @click="sendPassword">入力欄に打ち込む</button>
                  </div>
                </form>
              </details>
              <div v-if="qr" class="flex flex-col items-center gap-1" data-testid="phone-wifi-qr-image">
                <img :src="qr" alt="Wi-Fi の QR" class="w-56 h-56">
                <p>携帯のカメラをこの QR に向けてください</p>
                <button type="button" class="underline" @click="qr = ''">QR を消す</button>
              </div>

              <div class="flex flex-col gap-2 border-t pt-3">
                <p class="font-medium">カメラ</p>
                <button type="button" class="px-2 py-2 rounded-lg bg-teal-50 border border-teal-200 text-teal-900 disabled:opacity-40" :disabled="busy" data-testid="phone-share-camera" @click="step(CAMERA_STEP)">カメラを開く</button>
              </div>

              <p class="font-medium border-t pt-3">管理ツール</p>
              <div v-if="status" class="p-2 rounded bg-gray-50" data-testid="phone-share-status">
                <p>管理ツール: {{ status.managerVersion || '入っていません' }}</p>
                <p>通話転送: {{ status.redirectSet ? '設定済み' : '未設定' }}</p>
                <p>位置情報: <span :class="{ 'text-red-700 font-medium': status.location !== 'always' }">{{ PHONE_LOCATION_TEXT[status.location] }}</span></p>
                <p>Wi-Fi: {{ status.wifiConnected ? '接続中' : 'つながっていません' }}</p>
                <button type="button" class="underline text-teal-700" @click="share.refreshStatus()">読み直す</button>
              </div>
              <p v-if="lastTap || phoneLog" class="text-xs text-gray-500 break-all" data-testid="phone-share-tap">
                {{ lastTap }}<br v-if="phoneLog">{{ phoneLog }}
              </p>
              <div class="flex flex-col gap-2">
                <button
                  v-for="s in PHONE_STEPS"
                  :key="s.id"
                  type="button"
                  class="px-2 py-2 rounded-lg bg-teal-50 border border-teal-200 text-teal-900 disabled:opacity-40"
                  :disabled="busy"
                  :data-testid="`phone-step-${s.id}`"
                  @click="step(s)"
                >
                  {{ s.label }}
                </button>
              </div>

              <div class="flex flex-col gap-2 border-t pt-3" data-testid="phone-share-record">
                <p class="font-medium">記録</p>
                <p v-if="recordError" class="p-2 rounded bg-red-50 text-red-700">{{ recordError }}</p>
                <template v-if="record">
                  <form class="flex gap-2 items-center" @submit.prevent="saveNumber">
                    <span class="shrink-0">電話番号: {{ record.phone_number ?? '未登録' }}</span>
                    <input v-model="number" class="border rounded px-2 py-1 w-full min-w-0" inputmode="tel" autocomplete="off" placeholder="番号を入れる" data-testid="phone-number">
                    <button type="submit" class="shrink-0 underline text-teal-700" :disabled="!number">保存</button>
                  </form>
                  <form class="flex gap-2" @submit.prevent="saveMemo">
                    <input v-model="memo" class="border rounded px-2 py-1 w-full min-w-0" maxlength="500" placeholder="対処のメモ" data-testid="phone-memo">
                    <button type="submit" class="shrink-0 underline text-teal-700" :disabled="!memo.trim()">残す</button>
                  </form>
                  <ul class="max-h-40 overflow-auto text-xs space-y-1" data-testid="phone-events">
                    <li v-for="e in events" :key="e.id"><span class="text-gray-500">{{ eventTime(e.created_at) }}</span> {{ phoneEventText(e) }}</li>
                  </ul>
                </template>
              </div>

              <button type="button" class="px-3 py-2 rounded-lg border border-gray-400" data-testid="phone-share-finish" @click="share.finish()">
                USB デバッグをオフにして終わる
              </button>
            </template>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>
