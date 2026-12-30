<script setup lang="ts">
/**
 * 遠隔点呼のテスト着信 (システム管理者のタブ)。乗務員の端末の代わりに signaling の部屋へ入り、
 * 選んだ運行管理者席の受け画面 (`TenkoRemoteAdminView`) にだけ着信を出す。点呼の記録は作らない。
 *
 * - 「着信の種類」で遠隔点呼か IT点呼 かを選ぶ (IT点呼 は乱数の頭に `it`。受け画面は IT点呼 の一覧に並べ、見本の点呼で全画面を開く)
 * - 宛先は運行管理者席の鍵と、点呼受付のログインを保っている PC (ログインしたアカウントで出す。最近開いていたものだけ)
 * - 部屋は `seat-test-<席の端末 ID>_<乱数>`。signaling は宛先の席を名乗った一覧にだけ出すので、ほかの席は鳴らない
 * - 送る映像は「テスト着信」と時刻を描いた見本。「このパソコンのカメラ・マイクを使う」を入れると本物を送る
 * - 受け画面が応答すると、運行管理者の映像がここに出る
 * - 「拠点カメラ」で営業所を選ぶと、その営業所の点呼端末を名乗って入る (`&device_id=`)。受け画面は
 *   乗務員の端末から来た着信と同じく、その端末の監視カメラを横に出す
 * - 「相手の画面を更新」で、宛先の席の画面を新しい版へ読み込み直させる (ファームのタブの「画面を更新」と同じ命令)。
 *   直した受け画面を試す前に、相手の席へ行かずに更新できる
 * - 「相手の運行管理者をログアウト」で、宛先の席の点呼受付の「いまの運行管理者」を未登録に戻す (席の「変更」と同じ)
 * - 席を選ぶと、その席の点呼受付の「いまの運行管理者」を席に聞いて出す (ログアウトの後にも聞き直す)
 * - 同じ返事で、その席の PC の拠点カメラ拡張の版も出す。「拡張を更新」で、離れた席の拡張に更新の確認を始めさせる
 * - 「Windows のログを取る」で、宛先の席の PC の Windows のログを報告メールで受け取る (`utils/windows-log`)
 */
import type { TenkoOffice } from '~/types'
import { getTenkoOffices, listCamHostKeys } from '~/utils/api'
import { kioskDeviceIdFromSub } from '~/utils/kiosk-remote'
import { runPageUpdate } from '~/utils/page-update'
import { readSeatManager, runSeatManagerLogout } from '~/utils/seat-manager-logout'
import { requestExtensionUpdateText, requestWindowsLogText } from '~/utils/windows-log'
import { createTestCallStream, seatTestRoomId, type TestCallKind, type TestCallSeat } from '~/utils/test-call-stream'

const config = useRuntimeConfig()
const webRtc = useWebRtc('device')
const { getSignalingToken } = useSignalingToken()

/** 宛先の候補 = 運行管理者席の鍵 (受け画面は同じ鍵の ID `alarm-<指紋>` を名乗る) */
const seats = ref<TestCallSeat[]>([])
const seatId = ref('')
const useCamera = ref(false)
/** 着信の種類 (遠隔点呼の受け画面 / IT点呼 の受け画面のどちらに出すか) */
const kind = ref<TestCallKind>('remote')
const roomId = ref<string | null>(null)
const starting = ref(false)
const error = ref<string | null>(null)
/** 拠点カメラを出す営業所 (点呼端末の登録がある営業所だけ)。空 = 出さない */
const offices = ref<TenkoOffice[]>([])
const officeId = ref('')
/** 「相手の画面を更新」の問い合わせ中か・結果の文言 */
const pageUpdating = ref(false)
const pageUpdateMessage = ref<string | null>(null)

