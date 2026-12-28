<script setup lang="ts">
import type { ApiEmployee, TenkoSession, DriverInfo } from '~/types'
import { tenkoStatusLabel } from '~/utils/tenko-status'
import { getEmployeeById, getEmployees, getTenkoSession, getDeviceSettings, getDriverInfo } from '~/utils/api'
import { tenkoTypeLabel } from '~/utils/tenko-type'
import { alcoholResultLabel, alcoholTone } from '~/utils/alcohol'
import { isSeatTestRoom, sampleTenkoSession } from '~/utils/test-call-stream'
import { isWindows7 } from '~/utils/legacy-browser'
import { rememberVerifiedManager } from '~/utils/last-gate-manager'

const props = defineProps<{
  initialRoomId?: string | null
  /**
   * 並べた IT点呼 の画面 (`TenkoDeskView`) が通話中・確認中。このあいだは通話を始めず、指の合図も受けない
   * (マイク・カメラと指静脈の機器を取り合わないため)
   */
  blocked?: boolean
  /**
   * 点呼受付に埋め込む。自前の一覧と映像の枠は出さず (着信は IT点呼 の画面の一覧に「遠隔」の行で並ぶ)、
   * `requestCall` で呼ばれたときの確認・全画面の通話・判定だけを受け持つ
   */
  embedded?: boolean
}>()
const emit = defineEmits<{
  /** 通話中・通話前の確認中か (並べた IT点呼 の画面を止めるため) */
  busy: [busy: boolean]
}>()

const config = useRuntimeConfig()
const { authenticatedManagerId, setManagerId, setVerifiedManager, loadFromDevice } = useManagerAuth()

// 管理者側 WebRTC。自分のカメラを待たずに繋ぎ、相手の映像を先に受ける (sendLater)
const webRtc = useWebRtc('admin', { sendLater: true })
const adminCamera = useCamera()
let adminAudioStream: MediaStream | null = null  // マイク音声 (WebRTC用)
const adminCombinedStream = ref<MediaStream | null>(null)  // 映像+音声 (TenkoVideoCall用)
// 通話を録る (運転者の顔と声が届いたかを後から確かめる。試験では録らない。Refs ippoan/alc-app#870)
const callRecording = useCallRecording()

// シグナリングサーバーからアクティブなルーム(device接続中)一覧を購読 (アプリ全体で 1 本)
const {
  activeRooms: allRooms,
  start: startWatchingRooms,
  stop: stopWatchingRooms,
  setJoined,
  reload: reloadActiveRooms,
} = useActiveRooms()
const activeRooms = computed(() => splitRooms(allRooms.value).remote)
const selectedRoomId = ref<string | null>(null)
const isCallActive = ref(false)
const isLoading = ref(false)
const loadError = ref<string | null>(null)

// デバイスに保存された管理者情報
const deviceManagerName = ref<string | null>(null)
/** この席に控えた運行管理者の行 (通話前の確認の「○○さんとして顔認証でやる」に使う。顔の登録の状態を見る) */
const deviceManager = ref<ApiEmployee | null>(null)
/** 控えた運行管理者の行を引く (引けなければ名前なし = 通話前の確認は顔認証の一覧の形になる) */
async function loadDeviceManager(id: string) {
  try {
    const emp = await getEmployeeById(id, 'tenko-monitor')
    if (authenticatedManagerId.value !== id) return
    deviceManagerName.value = emp.name
    deviceManager.value = emp
  }
  catch { deviceManagerName.value = null }
}
onMounted(() => {
  loadFromDevice()
  if (authenticatedManagerId.value) void loadDeviceManager(authenticatedManagerId.value)
})
// 着信の通知から開いたときは、端末の設定から控えを戻すのが画面を開いた後 (下の onMounted)。戻ったら行を引き直す
watch(authenticatedManagerId, (id) => {
  if (id && deviceManager.value?.id !== id) void loadDeviceManager(id)
})

// 通話前の確認 (指静脈)。運行管理者の画面の入口 (RoleAuthGate) と同じく指静脈だけで本人を確かめる
// (2026-11-02 ユーザー決定「顔認証外して静脈認証に統一」)
const pendingRoomId = ref<string | null>(null)
const veinConfirmActive = ref(false)

// 本番 flip 後の新版への載せ替えを、待機中のこの画面でも許す (Refs #345)。
// 運行管理者席は遠隔点呼の呼び出しを待って画面を開いたまま待機するので、キオスクと同じく
// ナビゲーションが起きず、申告しないと古い app shell を永久に掴み続ける (#341 の取りこぼし)。
// 通話中・確認中・読み込み中はリロードで失うものがあるので、そのあいだは申告を下ろす。
useKioskScreen().declareSafeToReload(
  () => !isCallActive.value && !veinConfirmActive.value && !isLoading.value,
)
// 通話中・確認中・読み込み中は、席の警告デバイスの更新を始めさせない (Refs ippoan/alc-app#425)。
// リロードの申告 (上) とは別の集合
useKioskScreen().declareDeviceBusy(
  () => isCallActive.value || veinConfirmActive.value || isLoading.value,
)

// 運転者情報パネル
const showDriverInfoPanel = ref(false)

// 運転者情報 (労働時間表示用)
const liveDriverInfo = ref<DriverInfo | null>(null)

