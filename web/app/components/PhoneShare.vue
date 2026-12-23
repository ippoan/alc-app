<script setup lang="ts">
import QRCode from 'qrcode'
import { canSendScreenshot } from '~/utils/device-screenshot'
import { CAMERA_STEP, PHONE_STEPS, loadPhoneWifi, phoneEventText, phoneNumberDigits, phoneShotName, savePhoneWifi, wifiQrText, type PhoneStep } from '~/utils/phone-share'
import { createPointerSender, type PhoneInputId } from '~/utils/remote-pointer'
import { DEV_DEVICE_MARK_EVENT } from '~/utils/token-selection'

/**
 * 右下の「スマホの画面を共有」。USB でつないだ会社の携帯の画面を映して操作し、決まった手順の画面をボタンで開く
 * (`usePhoneShare`)。**開発用の端末 (と手元の開発サーバー) にだけ出す**試験版。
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

// --- 映ったら、押さなくてもシステム管理者に見せる (システム管理者タブの「画面共有」に出る) ---
const cast = useScreenShare()
/** 機体の USB を抜いた後に使う鍵 */
const phoneKey = usePhoneShareKey()
const obtaining = ref(false)
const signalingUrl = String(useRuntimeConfig().public.signalingUrl)
const castError = ref('')
const audio = ref<HTMLAudioElement | null>(null)
let copyTimer: ReturnType<typeof setInterval> | null = null
/** 管理者へ送るコマの間隔 */
const COPY_MS = 66