/** 宛先の席の画面を新しい版へ読み込み直させる (通話中でも出せる。席が使用中なら「使用中でした」と返る) */
async function pageUpdate() {
  pageUpdating.value = true
  // 席は新しい版をその場で探しに行くので、返事まで数十秒かかることがある
  pageUpdateMessage.value = '相手の席に問い合わせています… (新しい版を探すので数十秒かかることがあります)'
  pageUpdateMessage.value = await runPageUpdate(seatId.value, (m) => { pageUpdateMessage.value = m })
  pageUpdating.value = false
}

/** 「相手の運行管理者をログアウト」の問い合わせ中か・結果の文言 */
const loggingOut = ref(false)
const logoutMessage = ref<string | null>(null)

async function logoutSeat() {
  loggingOut.value = true
  logoutMessage.value = '相手の席に問い合わせています…'
  const target = seatId.value
  const message = await runSeatManagerLogout(target)
  // 待つ間に別の席を選んでいたら、その席の結果に見えないように出さない
  if (seatId.value === target) {
    logoutMessage.value = message
    void loadSeatManager()
  }
  loggingOut.value = false
}
/** 「Windows のログを取る」の期間 (いつまで = 日本時間の日時。空なら今・そこから前の時間数)・問い合わせ中か・結果の文言 */
const windowsLogUntil = ref('')
const windowsLogHours = ref(24)
const windowsLogLoading = ref(false)
const windowsLogMessage = ref<string | null>(null)

async function takeWindowsLog() {
  windowsLogLoading.value = true
  windowsLogMessage.value = '相手の席に頼んでいます…'
  const target = seatId.value
  const message = await requestWindowsLogText(target, windowsLogUntil.value, windowsLogHours.value)
  // 待つ間に別の席を選んでいたら、その席の結果に見えないように出さない
  if (seatId.value === target) windowsLogMessage.value = message
  windowsLogLoading.value = false
}

/** 結果の文の「コピー」の結果。文が変わったら (取り直し・席の選び直し) 戻す */
const COPIED_MS = 2000
const windowsLogCopy = ref<'copied' | 'failed' | null>(null)
let copiedTimer: ReturnType<typeof setTimeout> | undefined
function resetWindowsLogCopy() {
  clearTimeout(copiedTimer)
  windowsLogCopy.value = null
}
watch(windowsLogMessage, resetWindowsLogCopy)
onUnmounted(resetWindowsLogCopy)

async function copyWindowsLogMessage() {
  resetWindowsLogCopy()
  try {
    await navigator.clipboard.writeText(windowsLogMessage.value!)
    windowsLogCopy.value = 'copied'
    copiedTimer = setTimeout(resetWindowsLogCopy, COPIED_MS)
  }
  catch {
    windowsLogCopy.value = 'failed'
  }
}

/** 「拡張を更新」の問い合わせ中か・結果の文言 */
const extensionUpdating = ref(false)
const extensionUpdateMessage = ref<string | null>(null)
/** 拡張は更新で自分を読み込み直すので、ログを読んでいる途中に重ねない (片方の待ちの間は、もう片方も押せない) */
const extensionBusy = computed(() => windowsLogLoading.value || extensionUpdating.value)

async function updateExtension() {
  extensionUpdating.value = true
  extensionUpdateMessage.value = '相手の席に頼んでいます…'
  const target = seatId.value
  const message = await requestExtensionUpdateText(target)
  // 待つ間に別の席を選んでいたら、その席の結果に見えないように出さない
  if (seatId.value === target) extensionUpdateMessage.value = message
  extensionUpdating.value = false
}

// 別の席を選んだら、前の席の結果を残さない
watch(seatId, () => {
  logoutMessage.value = null
  windowsLogMessage.value = null
  extensionUpdateMessage.value = null
  void loadSeatManager()
})