// 通話中セッションのリアルタイムデータ
const liveSession = ref<TenkoSession | null>(null)
const liveEmployeeName = ref('')
let sessionPollTimer: ReturnType<typeof setInterval> | null = null

async function startSessionPolling(sessionId: string) {
  stopSessionPolling()
  // 初回即時取得
  await fetchSession(sessionId)
  // 3秒間隔でポーリング
  sessionPollTimer = setInterval(() => fetchSession(sessionId), 3000)
}

function stopSessionPolling() {
  if (sessionPollTimer) { clearInterval(sessionPollTimer); sessionPollTimer = null }
  liveSession.value = null
  liveEmployeeName.value = ''
  liveDriverInfo.value = null
}

async function fetchSession(sessionId: string) {
  try {
    const session = await getTenkoSession(sessionId, 'tenko-monitor')
    liveSession.value = session
    // 社員名 + 運転者情報を取得 (初回のみ)
    if (!liveEmployeeName.value && session.employee_id) {
      try {
        const employees = await getEmployees('tenko-monitor')
        const emp = employees.find(e => e.id === session.employee_id)
        if (emp) liveEmployeeName.value = emp.name
      } catch { /* ignore */ }
      try {
        liveDriverInfo.value = await getDriverInfo(session.employee_id, 'tenko-monitor')
      } catch { /* ignore */ }
    }
  } catch { /* セッション未作成の場合は無視 */ }
}

// 表示名は `~/utils/tenko-status.ts` に集約 (Refs ippoan/alc-app#343)
const statusLabel = tenkoStatusLabel

function statusColor(s: string) {
  if (s === 'completed') return 'bg-green-100 text-green-800'
  if (s === 'cancelled') return 'bg-red-100 text-red-800'
  if (s === 'interrupted') return 'bg-orange-100 text-orange-800'
  return 'bg-yellow-100 text-yellow-800'
}

function alcoholLabel(r: string | null, v: number | null) {
  if (!r) return '-'
  return alcoholResultLabel(r, v ?? 0)
}

function alcoholColor(r: string | null, v: number | null) {
  if (!r) return ''
  // 緑かそれ以外か。判定は alcoholTone に集約 (pass / fail も helper が扱う)
  if (alcoholTone(r, v ?? 0) === 'green') return 'text-green-700'
  return 'text-red-700 font-semibold'
}

function safetyLabel(sj: TenkoSession['safety_judgment']) {
  if (!sj) return '-'
  return sj.status === 'pass' ? '合格' : '不合格'
}

function safetyColor(sj: TenkoSession['safety_judgment']) {
  if (!sj) return ''
  return sj.status === 'pass' ? 'text-green-700' : 'text-red-700 font-semibold'
}

function selfDeclLabel(key: string) {
  const map: Record<string, string> = { illness: '疾病', fatigue: '疲労', sleep_deprivation: '睡眠不足' }
  return map[key] || key
}

// WebSocket用: https://→wss:// または http://→ws://
const signalingWsUrl = (config.public.signalingUrl as string).replace(/^https/, 'wss').replace(/^http:/, 'ws:')

/** 並べた IT点呼 の画面が通話中で、通話を始められなかった */
const blockedByIt = ref(false)
watch(() => props.blocked, (b) => { if (!b) blockedByIt.value = false })

/**
 * セッションカードクリック → 指静脈の確認を出す。
 * 点呼受付の席が生体 (顔・指静脈) で確かめた運行管理者 `manager` を渡したら、確認を出さずにその人で通話を始める
 * (席と遠隔で 2 度確かめない。Refs ippoan/alc-app#1015)。権限が無ければ確認を開いて理由を出す
 */
async function requestCall(roomId: string, manager?: ApiEmployee) {
  if (props.blocked) {
    console.log(`[remote-confirm] request room=${roomId} blocked`)
    blockedByIt.value = true
    return
  }
  console.log(`[remote-confirm] request room=${roomId} manager=${manager ? manager.id.slice(0, 8) : '-'} seat=${remoteFaceEmployee.value ? remoteFaceEmployee.value.id.slice(0, 8) : '-'}`)
  pendingRoomId.value = roomId
  if (manager) {
    const reason = await onManagerVein(manager)
    if (reason) {
      remoteFaceError.value = reason
      veinConfirmActive.value = true
    }
    return
  }
  veinConfirmActive.value = true
}

/**
 * 指静脈で特定できた人を確かめて通話を始める。運行管理者・管理者でなければ理由を返す (確認は閉じない)。
 * 確かめた人をこの端末の運行管理者として控える (判定の記録に使う)。生体 (指静脈・顔) で確かめた運行管理者
 * (`verifiedManager`) にも入れる — 点呼の再開・中断で終了の責任者の氏名になる
 */
async function onManagerVein(emp: ApiEmployee): Promise<string | null> {
  if (!emp.role.includes('manager') && !emp.role.includes('admin')) {
    console.log(`[remote-confirm] not manager emp=${emp.id.slice(0, 8)}`)
    return `${emp.name}さんには運行管理者の権限がありません`
  }
  console.log(`[remote-confirm] verified emp=${emp.id.slice(0, 8)} room=${pendingRoomId.value ?? '-'}`)
  setVerifiedManager(emp)
  // 運行管理者の入口の「○○さんとして顔認証で入る」もこの人に変える (Refs ippoan/alc-app#1114)
  rememberVerifiedManager(emp)
  deviceManagerName.value = emp.name
  deviceManager.value = emp
  veinConfirmActive.value = false
  remoteFaceActive.value = false
  remoteFaceError.value = null
  const roomId = pendingRoomId.value
  if (roomId) await startCall(roomId)
  return null
}