/** 映っている画面の写しを送る。携帯の画面が動かない間も、後から見始めた人に届くように描き直し続ける */
function phoneStream(src: HTMLCanvasElement): MediaStream {
  const copy = document.createElement('canvas')
  const ctx = copy.getContext('2d')
  const draw = () => {
    if (!src.width || !src.height) return
    if (copy.width !== src.width || copy.height !== src.height) Object.assign(copy, { width: src.width, height: src.height })
    ctx?.drawImage(src, 0, 0)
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

async function startCast() {
  castError.value = ''
  const token = phoneKey.current() ?? await phoneKey.obtain()
  if (phase.value !== 'live' || !canvas.value) return
  if (!token) {
    castError.value = '一時鍵が無いので、システム管理者には見せていません。機体をつないで、説明ページを開き直してください'
    return
  }
  await cast.startSharing(signalingUrl, 'sysadmin', token, phoneStream(canvas.value))
  // 始めている間に「やめる」を押された
  if (phase.value !== 'live') stopCast()
}

watch(phase, (now, before) => {
  if (now === 'live') void startCast()
  else if (before === 'live') stopCast()
})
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
const buttons = computed(() => [
  { id: 'back', label: '戻る', run: () => share.key(4) },
  { id: 'home', label: 'ホーム', run: () => share.key(3) },
  { id: 'recents', label: '履歴', run: () => share.key(187) },
  { id: 'wake', label: '画面をつける', run: () => share.wake() },
  ...(wifiSaved.value ? [{ id: 'wifi', label: 'Wi-Fi の QR を出す', run: () => showWifiQr() }] : []),
  ...[CAMERA_STEP, ...PHONE_STEPS].map(s => ({ id: s.id, label: s.label, run: () => step(s) })),
  { id: 'finish', label: 'USB デバッグをオフにして終わる', run: () => share.finish() },
])
watch([cast.isChatOpen, buttons, hint, error, recordError, wifiSaved, () => record.value?.phone_number], () => {
  if (!cast.isChatOpen.value) return
  cast.sendPhoneInfo({
    model: model.value,
    buttons: buttons.value.map(({ id, label }) => ({ id, label })),
    hint: error.value || recordError.value || hint.value,
    ssid: wifiSaved.value ? ssid.value : '',
    phoneNumber: record.value?.phone_number ?? '',
  })
})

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
  // 一時鍵がある = システム管理者がこの PC の画面共有を開いた (または開発用の端末で説明ページを開いた)
  shown.value = import.meta.dev || canSendScreenshot() || !!phoneKey.current()
}
watch(phoneKey.until, refresh)

/** 説明ページを開く。機体がつながっているうちに一時鍵を受け取る */
async function openGuide() {
  open.value = true
  obtaining.value = true
  await phoneKey.obtain()
  obtaining.value = false
}
const keyText = computed(() => {
  if (obtaining.value) return '一時鍵を受け取っています...'
  const until = phoneKey.until.value
  if (!until || !phoneKey.current()) return ''
  return `一時鍵があります (${new Date(until).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })} まで)。指静脈の機体の USB を抜いて大丈夫です`
})
onMounted(() => {
  refresh()
  readWifi()
  window.addEventListener(DEV_DEVICE_MARK_EVENT, refresh)
})
onUnmounted(() => {
  window.removeEventListener(DEV_DEVICE_MARK_EVENT, refresh)
  void share.stop()
})

const phaseText = computed(() => ({
  idle: '',
  connecting: 'Chrome の窓で携帯を選んでください',
  authorizing: '携帯に「USB デバッグを許可しますか？」が出たら「許可」を押してください',
  starting: '携帯の画面を映しています...',
  live: '',
}[phase.value]))

async function close() {
  await share.stop()
  open.value = false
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
      class="px-3 py-1.5 rounded-full bg-teal-700 text-white text-xs font-medium shadow hover:bg-teal-800"
      data-testid="phone-share-open"
      @click="openGuide"
    >
      スマホの画面を共有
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

          <h3 class="mt-5 font-bold">1. 携帯の準備 (USB デバッグをオンにする)</h3>
          <ol class="mt-1 list-decimal pl-6 space-y-1">
            <li>設定 → システム → 端末情報 → 「ビルド番号」を 7 回押す</li>
            <li>設定 → システム → 開発者向けオプション → 「USB デバッグ」をオンにする</li>
          </ol>

          <h3 class="mt-4 font-bold">2. つなぐ</h3>
          <p v-if="keyText" class="mt-1 p-2 rounded bg-green-50 text-green-800" data-testid="phone-share-key">{{ keyText }}</p>
          <p v-else class="mt-1 p-2 rounded bg-red-50 text-red-700" data-testid="phone-share-key">一時鍵を受け取れていません。指静脈の機体を<strong>抜かずに</strong>、この画面を閉じて開き直してください (鍵が無くても携帯はつなげますが、システム管理者には見えず、記録も残りません)</p>
          <ol class="mt-1 list-decimal pl-6 space-y-1">
            <li>USB の口が足りなければ、指静脈の機体を抜く (終わったら差し直す)</li>
            <li>データ通信できる USB ケーブルで、携帯をこのパソコンにつなぐ</li>
            <li>下の「携帯につなぐ」を押し、出てきた窓で携帯を選んで「接続」を押す</li>
            <li>携帯に「USB デバッグを許可しますか？」が出たら「許可」を押す</li>
          </ol>

          <h3 class="mt-4 font-bold">3. つないだ後にすること</h3>
          <ol class="mt-1 list-decimal pl-6 space-y-1">
            <li>Wi-Fi: 名前とパスワードを入れて「QR で入れる」→ 携帯のカメラを QR に向ける</li>
            <li>「管理ツールの更新」→「通話転送の設定」→「管理ツールを同期」の順に押す</li>
            <li>終わったら「USB デバッグをオフにして終わる」を押し、指静脈の機体を差し直す</li>
          </ol>

          <p class="mt-4 p-3 rounded bg-yellow-50 text-yellow-900">つないでいる間は、携帯の通知や開いているアプリが、ここと<strong>システム管理者の画面</strong>に映り、システム管理者も操作できます。声もつながります。映像は保存しません。「スクショ」を押したときだけ、その 1 枚をこのパソコンに保存します。つないだ携帯の機種・OS・電話番号と、したことは記録に残ります。</p>
          <p class="mt-2 text-sm text-gray-500">携帯が窓に出ないとき: 充電専用のケーブルでないか、USB デバッグがオンか、ほかの adb・scrcpy が動いていないかを確かめてください。</p>
          <button
            type="button"
            class="mt-5 w-full px-4 py-4 rounded-xl bg-teal-700 text-white text-lg font-medium hover:bg-teal-800"
            data-testid="phone-share-start"
            @click="canvas && share.start(canvas)"
          >
            携帯につなぐ
          </button>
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
              <form class="flex flex-col gap-2" autocomplete="off" @submit.prevent="showWifiQr">
                <div class="flex items-center justify-between">
                  <p class="font-medium">Wi-Fi <span v-if="wifiSaved" class="font-normal text-gray-500">(この PC に保存済み)</span></p>
                  <button v-if="wifiSaved" type="button" class="underline text-gray-500" data-testid="phone-wifi-forget" @click="forgetWifi">保存を消す</button>
                </div>
                <input v-model="ssid" class="border rounded px-2 py-1.5" placeholder="Wi-Fi の名前" autocomplete="off" data-testid="phone-wifi-ssid">
                <input v-model="password" type="password" class="border rounded px-2 py-1.5" placeholder="パスワード" autocomplete="new-password" data-testid="phone-wifi-password">
                <div class="grid grid-cols-2 gap-2">
                  <button type="submit" class="px-2 py-2 rounded-lg bg-teal-700 text-white disabled:opacity-40" :disabled="!ssid" data-testid="phone-wifi-qr">QR で入れる</button>
                  <button type="button" class="px-2 py-2 rounded-lg border disabled:opacity-40" :disabled="!password" data-testid="phone-wifi-type" @click="sendPassword">入力欄に打ち込む</button>
                </div>
              </form>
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