/** 選んだ席の「いまの運行管理者」(聞いている間は「確認中...」、席を選んでいない・聞けない席は null) */
const seatManager = ref<string | null>(null)
/** 選んだ席の拡張の版 (null = 拡張が無いか返事が無い、undefined = 聞いている間・版を返さない席で、行ごと出さない) */
const extensionVersion = ref<string | null>()
const seatManagerLoading = ref(false)
let seatManagerSeq = 0
async function loadSeatManager() {
  const seq = ++seatManagerSeq
  extensionVersion.value = undefined
  if (!seatId.value || deskSelected.value) {
    seatManager.value = null
    seatManagerLoading.value = false
    return
  }
  seatManagerLoading.value = true
  seatManager.value = '確認中...'
  const info = await readSeatManager(seatId.value)
  // 待つ間に席を替えた・聞き直した
  if (seq !== seatManagerSeq) return
  seatManager.value = info.manager
  extensionVersion.value = info.extensionVersion
  seatManagerLoading.value = false
}

/** 発信した席の名前 (状態の文言に使う) */
const seatName = ref('')
let stopStream: (() => void) | null = null

/** 受け画面が名乗る席の ID (`alarm:<指紋>` → `alarm-<指紋>`。覚えた PC の `desk-…` はそのまま) */
function seatIdOf(s: TestCallSeat): string {
  return kioskDeviceIdFromSub(s.device_id)!
}

/** 選んだ宛先がログインを覚えた PC か。機体が無く「画面を更新」の命令は届かないので、ボタンを出さない */
const deskSelected = computed(() => seats.value.some(s => s.desk && seatIdOf(s) === seatId.value))

/**
 * 宛先の選択肢の文言。名前が同じ・似た席を見分けられるよう、開発用の印と鍵の ID を添える
 * (2026-12-10 ユーザー指摘「端末の ID も開発用かも出して わからん」)
 */
function seatLabel(s: TestCallSeat): string {
  return [s.label ?? '名前なし', ...(s.dev ? ['[開発用]'] : []), ...(s.desk ? ['ログインを覚えた PC'] : []), `ID ${seatIdOf(s)}`].join(' / ')
}

/** 同じ名前の営業所 (本社営業所 等) が別の事業者にあるので、事業者名を前に付ける */
function officeLabel(o: TenkoOffice): string {
  return o.company_name ? `${o.company_name} ${o.name}` : o.name
}

onMounted(async () => {
  try {
    seats.value = (await listCamHostKeys()).seats ?? []
  }
  catch {
    error.value = '運行管理者席の一覧を読めませんでした'
  }
  try {
    offices.value = (await getTenkoOffices()).offices.filter(o => o.device_ids.length > 0)
  }
  catch {
    // 営業所が読めなくても発信はできる (拠点カメラが出ないだけ)
  }
})

async function openStream(): Promise<{ stream: MediaStream, stop: () => void }> {
  if (useCamera.value) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true })
      return { stream, stop: () => stream.getTracks().forEach(t => t.stop()) }
    }
    catch {
      error.value = 'カメラ・マイクを開けなかったので、見本の映像で発信します'
    }
  }
  return createTestCallStream()
}

async function start() {
  starting.value = true
  error.value = null
  const opened = await openStream()
  const id = seatTestRoomId(seatId.value, kind.value)
  const wsUrl = (config.public.signalingUrl as string).replace(/^https/, 'wss').replace(/^http:/, 'ws:')
  try {
    // 営業所の点呼端末 (先頭の 1 台) を名乗る。受け画面はその端末に結び付いた監視カメラを出す
    const siteDeviceId = offices.value.find(o => o.id === officeId.value)?.device_ids[0]
    // 発信するのはログイン済みのシステム管理者 (この PC の端末の鍵ではなく)
    await webRtc.connect(wsUrl, id, 'room', await getSignalingToken('admin') ?? undefined, siteDeviceId)
    await webRtc.startStreaming(opened.stream)
    stopStream = opened.stop
    seatName.value = seats.value.find(s => seatIdOf(s) === seatId.value)!.label ?? '名前なし'
    roomId.value = id
  }
  catch {
    opened.stop()
    webRtc.disconnect()
    error.value = 'シグナリングサーバーへの接続に失敗しました'
  }
  starting.value = false
}

function stop() {
  webRtc.disconnect()
  stopStream?.()
  stopStream = null
  roomId.value = null
}