watch(() => isCallActive.value || veinConfirmActive.value, b => emit('busy', b), { immediate: true })
// 点呼受付 (embedded) は一覧を IT点呼 の画面が出すので、「通話する」をここへ渡す
defineExpose({ requestCall, startTrial })

function cancelVeinConfirm() {
  console.log(`[remote-confirm] cancel room=${pendingRoomId.value ?? '-'}`)
  veinConfirmActive.value = false
  pendingRoomId.value = null
  remoteFaceActive.value = false
  remoteFaceError.value = null
}

// 通話前の確認の「○○さんとして顔認証でやる」(Refs ippoan/alc-app#975)。この席に前に入った運行管理者がいるときだけ出す
// (顔認証は 1:1 で、誰か分からない状態からは確かめられない)。通ったら指静脈と同じく権限を見て通話を始める
/** 顔認証の画面を出している (指の合図で照合しない) */
const remoteFaceActive = ref(false)
/** 顔で通った人で通話を始められなかった理由 */
const remoteFaceError = ref<string | null>(null)
/** 顔認証で確かめる人 (この席に控えた運行管理者) */
const remoteFaceEmployee = computed(() =>
  deviceManager.value && deviceManager.value.id === authenticatedManagerId.value ? deviceManager.value : null)

async function onRemoteFaceVerified() {
  remoteFaceError.value = await onManagerVein(deviceManager.value!)
}

// 通話前の確認を点呼受付の着信の確認と同じ形にする (2026-12-14 ユーザー指示「IT点呼と同じ流れ」)。
// 控えた運行管理者がいれば「そのまま通話」(その人の顔認証へ) と「登録を変えて通話」、いなければ・変えるなら
// 顔認証の一覧から選ぶ (社員番号から引いて顔認証も可。社員番号だけでは通さない)。どの段でも指静脈で通る
/** 「登録を変えて通話」を押した (顔認証の一覧を出す) */
const changingManager = ref(false)
/** 「そのまま通話」を押した (控えた運行管理者の顔認証を出す) */
const keepManagerFace = ref(false)
/** 顔認証の一覧に出す社員 (席の鍵で読む。読み込み中 undefined・取れなかった null) */
const confirmEmployees = shallowRef<ApiEmployee[] | null | undefined>(undefined)
watch(veinConfirmActive, async (active) => {
  changingManager.value = false
  keepManagerFace.value = false
  if (!active) return
  console.log(`[remote-confirm] open room=${pendingRoomId.value ?? '-'} seat=${remoteFaceEmployee.value ? remoteFaceEmployee.value.id.slice(0, 8) : '-'}`)
  if (confirmEmployees.value) return
  confirmEmployees.value = await getEmployees('tenko-monitor').catch(() => null)
})

/** 「そのまま通話」 */
function onKeepManager() {
  console.log('[remote-confirm] keep (face)')
  keepManagerFace.value = true
}

/** 「登録を変えて通話」 */
function onChangeManager() {
  console.log('[remote-confirm] change')
  changingManager.value = true
}

/** 顔認証の一覧 (か社員番号) で選んだ人の顔が一致した */
async function onListFaceVerified(emp: ApiEmployee) {
  console.log(`[remote-confirm] list face emp=${emp.id.slice(0, 8)}`)
  remoteFaceError.value = await onManagerVein(emp)
}

async function loadActiveRooms() {
  isLoading.value = true
  loadError.value = null
  if (!await reloadActiveRooms()) {
    loadError.value = '接続中デバイスの取得に失敗しました'
  }
  isLoading.value = false
}

/** 通話の世代。カメラを待つあいだに通話終了・別の通話が来たら、遅れて開いたカメラは閉じる */
let callGeneration = 0

/** 自分のカメラとマイクを同時に開く。マイクを拒否されたら映像だけ */
async function openLocalMedia(): Promise<MediaStream | null> {
  const openMic = async () => {
    try { return await navigator.mediaDevices.getUserMedia({ audio: true, video: false }) }
    catch { return null }
  }
  const [, audio] = await Promise.all([adminCamera.start('user'), openMic()])
  adminAudioStream = audio
  const video = adminCamera.stream.value
  if (!video || !audio) return video
  return new MediaStream([...video.getVideoTracks(), ...audio.getAudioTracks()])
}

/**
 * 相手の映像を先に出す: 全画面を開いて signaling に繋ぐのと、自分のカメラ・マイクを開くのを並べて走らせる。
 * 以前はカメラ → マイク → 接続の順に待っていたので、相手の映像が出るまでが長かった (2026-12-01 ユーザー指摘)
 */
async function startCall(roomId: string) {
  if (isCallActive.value) endCall()
  const generation = ++callGeneration

  selectedRoomId.value = roomId
  isCallActive.value = true
  setJoined(roomId)
  // テスト着信 (システム管理者の「テスト着信」) には点呼の記録が無いので、見本の点呼データを出す
  if (isSeatTestRoom(roomId)) {
    liveSession.value = sampleTenkoSession(roomId, 'テスト着信')
    liveEmployeeName.value = '見本 運転者'
  }
  else {
    startSessionPolling(roomId)
  }
  const media = openLocalMedia()
  media.catch(() => {})  // 接続が先に失敗したときの未処理の拒否を出さない
  try {
    await webRtc.connect(signalingWsUrl, roomId)
    const stream = await media
    if (generation !== callGeneration) {
      stream?.getTracks().forEach(t => t.stop())
      return
    }
    adminCombinedStream.value = stream
    if (stream) await webRtc.startStreaming(stream)
    // 終わった通話の録画は始めない。roomId = 点呼の記録の id。scope は getTenkoSession と同じ。
    // テスト着信は点呼の記録が無いので録画しない
    if (generation === callGeneration && !isSeatTestRoom(roomId)) {
      callRecording.start({
        sessionId: roomId, side: 'manager', localAudio: adminAudioStream, remoteStream: webRtc.remoteStream, scope: 'tenko-monitor',
      })
    }
  }
  catch {
    if (generation !== callGeneration) return
    endCall()
    loadError.value = 'ビデオ通話の開始に失敗しました'
  }
}

/**
 * 遠隔点呼の試験 (IT点呼の画面のハンバーガーから)。乗務員の端末とは繋がず、通話と同じ全画面を開いて
 * 自分のカメラ・マイクと、選んだ営業所の点呼端末に紐づく拠点カメラを映す。点呼のデータと判定は出ない
 */
const trial = ref<{ label: string, deviceIds: string[] } | null>(null)

async function startTrial(label: string, deviceIds: string[]) {
  if (isCallActive.value) endCall()
  const generation = ++callGeneration
  trial.value = { label, deviceIds }
  liveSession.value = sampleTenkoSession('trial', label)
  liveEmployeeName.value = '見本 運転者'
  selectedRoomId.value = 'trial'
  isCallActive.value = true
  try {
    const stream = await openLocalMedia()
    if (generation !== callGeneration) {
      stream?.getTracks().forEach(t => t.stop())
      return
    }
    adminCombinedStream.value = stream
  }
  catch {
    // カメラが無くても拠点カメラは試せるので、全画面は閉じない
  }
}

/** テスト着信の通話中か (見本の点呼データ・判定は保存しない) */
const testCall = computed(() => isCallActive.value && !!selectedRoomId.value && isSeatTestRoom(selectedRoomId.value))

/** Win7 の席 (Chrome 109) は拠点カメラと ICE が通らないので、着信の通話では拠点カメラを出さない (試験は今までどおり) */
const win7 = isWindows7()

/** 拠点カメラを引く端末。試験なら選んだ営業所の端末、通話なら乗務員の端末が申告した ID (Win7 の席は出さない) */
const siteDeviceIds = computed(() =>
  trial.value?.deviceIds ?? (webRtc.peerDeviceId.value && !win7 ? [webRtc.peerDeviceId.value] : []),
)

/** 映像に重ねた点呼の情報を最小化しているか (通話ごとに開いた状態から始める) */
const infoCollapsed = ref(false)
watch(isCallActive, (active) => { if (active) infoCollapsed.value = false })

function endCall() {
  // 最後の区切りを上げる (通話を切る前に止める)
  void callRecording.stop()
  callGeneration += 1
  trial.value = null
  stopSessionPolling()
  webRtc.disconnect()
  adminCamera.stop()
  adminAudioStream?.getTracks().forEach(t => t.stop())
  adminAudioStream = null
  adminCombinedStream.value = null
  isCallActive.value = false
  selectedRoomId.value = null
  setJoined(null)
}

/**
 * 判定を送ったら通話を終えて一覧へ戻る (IT点呼の `TenkoItAdminView` の `onJudged` と同じ)。
 * 残すと画面が閉じず、もう一度押して「判定の送信に失敗しました」になる (2026-11-02 実機)
 */
function onJudged(): void {
  endCall()
  liveSession.value = null
}

const { deviceId, deviceSettingsToken } = useAuth()

onMounted(async () => {
  // 着信通知モード: ルーム読み込みより先に管理者IDを復元 (requestCall で id_input スキップするため)
  if (props.initialRoomId && !authenticatedManagerId.value && deviceId.value) {
    try {
      const settings = await getDeviceSettings(deviceId.value, deviceSettingsToken.value)
      if (settings.last_login_employee_id) {
        setManagerId(settings.last_login_employee_id)
      }
    } catch { /* best effort */ }
  }

  loadActiveRooms()
  startWatchingRooms()
})

// initialRoomId 指定時、ルームが現れたら自動で requestCall
const autoConnectTriggered = ref(false)
watch(activeRooms, (rooms) => {
  if (props.initialRoomId && !autoConnectTriggered.value && rooms.includes(props.initialRoomId) && !isCallActive.value && !veinConfirmActive.value) {
    autoConnectTriggered.value = true
    requestCall(props.initialRoomId)
  }
})

onUnmounted(() => {
  void callRecording.stop()
  stopSessionPolling()
  stopWatchingRooms()
  webRtc.disconnect()
  adminCamera.stop()
  adminAudioStream?.getTracks().forEach(t => t.stop())
  adminAudioStream = null
  adminCombinedStream.value = null
})
</script>