const statusText = computed(() => {
  if (!webRtc.isConnected.value) return '接続中...'
  if (!webRtc.isPeerConnected.value) return `${seatName.value} に着信中 (応答待ち)`
  return `${seatName.value} と通話中`
})

onUnmounted(stop)
</script>

<template>
  <div class="space-y-4" data-testid="test-call">
    <div>
      <h2 class="text-lg font-bold text-gray-800">テスト着信・席のログアウト</h2>
      <p class="text-sm text-gray-500 mt-1">
        乗務員の端末の代わりに、選んだ運行管理者席の「遠隔点呼」へ着信を出します。ほかの席には出ません。点呼の記録は作りません。
      </p>
      <p class="text-sm text-gray-500 mt-1" data-testid="test-call-logout-guide">
        席を選んで「相手の運行管理者をログアウト」を押すと、離れた席の点呼受付の「いまの運行管理者」をログアウトできます。
      </p>
    </div>

    <div v-if="!roomId" class="space-y-3">
      <label class="block text-sm text-gray-700">
        着信を出す席
        <select v-model="seatId" class="mt-1 block w-full max-w-md rounded-lg border border-gray-300 px-3 py-2" data-testid="test-call-seat">
          <option value="" disabled>選んでください</option>
          <option v-for="s in seats" :key="s.device_id" :value="seatIdOf(s)">{{ seatLabel(s) }}</option>
        </select>
      </label>
      <div class="flex flex-wrap items-center gap-2 text-sm text-gray-700" data-testid="test-call-seat-row">
        <template v-if="seatManager">
          <span>
            いまの運行管理者:
            <span class="font-semibold text-gray-900" data-testid="test-call-seat-manager">{{ seatManager }}</span>
          </span>
          <button
            class="px-2 py-0.5 text-xs rounded bg-gray-100 hover:bg-gray-200 text-gray-700 disabled:opacity-50"
            :disabled="seatManagerLoading"
            data-testid="test-call-seat-manager-reload"
            @click="loadSeatManager"
          >
            確認し直す
          </button>
        </template>
        <button
          v-if="!deskSelected"
          class="px-3 py-1.5 rounded-lg bg-red-100 hover:bg-red-200 text-red-700 disabled:opacity-50"
          :disabled="!seatId || loggingOut"
          data-testid="test-call-logout"
          @click="logoutSeat"
        >
          相手の運行管理者をログアウト
        </button>
        <span v-else class="text-gray-500" data-testid="test-call-logout-unsupported">「ログインを覚えた PC」は、ここからログアウトできません。</span>
        <span v-if="logoutMessage" class="text-gray-600" data-testid="test-call-logout-message">{{ logoutMessage }}</span>
      </div>
      <div v-if="seatId && !deskSelected" class="flex flex-wrap items-center gap-2 text-sm text-gray-700">
        <span v-if="extensionVersion !== undefined" data-testid="test-call-extension-version">
          拡張の版: {{ extensionVersion ?? '分かりません (拡張が無いか、返事がありません)' }}
        </span>
        <button
          class="px-3 py-1.5 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 disabled:opacity-50"
          :disabled="extensionBusy"
          data-testid="test-call-extension-update"
          @click="updateExtension"
        >
          拡張を更新
        </button>
        <span v-if="extensionUpdateMessage" class="text-gray-600" data-testid="test-call-extension-update-message">{{ extensionUpdateMessage }}</span>
      </div>
      <div class="text-sm text-gray-700">
        着信の種類
        <div class="mt-1 flex gap-4" data-testid="test-call-kind">
          <label class="flex items-center gap-1">
            <input v-model="kind" type="radio" name="test-call-kind" value="remote">
            遠隔点呼
          </label>
          <label class="flex items-center gap-1">
            <input v-model="kind" type="radio" name="test-call-kind" value="it">
            IT点呼
          </label>
        </div>
      </div>
      <label class="block text-sm text-gray-700">
        拠点カメラ (受け画面の横に出す監視カメラ)
        <select v-model="officeId" class="mt-1 block w-full max-w-md rounded-lg border border-gray-300 px-3 py-2" data-testid="test-call-office">
          <option value="">出さない</option>
          <option v-for="o in offices" :key="o.id" :value="o.id">{{ officeLabel(o) }}</option>
        </select>
      </label>
      <label class="flex items-center gap-2 text-sm text-gray-700">
        <input v-model="useCamera" type="checkbox" data-testid="test-call-use-camera">
        このパソコンのカメラ・マイクを使う (外すと見本の映像を送ります)
      </label>
      <button
        class="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-medium disabled:opacity-50"
        :disabled="starting || !seatId"
        data-testid="test-call-start"
        @click="start"
      >
        {{ starting ? '発信中...' : 'テスト着信を出す' }}
      </button>
    </div>

    <div v-else class="space-y-3">
      <div class="rounded-lg bg-blue-50 border border-blue-200 px-4 py-3 text-sm">
        <div class="font-semibold text-blue-800" data-testid="test-call-status">{{ statusText }}</div>
        <div class="text-blue-500 text-xs mt-0.5 font-mono">{{ roomId }}</div>
      </div>
      <RemoteCamera :stream="webRtc.remoteStream.value" />
      <button
        class="w-full py-2 text-sm rounded-lg bg-red-100 hover:bg-red-200 text-red-700 font-medium"
        data-testid="test-call-stop"
        @click="stop"
      >
        テスト着信を切る
      </button>
    </div>

    <div class="flex flex-wrap items-center gap-2">
      <button
        v-if="!deskSelected"
        class="px-3 py-1.5 text-sm rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 disabled:opacity-50"
        :disabled="!seatId || pageUpdating"
        data-testid="test-call-page-update"
        @click="pageUpdate"
      >
        相手の画面を更新
      </button>
      <span v-if="pageUpdateMessage" class="text-sm text-gray-600" data-testid="test-call-page-update-message">{{ pageUpdateMessage }}</span>
    </div>

    <div v-if="!deskSelected" class="space-y-2 text-sm text-gray-700" data-testid="test-call-windows-log">
      <p class="text-gray-500">相手の席の PC の Windows のログ (USB・電源・ネットワークなど) を、報告メールで受け取ります。</p>
      <div class="flex flex-wrap items-center gap-2">
        <label class="flex items-center gap-1">
          いつまで (空なら今)
          <input v-model="windowsLogUntil" type="datetime-local" class="rounded-lg border border-gray-300 px-2 py-1" data-testid="test-call-windows-log-until">
        </label>
        <label class="flex items-center gap-1">
          そこから前の
          <select v-model="windowsLogHours" class="rounded-lg border border-gray-300 px-2 py-1" data-testid="test-call-windows-log-hours">
            <option :value="24">24 時間</option>
            <option :value="48">48 時間</option>
          </select>
        </label>
        <button
          class="px-3 py-1.5 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 disabled:opacity-50"
          :disabled="!seatId || extensionBusy"
          data-testid="test-call-windows-log-take"
          @click="takeWindowsLog"
        >
          Windows のログを取る
        </button>
        <span v-if="windowsLogMessage" class="text-gray-600 select-text" data-testid="test-call-windows-log-message">{{ windowsLogMessage }}</span>
        <button
          v-if="windowsLogMessage && !windowsLogLoading"
          type="button"
          class="px-2 py-0.5 text-xs rounded bg-gray-100 hover:bg-gray-200 text-gray-700"
          data-testid="test-call-windows-log-copy"
          @click="copyWindowsLogMessage"
        >
          {{ windowsLogCopy === 'copied' ? 'コピーしました' : 'コピー' }}
        </button>
        <span v-if="windowsLogCopy === 'failed'" class="text-gray-600" data-testid="test-call-windows-log-copy-failed">コピーできませんでした</span>
      </div>
    </div>

    <div v-if="error" class="rounded-lg bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-800" data-testid="test-call-error">
      {{ error }}
    </div>
  </div>
</template>