<template>
  <div v-if="embedded && (blockedByIt || loadError)" class="space-y-2">
    <div v-if="blockedByIt" class="rounded-lg bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-800" data-testid="remote-blocked-by-it">
      IT点呼の通話中です。終わってから応答してください
    </div>
    <div v-if="loadError" class="rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">
      {{ loadError }}
    </div>
  </div>
  <div v-if="!embedded" class="space-y-4">
    <div class="flex items-center justify-between">
      <h2 class="text-lg font-bold text-gray-800">遠隔点呼モニター</h2>
      <button
        class="text-sm px-3 py-1.5 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 transition-colors"
        :disabled="isLoading"
        @click="loadActiveRooms"
      >
        更新
      </button>
    </div>

    <div v-if="blockedByIt" class="rounded-lg bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-800" data-testid="remote-blocked-by-it">
      IT点呼の通話中です。終わってから応答してください
    </div>
    <div v-if="loadError" class="rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">
      {{ loadError }}
    </div>

    <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <!-- 左: ビデオ通話パネル -->
      <div class="space-y-3">
        <h3 class="text-sm font-semibold text-gray-600">ビデオ通話</h3>

        <div v-if="selectedRoomId && isCallActive">
          <TenkoVideoCall
            :local-stream="adminCombinedStream"
            :remote-stream="webRtc.remoteStream.value"
            :is-peer-connected="webRtc.isPeerConnected.value"
            :is-connected="webRtc.isConnected.value"
            :audio-levels="callRecording.levels.value"
          />

          <div class="mt-2 rounded-lg bg-blue-50 border border-blue-200 px-4 py-3 text-sm">
            <div class="font-semibold text-blue-800">接続中</div>
            <div class="text-blue-500 text-xs mt-0.5 font-mono">{{ selectedRoomId }}</div>
          </div>

          <div class="mt-2">
            <button
              class="w-full py-2 text-sm rounded-lg bg-red-100 hover:bg-red-200 text-red-700 font-medium transition-colors"
              @click="endCall"
            >
              通話終了
            </button>
          </div>
        </div>

        <div
          v-else
          class="flex items-center justify-center aspect-video rounded-xl bg-gray-100 text-gray-400 text-sm"
        >
          右のリストからデバイスを選択して通話開始
        </div>
      </div>

      <!-- 右: 接続中デバイス一覧 -->
      <div class="space-y-3">
        <h3 class="text-sm font-semibold text-gray-600">
          接続待ちデバイス
          <span class="ml-1 text-gray-400">({{ activeRooms.length }}台)</span>
        </h3>

        <div v-if="isLoading && activeRooms.length === 0" class="text-center py-8 text-gray-400 text-sm">
          読み込み中...
        </div>

        <div v-else-if="activeRooms.length === 0" class="text-center py-8 text-gray-400 text-sm">
          接続中のデバイスはありません
        </div>

        <div
          v-for="roomId in activeRooms"
          :key="roomId"
          class="rounded-xl border p-4 cursor-pointer transition-colors"
          :class="selectedRoomId === roomId && isCallActive
            ? 'border-blue-400 bg-blue-50'
            : 'border-gray-200 bg-white hover:border-gray-300 hover:bg-gray-50'"
          @click="requestCall(roomId)"
        >
          <div class="flex items-center justify-between">
            <div class="flex items-center gap-2">
              <span class="w-2 h-2 rounded-full bg-green-400 animate-pulse" />
              <span class="text-sm font-medium text-gray-800">デバイス接続中</span>
            </div>
            <span class="text-xs px-2 py-0.5 rounded-full bg-green-100 text-green-700 font-medium">
              待機中
            </span>
          </div>
          <div class="mt-1 text-xs text-gray-400 font-mono truncate">{{ roomId }}</div>
          <div class="mt-2 text-xs text-blue-600 font-medium">
            クリックして通話開始 →
          </div>
        </div>
      </div>
    </div>

  </div>

  <!--
    通話中全画面オーバーレイ。相手の映像を画面いっぱいに出し、点呼データ (拠点カメラを含む) は映像の左に重ねて
    最小化できる。下には判定 (OK / NG) だけを大きく出す — 横に並べていたときは判定までスクロールが要った
    (2026-12-10 ユーザー指摘「今スクロール必要なのがいや」)
  -->
  <div
    v-if="isCallActive && selectedRoomId"
    class="fixed inset-0 z-40 bg-gray-900 flex flex-col"
  >
    <!-- 映像エリア (PiP・ボタン含む) -->
    <div class="flex-1 relative min-h-0 min-w-0">
      <TenkoVideoCall
        :local-stream="adminCombinedStream"
        :remote-stream="webRtc.remoteStream.value"
        :is-peer-connected="webRtc.isPeerConnected.value"
        :is-connected="webRtc.isConnected.value"
        :fullscreen="true"
        :audio-levels="callRecording.levels.value"
        class="w-full h-full"
      >
        <template #below-pip>
        <!--
          画面の下の列に出す点呼データ (拠点カメラを含む。2 列で背を低くする)。`TenkoVideoCall` の `below-pip` に差し込み、
          左から 点呼の情報・自分の映像・ボタン の順で右に寄せ、自分の映像と高さをそろえる (あふれた分は欄の中でスクロール)。
          「最小化」で見出しだけにできる (2026-12-10 ユーザー指摘「そろえて横並びにして 画面下に」)
        -->
        <div
          v-if="siteDeviceIds.length || liveSession"
          data-testid="remote-call-side"
          class="min-w-0 w-72 flex flex-col rounded-lg bg-white/90 shadow-lg overflow-hidden text-xs pointer-events-auto"
          :class="infoCollapsed ? '' : 'h-32 sm:h-40'"
        >
          <div class="shrink-0 flex items-center justify-between px-3 py-1.5 bg-gray-800 text-white">
            <span class="text-xs font-semibold">点呼の情報</span>
            <button
              class="px-2 py-0.5 text-xs rounded bg-white/20 hover:bg-white/30"
              data-testid="remote-call-side-toggle"
              @click="infoCollapsed = !infoCollapsed"
            >
              {{ infoCollapsed ? '開く' : '最小化' }}
            </button>
          </div>
          <div v-show="!infoCollapsed" class="flex-1 min-h-0 overflow-y-auto" data-testid="remote-call-side-body">
          <!-- 乗務員の端末が申告した端末 ID に紐づく拠点カメラ。通話を終えるとオーバーレイごと外れて切れる -->
          <div v-for="id in siteDeviceIds" :key="id" class="shrink-0 bg-gray-800 px-3 py-2">
            <TenkoSiteCameras :device-id="id" />
          </div>

          <!-- 点呼データテーブル -->
          <div v-if="liveSession" class="shrink-0 bg-white">
            <!-- ヘッダー (細長い欄なので折り返す) -->
            <div class="px-3 py-1 border-b border-gray-200 flex flex-wrap items-center gap-1">
              <span class="font-bold text-sm text-gray-800">{{ liveEmployeeName || liveSession.employee_id.slice(0, 8) }}</span>
              <span v-if="trial || testCall" class="text-xs px-1.5 py-0.5 rounded-full bg-gray-200 text-gray-700 font-bold" data-testid="remote-trial-sample">見本</span>
              <span class="text-xs px-1.5 py-0.5 rounded-full" :class="liveSession.tenko_type === 'pre_operation' ? 'bg-blue-100 text-blue-700' : 'bg-purple-100 text-purple-700'">
                {{ tenkoTypeLabel(liveSession.tenko_type) }}
              </span>
              <span class="text-xs px-1.5 py-0.5 rounded-full" :class="statusColor(liveSession.status)">
                {{ statusLabel(liveSession.status) }}
              </span>
              <!--
                自動点呼から切り替わってきた点呼の印 (Refs ippoan/alc-app-s3#135)。
                血圧が測れず遠隔へ移ってきた点呼は、最初から遠隔の点呼と扱いが違う
                (運行管理者が血圧を口頭で確認する) ので、一目で分かるようにする。
                値を埋めるのはサーバ側の別 PR。
              -->
              <span
                v-if="liveSession.escalated_to_remote_at"
                class="text-xs px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-800 font-bold"
              >
                自動点呼から切替
              </span>
              <!--
                運行管理者がいつでも中断・再開・取消できる (Refs ippoan/alc-app#676)。再開すると中断した段から続く。
                押した後は 3 秒の取り直しを待たずに点呼を取り直す。
                見本の点呼 (試験・テスト着信) には記録が無いので出さない
              -->
              <TenkoSessionActions
                v-if="!trial && !testCall"
                class="ml-auto"
                :session-id="liveSession.id"
                :status="liveSession.status"
                :session="liveSession"
                @done="fetchSession(liveSession.id)"
              />
            </div>
            <!-- データ項目 (2 列。各項目は見出しの下に値。2026-12-10 ユーザー指摘「右下に 2 列で出せばいいかも」) -->
            <div class="grid grid-cols-2 gap-px bg-gray-100" data-testid="remote-call-side-grid">
              <div class="px-2 py-1 flex flex-col bg-white">
                <span class="text-xs text-gray-500">アルコール</span>
                <div>
                  <span class="text-sm font-semibold" :class="alcoholColor(liveSession.alcohol_result, liveSession.alcohol_value)">{{ alcoholLabel(liveSession.alcohol_result, liveSession.alcohol_value) }}</span>
                  <span v-if="liveSession.alcohol_value != null" class="text-xs text-gray-500 ml-1">{{ liveSession.alcohol_value }} mg/L</span>
                </div>
              </div>
              <div class="px-2 py-1 flex flex-col bg-white">
                <span class="text-xs text-gray-500">体温</span>
                <span class="text-sm font-semibold text-gray-800">{{ liveSession.temperature != null ? `${liveSession.temperature}°C` : '-' }}</span>
              </div>
              <div class="px-2 py-1 flex flex-col bg-white">
                <span class="text-xs text-gray-500">血圧</span>
                <span class="text-sm font-semibold text-gray-800">{{ liveSession.systolic != null && liveSession.diastolic != null ? `${liveSession.systolic}/${liveSession.diastolic} mmHg` : '-' }}</span>
              </div>
              <div class="px-2 py-1 flex flex-col bg-white">
                <span class="text-xs text-gray-500">脈拍</span>
                <span class="text-sm font-semibold text-gray-800">{{ liveSession.pulse != null ? `${liveSession.pulse} bpm` : '-' }}</span>
              </div>
              <div class="px-2 py-1 flex flex-col bg-white">
                <span class="text-xs text-gray-500">自己申告</span>
                <div v-if="liveSession.self_declaration">
                  <template v-for="(val, key) in { illness: liveSession.self_declaration.illness, fatigue: liveSession.self_declaration.fatigue, sleep_deprivation: liveSession.self_declaration.sleep_deprivation }" :key="key">
                    <span v-if="val" class="inline-block mr-1 text-xs px-1.5 py-0.5 rounded-full bg-red-100 text-red-700">{{ selfDeclLabel(key) }}</span>
                  </template>
                  <span v-if="!liveSession.self_declaration.illness && !liveSession.self_declaration.fatigue && !liveSession.self_declaration.sleep_deprivation" class="text-sm text-green-700 font-semibold">異常なし</span>
                </div>
                <span v-else class="text-sm text-gray-400">-</span>
              </div>
              <div class="px-2 py-1 flex flex-col bg-white">
                <span class="text-xs text-gray-500">安全判定</span>
                <div>
                  <span class="text-sm font-semibold" :class="safetyColor(liveSession.safety_judgment)">{{ safetyLabel(liveSession.safety_judgment) }}</span>
                  <span v-if="liveSession.safety_judgment?.failed_items?.length" class="text-xs text-red-600 ml-1">{{ liveSession.safety_judgment.failed_items.join(', ') }}</span>
                </div>
              </div>
              <div class="px-2 py-1 flex flex-col bg-white">
                <span class="text-xs text-gray-500">日常点検</span>
                <div v-if="liveSession.daily_inspection">
                  <span v-if="['brakes','tires','lights','steering','wipers','mirrors','horn','seatbelts'].every(k => (liveSession!.daily_inspection as any)[k] === 'ok')" class="text-sm text-green-700 font-semibold">全項目OK</span>
                  <span v-else class="text-sm text-red-700 font-semibold">NG あり</span>
                </div>
                <span v-else class="text-sm text-gray-400">-</span>
              </div>
              <!-- 指示事項 (遠隔点呼で始めた業務前。運転者が通話の前に確かめた文。Refs ippoan/alc-app#1317) -->
              <div v-if="liveSession.instruction" class="col-span-2 px-2 py-1 flex flex-col bg-white" data-testid="remote-call-instruction">
                <span class="text-xs text-gray-500">指示事項</span>
                <span class="text-sm text-gray-800 whitespace-pre-wrap break-words">{{ liveSession.instruction }}</span>
              </div>
              <!-- 直近労働時間 -->
              <div v-if="liveDriverInfo?.working_hours?.length" class="col-span-2 px-2 py-1 bg-white">
                <span class="text-xs text-gray-500">直近労働時間</span>
                <div class="mt-0.5 grid grid-cols-5 gap-x-2 text-xs">
                  <span class="text-gray-400">日付</span>
                  <span class="text-gray-400 text-right">拘束</span>
                  <span class="text-gray-400 text-right">運転</span>
                  <span class="text-gray-400 text-right">荷役</span>
                  <span class="text-gray-400 text-right">深夜</span>
                  <template v-for="wh in liveDriverInfo.working_hours.slice(0, 3)" :key="wh.id">
                    <span>{{ new Date(wh.work_date).toLocaleDateString('ja-JP', { month: 'numeric', day: 'numeric' }) }}</span>
                    <span class="text-right font-mono">{{ wh.total_work_minutes != null ? `${Math.floor(wh.total_work_minutes / 60)}:${String(wh.total_work_minutes % 60).padStart(2, '0')}` : '-' }}</span>
                    <span class="text-right font-mono">{{ `${Math.floor(wh.drive_minutes / 60)}:${String(wh.drive_minutes % 60).padStart(2, '0')}` }}</span>
                    <span class="text-right font-mono">{{ `${Math.floor(wh.cargo_minutes / 60)}:${String(wh.cargo_minutes % 60).padStart(2, '0')}` }}</span>
                    <span class="text-right font-mono" :class="wh.late_night_minutes > 0 ? 'text-purple-600' : ''">{{ `${Math.floor(wh.late_night_minutes / 60)}:${String(wh.late_night_minutes % 60).padStart(2, '0')}` }}</span>
                  </template>
                </div>
              </div>
              <div class="px-2 py-1 flex flex-col bg-white">
                <span class="text-xs text-gray-500">担当管理者</span>
                <span class="text-sm text-gray-800">{{ liveSession.responsible_manager_name || '-' }}</span>
              </div>
            </div>
          </div>
          </div>
        </div>
        </template>
      </TenkoVideoCall>
      <!-- 試験の印 (上中央)。乗務員の映像は来ないので、そう書いておく -->
      <div
        v-if="trial"
        data-testid="remote-trial-banner"
        class="absolute top-3 left-1/2 -translate-x-1/2 z-10 rounded-full bg-amber-500 px-4 py-1 text-sm font-bold text-white shadow-lg"
      >
        遠隔点呼の試験 — {{ trial.label }} (乗務員の映像は出ません)
      </div>
      <div
        v-if="testCall"
        data-testid="remote-test-call-banner"
        class="absolute top-3 left-1/2 -translate-x-1/2 z-10 rounded-full bg-amber-500 px-4 py-1 text-sm font-bold text-white shadow-lg"
      >
        テスト着信 — 点呼データは見本です (判定は保存しません)
      </div>
      <!-- 通話終了ボタン + 運転者情報ボタン (右上) -->
      <div class="absolute top-3 right-3 flex gap-2 z-10">
        <button
          v-if="liveSession?.employee_id && !trial && !testCall"
          class="px-4 py-2 text-sm rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-medium shadow-lg transition-colors"
          @click="showDriverInfoPanel = !showDriverInfoPanel"
        >
          {{ showDriverInfoPanel ? '情報を閉じる' : '運転者情報' }}
        </button>
        <button
          class="px-4 py-2 text-sm rounded-lg bg-red-600 hover:bg-red-700 text-white font-medium shadow-lg transition-colors"
          @click="endCall"
        >
          通話終了
        </button>
      </div>

      <!-- 運転者情報パネル -->
      <TenkoDriverInfoPanel
        v-if="showDriverInfoPanel && liveSession?.employee_id && !trial && !testCall"
        :employee-id="liveSession.employee_id"
        :session-id="liveSession.id"
        scope="tenko-monitor"
        @close="showDriverInfoPanel = false"
      />
    </div>

    <!-- 運行管理者の判定 (Refs ippoan/alc-app#315。safety_judgment とは別物)。映像の下に大きく出す -->
    <div v-if="liveSession" class="shrink-0 bg-white px-4 py-3" data-testid="remote-call-judgment">
        <p v-if="trial" class="text-sm text-gray-500" data-testid="remote-trial-no-judgment">
          試験では判定を付けられません (本当の遠隔点呼ではここで判定します)
        </p>
        <div v-else>
          <TenkoManagerJudgmentPanel
            large
            :session="liveSession"
            :manager-id="authenticatedManagerId"
            wait-for-driver
            :dry-run="testCall"
            @judged="onJudged"
          />
        </div>
    </div>
  </div>

  <!-- 通話前の確認 (指静脈) -->
  <div
    v-if="veinConfirmActive"
    data-testid="remote-vein-confirm"
    class="fixed inset-0 z-50 flex items-center justify-center bg-black/60"
  >
    <div class="bg-white rounded-2xl p-4 shadow-xl w-full max-w-lg mx-2 max-h-[95vh] overflow-y-auto">
      <h3 class="text-lg font-semibold text-gray-800 mb-1">遠隔点呼 の確認</h3>
      <template v-if="remoteFaceEmployee && !changingManager">
        <p class="mt-3 text-sm text-gray-500">いまの運行管理者</p>
        <p class="text-3xl font-bold text-gray-900 break-all my-2" data-testid="remote-confirm-name">{{ remoteFaceEmployee.name }}</p>
        <FaceIdentityOption
          v-if="keepManagerFace"
          auto
          :employee="remoteFaceEmployee"
          :log-context="{ screen: 'remote', scope: 'tenko-monitor' }"
          :label="`${remoteFaceEmployee.name}さんとして顔認証で確かめる`"
          back-label="選び直す"
          @active="remoteFaceActive = $event"
          @verified="onRemoteFaceVerified"
          @back="keepManagerFace = false"
        />
        <div v-else class="grid grid-cols-2 gap-3 mt-2">
          <button
            data-testid="remote-confirm-keep"
            class="px-4 py-3 bg-blue-600 text-white rounded-xl font-bold hover:bg-blue-700 transition-colors"
            @click="onKeepManager"
          >
            <span class="block text-lg">そのまま通話</span>
            <span class="block text-xs font-normal">{{ remoteFaceEmployee.name }}さんの顔認証</span>
          </button>
          <button
            data-testid="remote-confirm-change"
            class="px-4 py-3 bg-white border border-gray-300 text-gray-700 rounded-xl font-medium hover:bg-gray-50 transition-colors"
            @click="onChangeManager"
          >
            <span class="block text-lg">登録を変えて通話</span>
            <span class="block text-xs">別の人を選んで顔認証</span>
          </button>
        </div>
      </template>
      <div v-else class="mt-3" data-testid="remote-confirm-list">
        <p class="mb-2 text-sm text-gray-500">顔認証の一覧から選んでください</p>
        <ItTenkoManagerCodeEntry
          biometric-only
          :employees="confirmEmployees"
          :log-context="{ screen: 'remote', scope: 'tenko-monitor' }"
          @verified="emp => void onListFaceVerified(emp)"
          @active="remoteFaceActive = $event"
        />
        <button
          v-if="remoteFaceEmployee && !remoteFaceActive"
          data-testid="remote-confirm-back"
          class="w-full mt-2 text-sm text-gray-500 hover:text-gray-700 underline"
          @click="changingManager = false"
        >
          {{ remoteFaceEmployee.name }}さんで通話に戻る
        </button>
      </div>
      <ItTenkoVeinRegister
        v-show="!remoteFaceActive"
        class="rounded-xl border-2 border-emerald-300 bg-emerald-50 p-3"
        hint="指静脈の人は、ボタンを押さずに指を置いてください (誰でも)"
        :on-employee="onManagerVein"
        :idle="veinConfirmActive && !isCallActive && !blocked && !remoteFaceActive"
        auto
        miss-message="指静脈が一致する人が見つかりません。もう一度置いてください"
      />
      <p v-if="remoteFaceError" data-testid="remote-face-error" class="mt-2 text-sm text-red-600">{{ remoteFaceError }}</p>
      <button
        class="w-full mt-4 text-sm text-gray-500 hover:text-gray-700 underline"
        @click="cancelVeinConfirm"
      >
        キャンセル
      </button>
    </div>
  </div>
</template>
