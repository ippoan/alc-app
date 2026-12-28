<script setup lang="ts">
/**
 * 運行管理者側の IT点呼 の受け画面 (Refs ippoan/alc-app#387)。
 *
 * 遠隔点呼とは別物。流れは「運行管理者を席に登録 (社員番号だけ。**顔認証なし**) → 通話 → 判定」。
 * IT点呼 で保存された記録は、運行管理者の判定が付くまで未完了のまま残る。判定のときに
 * **通話で確認した (IT) か、本人が来て対面で確認した (対面) か**を選んで確定する。
 * 通話が成立しなかった分は「未完了の IT点呼」の一覧から後で確定する。
 *
 * **どの席にも出る** (`index.vue` の最上段の役割タブ「点呼受付」`tenko_desk` の中 (`TenkoDeskView`)。開発用の印は見ない。
 * 運行管理者タブの入口 `RoleAuthGate` は通さない = ログインなしで受ける)。
 * 通信は全部 `'manager-device'` の口 (= 運行管理者席の鍵) で送る。席の鍵が取れないときは
 * `request()` が投げた文言 (`MANAGER_DEVICE_AUTH_FAILED_MESSAGE`) を一覧と登録のエラーにそのまま出す。
 *
 * **判定者は「この席に登録された運行管理者」** (`useItTenkoManager`)。画面の上部の枠で社員番号を
 * 登録すると席 (localStorage) が id を覚え、「変更」を押すまで残る。運行管理者タブ・遠隔点呼が
 * 共有する ID (`useManagerAuth`) は引き継がないし、そこへ書き込みもしない。
 *
 * **未登録の席に IT点呼 の着信が来たら、「通話する」を待たずに確認を全画面で出す** (指静脈の機体が
 * つながっていれば指を置くだけで照合し、当たればそのまま通話を開く。社員番号でもよい)。キャンセルした着信には
 * 出し直さない。席に id だけ覚えていて名前を引けていない登録 (「名前を取得できません」) は、着信の時点で
 * 確かめ直し、確かめられなければ未登録と同じに確認を出す。
 *
 * **登録済みの席に IT点呼 の着信が来たら、今の運行管理者の名前と「そのまま通話」「登録を変えて通話」を全画面で出す**
 * (2026-12-14 ユーザー指示「着信 → モーダル表示 そのまま通話か登録を変えて通話」)。「そのまま通話」は押せばつなぐ
 * (顔で確かめ直さない)。指静脈の機体がつながっていれば、そこで指を置けば 1:N で照合し、当たった人に登録を変えてつなぐ。
 * 「登録を変えて通話」は未登録と同じ確認 (顔認証の一覧から選ぶ・社員番号・指静脈) へ進む。着信が鳴っている間は
 * 上部の枠の登録の入口を隠し、登録の入口を確認のモーダルだけにする (上部の枠で登録しても着信にはつながらず、
 * 「通話する」でもう一度確かめることになっていた)。
 *
 * **点呼受付の遠隔点呼も同じ確認を出す** (2026-12-14 ユーザー指示「IT点呼と同じ流れ」「遠隔は顔か静脈」)。違いは、
 * 「そのまま通話」で今の運行管理者の顔認証へ進むこと (指を置いても通る)、「登録を変えて通話」で社員番号だけでは
 * 通さないこと (顔認証の一覧から選ぶか指静脈)。確かめた人を `remoteCall` で渡し、遠隔点呼の画面は確かめ直さない。
 * 遠隔点呼は席の機器 (警告デバイス・画面共有) とは関係なく受ける。
 *
 * **ログインを保っている PC (`useDeskLogin`。自分専用の PC) では、遠隔点呼の着信で「そのまま通話」を待たずに今の運行管理者の
 * 顔認証を始める** (2026-12-19 ユーザー指示)。ブラウザの別のタブを見ている間は始めず、この画面のタブへ移った時点で始める
 * (見ていない間にカメラを動かさない)。共用の席では今までどおり押してから。
 *
 * 警告デバイスに社員証か運転免許証をタッチしても登録できる (打刻はしない)。登録済みの席では
 * 確認なしでその人に切り替わる。受けるのは、点呼を開いていないときだけ。
 *
 * 繋がっていた警告デバイスが切れて 2 分たつと、この席では席の鍵の口が通らなくなる
 * (`useAlarmWatch` の切断の猶予)。そのあいだは保存の失敗を待たずに、開いている点呼を閉じて
 * 一覧へ戻し、理由を出す。繋がり直すまで点呼は開かない。
 *
 * **画面共有** (`ScreenShareAdminView`) もここから見られる。出すのは**警告デバイスが繋がっている席**で
 * 画面共有の部屋が在るときだけ (IT点呼 のタブはどの端末にも出るので、運行管理者席に絞る)。
 * 点呼を開いている間は見始められず、見ている間は点呼を開かない (マイクと通話を取り合うため)。
 *
 * 通話の手順は `TenkoRemoteAdminView.vue` からの複製 (あちらは本番で動いている
 * 経路なので触らない。共通化は IT点呼 を通常の点呼へ統合するときに行う)。
 */
import type { TenkoSession } from '~/types'
import { MANAGER_DEVICE_AUTH_FAILED_MESSAGE, getEmployees, getTenkoSession, listTenkoSessions } from '~/utils/api'
import { IT_TENKO_METHOD, defaultJudgmentMethod, identityMethodLabel, itTenkoRoomOf, itTenkoSessionId, splitRooms } from '~/utils/it-tenko'
import { isSeatTestItRoom, sampleTenkoSession } from '~/utils/test-call-stream'
import { IT_TENKO_POLL_INTERVAL_MS } from '~/composables/useItTenkoCall'
import { PHONE_NFC_FAILED_MESSAGE } from '~/utils/phone-nfc'
import { registerSeatManagerScreen } from '~/utils/seat-manager-logout'
import type { ApiEmployee } from '~/types'

const props = defineProps<{
  /**
   * 並べた遠隔点呼か携帯への電話の部品 (`TenkoDeskView`) が通話中・確認中。このあいだは点呼を開かず、指の合図も受けない
   * (マイク・カメラと指静脈の機器を取り合わないため)
   */
  blocked?: boolean
  /**
   * 点呼受付で一緒に受ける遠隔点呼の部屋。渡されると着信の一覧に「遠隔」の行として並べ、押されたら
   * `remoteCall` を出す (遠隔点呼の確認と通話は `TenkoRemoteAdminView` が受け持つ)。渡さなければ今までどおり
   */
  remoteRooms?: readonly string[]
}>()
const emit = defineEmits<{
  /** 点呼を開いている・開く途中・社員番号を待っている (並べた遠隔点呼の画面を止めるため) */
  busy: [busy: boolean]
  /**
   * 遠隔点呼の行・遠隔の着信で、席の確認を通った後に出す。`manager` は顔か指静脈で確かめた運行管理者
   * (確認の途中で社員番号・カードで登録されたときだけ渡さない。遠隔点呼の画面が確かめる)
   */
  remoteCall: [roomId: string, manager?: ApiEmployee]
}>()

/**
 * 開く対象。`roomId` が在れば通話して開く、null なら通話なしで開く。
 * `kind: 'remote'` は点呼受付の遠隔点呼の部屋 (確認を通ったら開かずに `remoteCall` へ渡す)
 */
interface Target {
  sessionId: string
  roomId: string | null
  kind?: 'it' | 'remote'
}

const config = useRuntimeConfig()
const {
  manager,
  loading: managerLoading,
  load: loadManager,
  registerByCode,
  registerByCardId,
  registerByPhone,
  registerByEmployee,
  clear: clearManager,
} = useItTenkoManager()
// 警告デバイス (本体のボタンの押下と、NFC で読んだカード)
const alarmDevice = useAlarmDevice()
// 警告デバイスが切れて 2 分たったまま、繋がり直していないか (数えるのは useAlarmWatch)
const { expired: seatExpired } = useSeatDisconnectGrace()
// 指静脈の機体 (席に登録できたときの音声の案内)
const veinSerial = useVeinSerial()
// 席の鍵のトークンが、失敗の後に取れた回数 (読み直しの合図)
const { managerJwtRecoveredCount } = useManagerDeviceToken()
const webRtc = useWebRtc('admin')
// IT点呼の通話を録る (運転者の顔と声が届いたかを後から確かめる。Refs ippoan/alc-app#870)
const callRecording = useCallRecording()
const camera = useCamera()

// 部屋の一覧の購読はアプリ全体で 1 本。**start / stop は参照カウントで、警告デバイスの見張りが
// 別に 1 つ持っている** — stop を余分に呼ぶと見張りの分を奪って接続が閉じるので、
// mount で 1 回・unmount で 1 回だけ呼ぶ (エラー時や判定の後には呼ばない)
const {
  activeRooms,
  callingRooms,
  start: startWatchingRooms,
  stop: stopWatchingRooms,
  setJoined,
  reload: reloadActiveRooms,
} = useActiveRooms()
/** 着信 = IT点呼 の部屋だけ (遠隔点呼の部屋は遠隔点呼モニターが受ける) */
const itRooms = computed(() => splitRooms(activeRooms.value).it)
/** 着信の一覧の行。点呼受付では遠隔点呼の部屋も並べ、行の印で IT / 遠隔 を見分ける */
const incomingRows = computed(() => [
  ...(props.remoteRooms ?? []).map(roomId => ({ roomId, kind: 'remote' as const })),
  ...itRooms.value.map(roomId => ({ roomId, kind: 'it' as const })),
])

// --- 画面共有 (見るのは ScreenShareAdminView。ここは出すか・点呼との排他だけ) ---

/** 画面共有を見ている最中か (部品が知らせてくる) */
const screenViewing = ref(false)
/** 画面共有を見ている間に点呼を開こうとした (案内を出す。視聴をやめたら消える) */
const screenViewingBlocked = ref(false)
/**
 * 画面共有の部品を出すか。警告デバイスが繋がっている席で、画面共有の部屋が在るときだけ。
 * 見ている最中は条件が外れても消さない (部品が自分で視聴を閉じてから消える)
 */
const showScreenShare = computed(() => screenViewing.value
  || (alarmDevice.isConnected.value && splitRooms(activeRooms.value).screen.length > 0))

function onScreenViewing(viewing: boolean) {
  screenViewing.value = viewing
  if (!viewing) screenViewingBlocked.value = false
}

// WebSocket用: https://→wss:// または http://→ws://
const signalingWsUrl = (config.public.signalingUrl as string).replace(/^https/, 'wss').replace(/^http:/, 'ws:')

// --- 未完了の IT点呼 (運行管理者の判定がまだ確定していない記録) ---

const pending = ref<TenkoSession[]>([])
const pendingLoading = ref(false)
const pendingError = ref<string | null>(null)
const employeeNames = ref<Record<string, string>>({})
/** 席の鍵で読んだ社員一覧 (顔認証で選ぶ運行管理者の一覧に使う)。読み込み中は undefined、取れなければ null */
const employees = shallowRef<ApiEmployee[] | null | undefined>(undefined)
// 取り直しが重なったら、後から始めた方の結果だけを採る
let pendingSeq = 0

async function loadEmployeeNames() {
  try {
    const list = await getEmployees('manager-device')
    employees.value = list
    employeeNames.value = Object.fromEntries(list.map(e => [e.id, e.name]))
  }
  catch {
    // 名前が引けなくても一覧は出す。前に取れた一覧は残す
    employees.value ??= null
  }
}

async function loadPending() {
  const seq = ++pendingSeq
  pendingLoading.value = true
  pendingError.value = null
  try {
    const res = await listTenkoSessions(
      { tenko_method: IT_TENKO_METHOD, judgment_pending: true, per_page: 50 },
      'manager-device',
    )
    if (seq !== pendingSeq) return
    pending.value = res.sessions
  }
  catch (e) {
    if (seq !== pendingSeq) return
    // 席の鍵が取れなかったときだけ、その理由をそのまま出す (直し方が書いてある)
    pendingError.value = e instanceof Error && e.message === MANAGER_DEVICE_AUTH_FAILED_MESSAGE
      ? e.message
      : '未完了の IT点呼 の取得に失敗しました'
  }
  pendingLoading.value = false
}

function refresh() {
  void reloadActiveRooms()
  void loadPending()
}

function employeeName(employeeId: string) {
  return employeeNames.value[employeeId] || employeeId.slice(0, 8)
}

/** 着信の行に出す名前。未完了の一覧に在る記録なら乗務員名、まだ無ければ部屋の id */
function roomLabel(roomId: string) {
  if (isSeatTestItRoom(roomId)) return 'テスト着信 (見本)'
  const s = pending.value.find(p => p.id === itTenkoSessionId(roomId))
  return s ? employeeName(s.employee_id) : roomId
}

function formatTime(d: string | null) {
  if (!d) return '-'
  return new Date(d).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

// --- この席の運行管理者 (社員番号 (キーパッド)・カード・指静脈で登録する。社員番号は顔認証で確かめてからも登録できる) ---

/** 未登録のまま開こうとして、社員番号の入力を待っている対象 */
const waiting = ref<Target | null>(null)
const idInput = ref('')
const idError = ref<string | null>(null)
/** 上部の枠 (着信が無くても登録できる) の入力 */
const cardInput = ref('')
const cardError = ref<string | null>(null)
/** 席の運行管理者の登録の照会 (社員番号・カードのタッチ) を待っている件数 */
const registering = ref(0)
/** 社員番号のあとの顔認証を出している (指静脈の自動の照合と画面の読み込み直しを止める) */
const faceActive = ref(false)
watch(faceActive, on => console.log(`[seat-confirm] face active=${on}`))
/** 登録済みの席に来た着信 (「そのまま通話」か「登録を変えて通話」を聞いている) */
const callConfirm = shallowRef<Target | null>(null)
/** 遠隔点呼の「そのまま通話」で、今の運行管理者の顔認証を出している */
const keepFace = ref(false)
/** 押されずに自動で始めた顔認証か (記録の扱いが違う。`FaceLogContext.skipUnfinished`) */
const keepFaceAuto = ref(false)
const { keptUntil } = useDeskLoginControls()
/** この画面のタブが見えているか */
const tabVisible = ref(true)
function readTabVisible() {
  tabVisible.value = document.visibilityState === 'visible'
}
onMounted(() => {
  readTabVisible()
  document.addEventListener('visibilitychange', readTabVisible)
})
onBeforeUnmount(() => document.removeEventListener('visibilitychange', readTabVisible))

/** 自動の顔認証を始めてよい着信 (「選び直す」で戻ったら、その着信ではもう自動で始めない) */
const autoFaceFor = shallowRef<Target | null>(null)
watch(callConfirm, (target) => {
  // 確認ごと消えた顔認証は active=false を出さないので、ここで下ろす (残ると席が使用中のままになる)
  if (keepFace.value) faceActive.value = false
  keepFace.value = false
  autoFaceFor.value = target?.kind === 'remote' && keptUntil.value !== null ? target : null
})
watch([autoFaceFor, tabVisible], ([target, visible]) => {
  if (!target || !visible) return
  autoFaceFor.value = null
  console.log(`[seat-confirm] auto face room=${target.roomId}`)
  keepFaceAuto.value = true
  keepFace.value = true
})
/** 今の運行管理者の顔認証で使う行 (席の社員一覧の行。引けなければ名前だけ = 顔が無いので指静脈で確かめる) */
const keepFaceEmployee = computed(() => {
  const current = manager.value!
  return employees.value?.find(e => e.id === current.id) ?? { id: current.id, name: current.name! }
})
/**
 * 着信が鳴っている (上部の枠の登録の入口を隠す。登録は着信の確認から)。点呼受付では遠隔点呼の着信も数える
 * (上部の枠で顔認証してから「通話する」で、もう一度顔認証になるのを防ぐ)
 */
const itRinging = computed(() => {
  const calling = splitRooms(callingRooms.value)
  return calling.it.length > 0 || (!!props.remoteRooms && calling.remote.length > 0)
})

/**
 * 席の運行管理者を確かめられている (名前まで引けた)。id だけ残って名前が引けていない登録
 * (画面を開いたときに席の鍵が取れなかった等) は、確かめるまで未登録と同じに扱う
 */
const managerVerified = computed(() => manager.value?.name != null)

const managerName = computed(() =>
  manager.value?.name ?? (managerLoading.value ? '確認中...' : '(名前を取得できません)'),
)

function request(target: Target) {
  // 並べた遠隔点呼の画面が通話中・確認中なら開かない
  if (props.blocked) {
    blockedByRemote.value = true
    return
  }
  idError.value = null
  // 遠隔点呼は席の機器 (警告デバイス・画面共有) と関係なく受ける。判定者は必ず顔か指静脈で確かめる
  if (target.kind === 'remote') {
    confirm(target)
    return
  }
  // 警告デバイスが切れて 2 分たった席では開かない (理由は画面に出ている)
  if (seatExpired.value) return
  // 画面共有を見ている間は開かない (着信の警告は鳴り続けるので、視聴をやめてから応答する)
  if (screenViewing.value) {
    screenViewingBlocked.value = true
    return
  }
  // 席の登録を確かめられていれば、押したらそのまま開く。確かめられていなければ確認を出す
  if (managerVerified.value) {
    void open(target)
    return
  }
  waiting.value = target
}

/** 確認を出す。席の登録を確かめられていれば着信の確認 (そのまま / 登録を変えて)、いなければ登録の確認 */
function confirm(target: Target) {
  console.log(`[seat-confirm] open kind=${target.kind ?? 'it'} room=${target.roomId ?? '-'} modal=${managerVerified.value ? 'keep-or-change' : 'register'} seat=${manager.value ? manager.value.id.slice(0, 8) : '-'}`)
  if (managerVerified.value) callConfirm.value = target
  else waiting.value = target
}

/**
 * 確認 (登録のモーダル・着信の確認) を通った対象を進める。IT点呼 は開き、遠隔点呼は確かめた人 (`verified`) を付けて
 * 遠隔点呼の画面へ渡す。遠隔へは、確認を閉じて busy が下りてから渡す (閉じた直後は遠隔点呼の画面がまだ `blocked`)
 */
async function proceed(target: Target, verified?: ApiEmployee) {
  console.log(`[seat-confirm] proceed kind=${target.kind ?? 'it'} room=${target.roomId ?? '-'} verified=${verified ? verified.id.slice(0, 8) : '-'}`)
  waiting.value = null
  callConfirm.value = null
  if (target.kind !== 'remote') return open(target)
  // 遠隔点呼の画面が受け取って通話の画面を出すまで「つないでいます」を出す (そのあいだに一覧のボタンを押させない)
  startHandOff()
  await nextTick()
  emit('remoteCall', target.roomId!, verified)
}

/** 遠隔点呼の画面へ渡して、向こうが受け取る (busy = blocked が立つ) のを待っている */
const handingOff = ref(false)
let handOffTimer: ReturnType<typeof setTimeout> | null = null
/** 受け取らないまま (断られた等) でも出し続けないよう、上限で下ろす */
const HAND_OFF_LIMIT_MS = 5000
function startHandOff() {
  handingOff.value = true
  if (handOffTimer) clearTimeout(handOffTimer)
  handOffTimer = setTimeout(endHandOff, HAND_OFF_LIMIT_MS)
}
function endHandOff() {
  handingOff.value = false
  if (handOffTimer) clearTimeout(handOffTimer)
  handOffTimer = null
}
watch(() => props.blocked, (b) => { if (b) endHandOff() })

/** 着信の一覧の「遠隔」の行の「通話する」: 席の確認 (顔か指静脈) を通してから遠隔点呼へ渡す */
function requestRemoteCall(roomId: string) {
  request({ sessionId: '', roomId, kind: 'remote' })
}

/** IT点呼 の部屋から開く対象を作る。IT点呼 のテスト着信は点呼の記録が無い (部屋の id を記録の代わりに持つ。開くときに見本を出す) */
function itTarget(roomId: string): Target | null {
  const sessionId = isSeatTestItRoom(roomId) ? roomId : itTenkoSessionId(roomId)
  return sessionId ? { sessionId, roomId } : null
}

/** 着信の行・未完了の行 (部屋が在る) の「通話する」 */
function requestCall(roomId: string) {
  const target = itTarget(roomId)
  if (target) request(target)
}

/** 未完了の行。部屋が在れば着信と同じ動き、無ければ通話なしで開く */
function requestRow(s: TenkoSession) {
  request({ sessionId: s.id, roomId: itTenkoRoomOf(s.id, activeRooms.value) })
}

/**
 * 着信の確認の「そのまま通話」。IT点呼 は今の運行管理者のまま開く (席の切断・画面共有の視聴などは「通話する」と同じく
 * 止める)。遠隔点呼は今の運行管理者の顔認証へ進む (指を置いても通る)
 */
function onCallConfirmKeep(target: Target) {
  console.log(`[seat-confirm] keep kind=${target.kind ?? 'it'} room=${target.roomId}`)
  if (target.kind === 'remote') {
    keepFaceAuto.value = false
    keepFace.value = true
    return
  }
  callConfirm.value = null
  request(target)
}

/** 遠隔点呼の「そのまま通話」の顔が一致した: その人を渡す */
function onKeepFaceVerified(target: Target) {
  console.log(`[seat-confirm] keep face ok room=${target.roomId}`)
  void proceed(target, keepFaceEmployee.value as ApiEmployee)
}

/**
 * 着信の確認の「登録を変えて通話」: 登録を消して、未登録と同じ確認 (顔認証の一覧・指静脈。IT点呼 は社員番号も) へ。
 * 登録したらそのまま通話
 */
function onCallConfirmChange(target: Target) {
  console.log(`[seat-confirm] change kind=${target.kind ?? 'it'} room=${target.roomId}`)
  // 席の登録はここでは消さない (キャンセルしたら元の人のまま)。別の人で通ったら、その人に替わる
  callConfirm.value = null
  waiting.value = target
}

/** 着信の確認の「キャンセル」。閉じた着信には、自動では確認を出し直さない */
function cancelCallConfirm() {
  if (!callConfirm.value) return
  console.log(`[seat-confirm] cancel keep-or-change room=${callConfirm.value.roomId}`)
  dismissedRooms.add(callConfirm.value.roomId!)
  callConfirm.value = null
}

/** 入力の社員番号で席に登録する。登録できたら true (空の入力・失敗は false) */
async function register(input: Ref<string>, error: Ref<string | null>): Promise<boolean> {
  const code = input.value.trim()
  if (!code) return false
  error.value = null
  registering.value += 1
  const res = await registerByCode(code).finally(() => { registering.value -= 1 })
  if (!res.ok) {
    error.value = res.message
    return false
  }
  input.value = ''
  return true
}

/** 上部の枠の「登録」 */
async function onCardSubmit() {
  await register(cardInput, cardError)
}

/** モーダルの「次へ」。登録できたら、そのまま対象を開く */
async function onIdSubmit() {
  if (!await register(idInput, idError)) return
  // 照会を待つあいだにキャンセルされていたら開かない
  if (waiting.value) await proceed(waiting.value)
}

// --- 指静脈での登録 (指静脈の機体がつながっている席。出し分けは部品の `vein.ready`) ---
/** 指の合図で照合を始めてよいか (点呼を開いている・繋いでいる途中・登録の照会中・画面共有を見ている間は始めない) */
const veinIdle = computed(() => opened.value === null
  && !props.blocked
  && !connecting.value
  && registering.value === 0
  && !faceActive.value
  && !screenViewing.value
  && !seatExpired.value)

/**
 * 指静脈で特定できた人 (社員番号のあと顔認証で確かめた人) を席に登録する。登録できなければ画面に出す理由を返す。
 * モーダル (登録のモーダル・着信の確認) で待っていた対象が在れば、社員番号・カードと同じくそのまま開く
 */
async function onVeinEmployee(emp: ApiEmployee, method: 'vein' | 'face' = 'vein'): Promise<string | null> {
  console.log(`[seat-confirm] ${method} emp=${emp.id.slice(0, 8)}`)
  const res = registerByEmployee(emp, method)
  if (!res.ok) return res.message
  // 「登録完了しました」。待たない (鳴り終わり・失敗で通話の開始を遅らせない)
  if (method === 'vein') veinSerial.say('ENROLLED').catch(() => {})
  cardError.value = null
  idError.value = null
  cardInput.value = ''
  idInput.value = ''
  const target = waiting.value ?? callConfirm.value
  if (target) await proceed(target, emp)
  return null
}

/** 社員番号のあと顔認証で確かめた人を席に登録する。登録できなければ、入れた欄 (上部の枠かモーダル) に理由を出す */
async function onFaceEmployee(emp: ApiEmployee, where: 'card' | 'modal') {
  const message = await onVeinEmployee(emp, 'face')
  if (message) (where === 'modal' ? idError : cardError).value = message
}

/** 「変更」: 登録を消して未登録の表示に戻す */
function changeManager() {
  cardError.value = null
  clearManager()
}

/** 確認を閉じる (着信は残る) */
function closeIdInput() {
  waiting.value = null
  idInput.value = ''
  idError.value = null
}

/** 確認の「キャンセル」。閉じた着信には、自動では確認を出し直さない */
function cancelIdInput() {
  if (waiting.value) console.log(`[seat-confirm] cancel register room=${waiting.value.roomId ?? '-'}`)
  if (waiting.value?.roomId) dismissedRooms.add(waiting.value.roomId)
  closeIdInput()
}

// --- 通話と点呼の記録 ---

/** いま開いている対象 */
const opened = ref<Target | null>(null)
const session = ref<TenkoSession | null>(null)
/** 開いている点呼の運転者の本人確認の方法 (表示の文)。記録に無い・知らない値は null = 行を出さない */
const identityLabel = computed(() => identityMethodLabel(session.value?.identity_method))

/** IT点呼 のテスト着信を開いている (見本の点呼・判定は保存しない) */
const testCall = computed(() => !!opened.value?.roomId && isSeatTestItRoom(opened.value.roomId))

/** 通話の全画面で、映像に重ねた点呼の情報を最小化しているか (開くたびに開いた状態から始める) */
const infoCollapsed = ref(false)
watch(opened, () => { infoCollapsed.value = false })
const isCallActive = ref(false)
/** カメラ・マイク・signaling を開いている途中 (このあいだは別の行を開かせない) */
const connecting = ref(false)
// 点呼を開いている・開く途中・運行管理者の確認を待っている間は、席の警告デバイスの更新を始めさせない (Refs ippoan/alc-app#425)
const busy = () => opened.value !== null || connecting.value || waiting.value !== null || callConfirm.value !== null
useKioskScreen().declareDeviceBusy(busy)
watch(busy, b => emit('busy', b), { immediate: true })
// 管理者が離れた所から押す「相手の運行管理者をログアウト」の口。「変更」と同じ処理。遠隔点呼・電話の途中や登録の照会中も断る
onScopeDispose(registerSeatManagerScreen({
  busy: () => {
    const using = Object.entries({
      opened: opened.value !== null,
      connecting: connecting.value,
      waiting: waiting.value !== null,
      callConfirm: callConfirm.value !== null,
      blocked: !!props.blocked,
      registering: registering.value > 0,
      face: faceActive.value,
    }).filter(([, on]) => on).map(([name]) => name)
    if (using.length) console.log(`[seat-confirm] logout busy=${using.join(',')}`)
    return using.length > 0
  },
  clear: changeManager,
}))
/** 並べた遠隔点呼の画面が通話中で、点呼を開けなかった */
const blockedByRemote = ref(false)
watch(() => props.blocked, (b) => { if (!b) blockedByRemote.value = false })
const callError = ref<string | null>(null)
const showDriverInfoPanel = ref(false)
const localStream = shallowRef<MediaStream | null>(null)  // 映像+音声 (TenkoVideoCall用)
let audioStream: MediaStream | null = null  // マイク音声 (WebRTC用)
let pollTimer: ReturnType<typeof setInterval> | null = null
// open() / close() の世代。カメラや signaling を待つあいだに close() が来たら、
// 待っていた古い open() は何も残さずに終わる
let generation = 0

// 本番 flip 後の新版への載せ替えを、待ち受けだけしているこの画面でも許す (Refs ippoan/alc-app#387)。
// 受け画面は着信を待って開いたままになるので、申告しないと古い版を永久に掴み続ける。
// リロードで失うものがある間は下ろす: 点呼を開いている・繋いでいる途中・社員番号のモーダル・
// 画面共有を見ている・席の登録の照会中・上部の欄に入力の途中の文字が在る・着信が鳴っている
// (種別を問わない。鳴っている最中に画面を読み込み直さない)
useKioskScreen().declareSafeToReload(() => opened.value === null
  && !connecting.value
  && waiting.value === null
  && callConfirm.value === null
  && !screenViewing.value
  && registering.value === 0
  && !faceActive.value
  && cardInput.value === ''
  && callingRooms.value.length === 0)

function releaseMedia() {
  // 最後の区切りを上げる (通話を切る前に止める)
  void callRecording.stop()
  webRtc.disconnect()
  camera.stop()
  audioStream?.getTracks().forEach(t => t.stop())
  audioStream = null
  localStream.value = null
}

/** 通話・カメラ・マイク・ポーリングを手放し、開いていた対象を閉じる */
function close() {
  generation += 1
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null }
  releaseMedia()
  isCallActive.value = false
  connecting.value = false
  showDriverInfoPanel.value = false
  opened.value = null
  session.value = null
  setJoined(null)
}

/**
 * 通話を始める。始められたら true (世代が変わっていた・失敗したら false)。
 * `sessionId` は点呼の記録の id (録画はこちらで上げる。部屋の id は接頭辞 `it-` 付き)
 */
async function startCall(roomId: string, sessionId: string, gen: number): Promise<boolean> {
  connecting.value = true
  try {
    await camera.start('user')
    // カメラ映像 + マイク音声を合成して送信
    let streamToSend = camera.stream.value as MediaStream | null
    try {
      audioStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false })
      if (streamToSend) {
        streamToSend = new MediaStream([
          ...streamToSend.getVideoTracks(),
          ...audioStream.getAudioTracks(),
        ])
      }
    }
    catch {
      // マイク拒否時はビデオのみで続行
    }
    localStream.value = streamToSend
    // 開発用の印がある席では鍵のトークンを自分で付け、取れなければ throw する。
    // 受けてエラーを出すだけで、token なしでは繋ぎ直さない (本番の部屋の側に入ってしまう)
    await webRtc.connect(signalingWsUrl, roomId)
    if (streamToSend) await webRtc.startStreaming(streamToSend)
  }
  catch (e) {
    if (gen !== generation) {
      releaseMedia()
      return false
    }
    close()
    callError.value = e instanceof Error && e.message
      ? `通話を始められませんでした: ${e.message}`
      : '通話を始められませんでした'
    return false
  }
  if (gen !== generation) {
    // 待つあいだに close() が来ていた (画面が消えた)。いま開いたぶんを閉じて終わる
    releaseMedia()
    return false
  }
  connecting.value = false
  isCallActive.value = true
  setJoined(roomId)
  // scope は点呼の記録を引く getTenkoSession と同じ席の鍵。テスト着信は点呼の記録が無いので録画しない
  if (!isSeatTestItRoom(roomId)) {
    callRecording.start({ sessionId, side: 'manager', localAudio: audioStream, remoteStream: webRtc.remoteStream, scope: 'manager-device' })
  }
  return true
}

async function fetchSession(sessionId: string, gen: number) {
  try {
    const s = await getTenkoSession(sessionId, 'manager-device')
    if (gen === generation) session.value = s
  }
  catch {
    // 一時的な失敗では閉じない (通話中は次の回で引き直す)。1 度も引けていなければ伝える
    if (gen === generation && !session.value) callError.value = '点呼の記録を取得できませんでした'
  }
}

async function open(target: Target) {
  waiting.value = null
  close()
  const gen = generation
  callError.value = null
  if (target.roomId && !await startCall(target.roomId, target.sessionId, gen)) return
  opened.value = target
  // テスト着信は記録を引かず、見本の点呼を出す (判定は保存しない)
  if (target.roomId && isSeatTestItRoom(target.roomId)) {
    session.value = sampleTenkoSession(target.sessionId, 'テスト着信')
    return
  }
  await fetchSession(target.sessionId, gen)
  if (gen !== generation || !target.roomId) return
  // 通話中だけ引き直す (通話なしで開いたときは上の 1 回だけ)
  pollTimer = setInterval(() => void fetchSession(target.sessionId, gen), IT_TENKO_POLL_INTERVAL_MS)
}

/** 判定が付いた: 通話を終え、選択を解除し、未完了の一覧を取り直す */
function onJudged() {
  close()
  void loadPending()
}

// 警告デバイスが切れて 2 分たった: 保存の失敗を待たずに、開いている点呼 (繋いでいる途中を含む) を
// 手で閉じたときと同じ後始末で閉じて一覧へ戻す。判定は保存しない。社員番号を聞いている途中なら
// それもやめる (登録できても開かないので)。繋がり直しても、閉じた点呼は自動では開き直さない
watch(seatExpired, (expired) => {
  if (!expired) return
  cancelIdInput()
  cancelCallConfirm()
  if (opened.value || connecting.value) close()
}, { flush: 'sync' })

onMounted(() => {
  void loadManager()
  void loadEmployeeNames()
  refresh()
  startWatchingRooms()
  // 開いた時点で鳴っている着信にも出す (登録済みかは loadManager が保存から同期で決めている)
  autoConfirm()
})

// 部屋が増減した = 新しい IT点呼 が始まった / 終わった
watch(activeRooms, () => void loadPending())

// 席の端末を確認できなかった後に、確認できた (警告デバイスを後から繋いだ・繋ぎ直した):
// 出たままの失敗の表示を読み直す。席の運行管理者 (`loadManager`) は**名前が引けていないときだけ**
// 呼び直す — 画面の更新 (再読み込み) の直後は警告デバイスが繋がる前に名前を取りに行って失敗し、
// 「(名前を取得できません)」のまま残るため (2026-12-11)。名前が出ているときは呼び直さない — 取得の前に
// 名前を消すので、出ている名前が失敗で消え、点呼の最中に登録が外れうる
watch(managerJwtRecoveredCount, () => {
  void loadPending()
  void loadEmployeeNames()
  if (manager.value && !managerVerified.value && !managerLoading.value) void loadManager()
})

// 警告デバイス本体のボタン (着信で鳴っている間に押された) = 着信の先頭の IT点呼 に応答する。
// この画面が開いているときだけ効く (mount より前の押下は拾わない)。対象は**着信として数えている
// 部屋** (`callingRooms`) の IT点呼 で、判定済みでまだ消えていない部屋を含む `itRooms` は使わない。
// 遠隔点呼の着信だけのとき・点呼を開いている / 繋いでいる途中・社員番号を聞いている間は何もしない。
// 着信の確認 (登録済みの席) が出ていれば、その着信を「そのまま通話」で開く
watch(alarmDevice.buttonPressCount, () => {
  if (opened.value || connecting.value || waiting.value) return
  // 着信の確認が出ていれば「そのまま通話」と同じ (IT点呼 は押したら通話)
  if (callConfirm.value) return onCallConfirmKeep(callConfirm.value)
  const roomId = splitRooms(callingRooms.value).it[0]
  if (roomId) requestCall(roomId)
})

// 席でかざしたカード・携帯 (`useSeatCardRead`。警告デバイスか、USB でつないだ機体。社員証の IC カード /
// 運転免許証 / 携帯の社員アプリ) = その人をこの席の運行管理者に登録する。**打刻はしない。** この画面が開いているときだけ効く
// (mount より前のタッチは拾わない)。入力欄が出ていなくても (登録済みで着信待ちでも) 受け、登録済みなら
// 確認なしで切り替える。点呼を開いている / 繋いでいる途中は受けない (判定者が途中で替わる)
let unmounted = false
/** 受けたタッチの連番 (どちらの機体から来たかを問わず、新しいタッチが来たら前の照会の結果を捨てる) */
let cardSeq = 0
async function onSeatTouch(register: (stillWanted: () => boolean) => ReturnType<typeof registerByCardId>): Promise<void> {
  const seq = ++cardSeq
  // 受けてよいのは「画面が開いていて、点呼を開いておらず、繋いでいる途中でもなく、これより新しい
  // タッチが無い」あいだ。照会の応答が返った時点でもう一度確かめ、外れていたら結果ごと捨てる
  const wanted = () => !unmounted && !opened.value && !connecting.value && cardSeq === seq
  if (!wanted()) return
  // 遠隔点呼の確認の間はカード・携帯で受けない (遠隔点呼の判定者は顔か指静脈で確かめた人だけ)
  if ((waiting.value ?? callConfirm.value)?.kind === 'remote') {
    console.log('[seat-confirm] card ignored (remote)')
    idError.value = '遠隔点呼はカード・携帯では受けられません。顔か指静脈で確かめてください'
    return
  }
  cardError.value = null
  idError.value = null
  registering.value += 1
  const res = await register(wanted).finally(() => { registering.value -= 1 })
  if (!wanted()) return
  if (!res.ok) {
    // モーダルが出ていればモーダルに、無ければ上部の枠に出す
    (waiting.value ? idError : cardError).value = res.message
    return
  }
  // 社員番号を打ったときと同じ: 入力を片付け、モーダルで待っていた対象が在ればそのまま開く
  cardInput.value = ''
  idInput.value = ''
  const target = waiting.value ?? callConfirm.value
  if (target) await proceed(target)
}
useSeatCardRead(lookupId => void onSeatTouch(wanted => registerByCardId(lookupId, wanted)), {
  active: () => true,
  onPhone: employeeId => void onSeatTouch(async wanted => employeeId === null
    ? { ok: false, message: PHONE_NFC_FAILED_MESSAGE }
    : registerByPhone(employeeId, wanted)),
})

// --- 未登録の席に IT点呼 の着信が来たら、押されるのを待たずに確認を全画面で出す ---
// 指静脈の機体がつながっていれば指を置くだけで照合し、当たればそのまま通話を開く (2026-12-10 ユーザー指示)。
// 出すのは着信 (`callingRooms`) の IT点呼 と、点呼受付 (`remoteRooms` あり) では遠隔点呼 (IT点呼 が先)。
// キャンセルした着信には出し直さない。
// 席に id だけ覚えていて名前を引けていない (画面を開いたときに席の鍵が取れなかった) ときは、**着信の時点で
// 確かめ直し**、確かめられなければ確認を出す (2026-12-10 「名前を取得できません」のまま確認なしで通話が始まった)

/** 確認をキャンセルした着信の部屋 (部屋が消えたら忘れる) */
const dismissedRooms = new Set<string>()
/** 席の運行管理者を確かめ直した着信の部屋 (着信ごとに 1 回。部屋が消えたら忘れる) */
const recheckedRooms = new Set<string>()

function autoConfirm() {
  if (unmounted || managerLoading.value) return
  // 通話がつながって開く直前 (isCallActive は立ち opened はまだ) にも出さない
  if (waiting.value || callConfirm.value || opened.value || connecting.value || isCallActive.value || registering.value > 0 || faceActive.value) return
  // 遠隔点呼へ渡している途中は、まだ鳴っている同じ着信で確認を出し直さない
  if (props.blocked || handingOff.value) return
  const calling = splitRooms(callingRooms.value)
  // IT点呼 の着信を先に出す。席の機器が使えない (切断・画面共有の視聴) 間は IT点呼 だけ止める
  const itRoom = screenViewing.value || seatExpired.value
    ? undefined
    : calling.it.find(r => !dismissedRooms.has(r))
  if (itRoom) {
    if (manager.value && !managerVerified.value && !recheckedRooms.has(itRoom)) {
      // 覚えている人を取り直す。引けたら着信の確認を、引けなければ (下の watch で) もう一度来て登録の確認を出す
      recheckedRooms.add(itRoom)
      void loadManager()
      return
    }
    const target = itTarget(itRoom)
    if (target) confirm(target)
    return
  }
  // 点呼受付では遠隔点呼の着信にも同じ確認を出す (席の機器とは関係なく受ける)
  const remoteRoom = props.remoteRooms ? calling.remote.find(r => !dismissedRooms.has(r)) : undefined
  if (remoteRoom) confirm({ sessionId: '', roomId: remoteRoom, kind: 'remote' })
}

watch(
  () => [callingRooms.value, manager.value, managerLoading.value, waiting.value, callConfirm.value, opened.value, connecting.value,
    registering.value, props.blocked, handingOff.value, screenViewing.value, seatExpired.value],
  autoConfirm,
)

// 確認を待っている間に着信の部屋が消えた (乗務員がやめた): 確認を閉じる。閉じた着信の印も、部屋が消えたら忘れる
watch(activeRooms, (rooms) => {
  for (const set of [dismissedRooms, recheckedRooms]) {
    for (const r of set) if (!rooms.includes(r)) set.delete(r)
  }
  const roomId = waiting.value?.roomId
  if (roomId && !rooms.includes(roomId)) closeIdInput()
})

// 着信の確認の間にその着信が鳴りやんだ (乗務員がやめた・ほかで受けた): 確認を閉じる
watch(callingRooms, (rooms) => {
  const roomId = callConfirm.value?.roomId
  if (roomId && !rooms.includes(roomId)) callConfirm.value = null
})

onUnmounted(() => {
  unmounted = true
  endHandOff()
  close()
  stopWatchingRooms()
})
</script>

<template>
  <div class="space-y-4">
    <div class="flex items-center justify-between">
      <h2 class="text-lg font-bold text-gray-800">{{ remoteRooms ? '点呼受付 (IT点呼・遠隔点呼)' : 'IT点呼' }}</h2>
      <button
        class="text-sm px-3 py-1.5 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 transition-colors"
        :disabled="pendingLoading"
        @click="refresh"
      >
        更新
      </button>
    </div>

    <!-- この席の運行管理者 (判定者)。着信が無くても登録できる -->
    <div class="rounded-xl border border-gray-200 bg-white p-4" data-testid="it-manager-card">
      <div v-if="manager" class="flex items-center justify-between gap-2">
        <p class="text-sm text-gray-700">
          いまの運行管理者:
          <span class="font-semibold text-gray-900" data-testid="it-manager-name">{{ managerName }}</span>
        </p>
        <!-- 点呼を開いている間 (繋いでいる途中を含む) は替えさせない: 判定者が途中で消える -->
        <button
          class="shrink-0 px-3 py-1.5 text-sm rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 font-medium transition-colors disabled:opacity-50"
          :disabled="opened !== null || connecting"
          @click="changeManager"
        >
          変更
        </button>
      </div>
      <div v-else class="space-y-2">
        <p class="text-sm text-gray-700">この席の運行管理者を登録してください (社員番号)</p>
        <!-- モーダルが出ている間はそちらで入れる (顔認証のカメラを 2 つ開かない)。IT点呼 の着信が鳴っている間は
             着信の確認から登録する (ここで登録しても着信にはつながらない) -->
        <p v-if="itRinging" class="text-sm text-amber-700" data-testid="it-manager-card-ringing">着信の確認から登録して通話してください</p>
        <ItTenkoManagerCodeEntry
          v-else-if="waiting === null"
          v-model="cardInput"
          class="max-w-2xl"
          :employees="employees"
          :disabled="registering > 0"
          @submit="onCardSubmit"
          @verified="emp => void onFaceEmployee(emp, 'card')"
          @active="faceActive = $event"
        />
        <ItTenkoVeinRegister v-if="!itRinging" :on-employee="onVeinEmployee" :idle="veinIdle && waiting === null && callConfirm === null" />
      </div>
      <!-- 登録の失敗。カードのタッチは登録済みのときも受けるので、どちらの表示でも出す -->
      <p v-if="cardError" class="mt-2 text-sm text-red-700" data-testid="it-manager-card-error">{{ cardError }}</p>
    </div>

    <div v-if="seatExpired" class="rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700" data-testid="it-seat-expired">
      警告デバイスの接続が切れたため、この席では点呼の確認と判定ができません。USB をつなぎ直してください
    </div>

    <div v-if="blockedByRemote" class="rounded-lg bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-800" data-testid="it-blocked-by-remote">
      ほかの通話中です。終わってから応答してください
    </div>

    <div v-if="screenViewingBlocked" class="rounded-lg bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-800" data-testid="it-screen-viewing-block">
      画面共有を見ている間は点呼を開けません。先に視聴をやめてください
    </div>

    <div v-if="callError" class="rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700" data-testid="it-call-error">
      {{ callError }}
    </div>

    <!-- 開いている点呼 (通話して開いた / 通話なしで開いた) -->
    <!--
      通話中は遠隔点呼の受け画面 (`TenkoRemoteAdminView`) と同じ全画面: 相手の映像をいっぱいに出し、下の列に
      左から 点呼の情報 (2 列・最小化できる)・自分の映像・ボタン、いちばん下に OK / NG を大きく出す
      (2026-12-10 ユーザー指摘「IT点呼も同じ UI 使って」)。通話なしで確定するときは今までどおり枠の中に出す
    -->
    <div v-if="opened && opened.roomId" class="fixed inset-0 z-40 bg-gray-900 flex flex-col" data-testid="it-opened">
      <div class="flex-1 relative min-h-0 min-w-0">
        <TenkoVideoCall
          v-if="isCallActive"
          :local-stream="localStream"
          :remote-stream="webRtc.remoteStream.value"
          :is-peer-connected="webRtc.isPeerConnected.value"
          :is-connected="webRtc.isConnected.value"
          :audio-levels="callRecording.levels.value"
          :fullscreen="true"
          class="w-full h-full"
        >
          <template #below-pip>
            <div
              v-if="session"
              data-testid="it-call-side"
              class="min-w-0 w-72 flex flex-col rounded-lg bg-white/90 shadow-lg overflow-hidden text-xs pointer-events-auto"
              :class="infoCollapsed ? '' : 'h-32 sm:h-40'"
            >
              <div class="shrink-0 flex items-center justify-between px-3 py-1.5 bg-gray-800 text-white">
                <span class="text-xs font-semibold">点呼の情報</span>
                <button
                  class="px-2 py-0.5 text-xs rounded bg-white/20 hover:bg-white/30"
                  data-testid="it-call-side-toggle"
                  @click="infoCollapsed = !infoCollapsed"
                >
                  {{ infoCollapsed ? '開く' : '最小化' }}
                </button>
              </div>
              <div v-show="!infoCollapsed" class="flex-1 min-h-0 overflow-y-auto" data-testid="it-call-side-body">
                <ItTenkoSessionFacts
                  :session="session"
                  :driver-name="testCall ? '見本 運転者' : employeeName(session.employee_id)"
                  :identity-label="identityLabel"
                  :started-at="formatTime(session.started_at ?? session.created_at)"
                  layout="grid"
                />
              </div>
            </div>
          </template>
        </TenkoVideoCall>
        <div v-else class="flex h-full items-center justify-center text-sm text-gray-400">通話をつないでいます…</div>

        <div
          class="absolute top-3 left-1/2 -translate-x-1/2 z-10 rounded-full px-4 py-1 text-sm font-bold text-white"
          :class="testCall ? 'bg-amber-500' : 'bg-black/60'"
          data-testid="it-call-title"
        >
          {{ testCall ? 'テスト着信 — 点呼データは見本です (判定は保存しません)' : '通話中の IT点呼' }}
        </div>
        <div class="absolute top-3 right-3 z-10 flex gap-2">
          <button
            v-if="session && !testCall"
            class="px-4 py-2 text-sm rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-medium shadow-lg transition-colors"
            @click="showDriverInfoPanel = !showDriverInfoPanel"
          >
            {{ showDriverInfoPanel ? '情報を閉じる' : '運転者情報' }}
          </button>
          <button
            class="px-4 py-2 text-sm rounded-lg bg-red-600 hover:bg-red-700 text-white font-medium shadow-lg transition-colors"
            @click="close"
          >
            通話終了
          </button>
        </div>

        <!-- 運転者情報。**測定時の顔写真は出さない** (本人確認はカードの読み取りで、本人は通話の映像で見る)。
             顔写真はこのパネルが出す乗務員の登録写真だけ -->
        <TenkoDriverInfoPanel
          v-if="showDriverInfoPanel && session"
          :employee-id="session.employee_id"
          :session-id="session.id"
          scope="manager-device"
          @close="showDriverInfoPanel = false"
        />
      </div>

      <!-- 運行管理者の判定。映像の下に大きく出す。確認の方法の初期値は、通話して開いたので IT -->
      <div v-if="session" class="shrink-0 bg-white px-4 py-3" data-testid="it-call-judgment">
        <TenkoManagerJudgmentPanel
          :key="session.id"
          large
          :session="session"
          :manager-id="manager?.id ?? null"
          :default-method="defaultJudgmentMethod(true)"
          :dry-run="testCall"
          scope="manager-device"
          @judged="onJudged"
        />
      </div>
      <div v-else-if="!callError" class="shrink-0 bg-white px-4 py-3 text-sm text-gray-400">点呼の記録を読み込み中...</div>
    </div>

    <div v-else-if="opened" class="rounded-xl border border-blue-300 bg-white p-4 space-y-3" data-testid="it-opened">
      <div class="flex items-center justify-between gap-2">
        <h3 class="text-sm font-semibold text-gray-700">通話なしで確定する IT点呼</h3>
        <div class="flex gap-2">
          <button
            v-if="session"
            class="px-3 py-1.5 text-sm rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-medium transition-colors"
            @click="showDriverInfoPanel = !showDriverInfoPanel"
          >
            {{ showDriverInfoPanel ? '情報を閉じる' : '運転者情報' }}
          </button>
          <button
            class="px-3 py-1.5 text-sm rounded-lg bg-red-100 hover:bg-red-200 text-red-700 font-medium transition-colors"
            @click="close"
          >
            閉じる
          </button>
        </div>
      </div>

      <TenkoDriverInfoPanel
        v-if="showDriverInfoPanel && session"
        :employee-id="session.employee_id"
        :session-id="session.id"
        scope="manager-device"
        @close="showDriverInfoPanel = false"
      />

      <ItTenkoSessionFacts
        v-if="session"
        :session="session"
        :driver-name="employeeName(session.employee_id)"
        :identity-label="identityLabel"
        :started-at="formatTime(session.started_at ?? session.created_at)"
        layout="list"
      />
      <div v-else-if="!callError" class="text-sm text-gray-400">点呼の記録を読み込み中...</div>

      <!-- 運行管理者の判定。通話なしなので確認の方法の初期値は対面 -->
      <TenkoManagerJudgmentPanel
        v-if="session"
        :key="session.id"
        :session="session"
        :manager-id="manager?.id ?? null"
        :default-method="defaultJudgmentMethod(false)"
        scope="manager-device"
        @judged="onJudged"
      />
    </div>

    <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <!-- 着信 (乗務員が通話を待っている IT点呼。点呼受付では遠隔点呼も並べる) -->
      <div class="space-y-3" data-testid="it-incoming">
        <h3 class="text-sm font-semibold text-gray-600">
          着信
          <span class="ml-1 text-gray-400">({{ incomingRows.length }}件)</span>
        </h3>
        <div v-if="incomingRows.length === 0" class="text-center py-8 text-gray-400 text-sm">
          {{ remoteRooms ? '通話を待っている点呼はありません' : '通話を待っている IT点呼 はありません' }}
        </div>
        <div
          v-for="row in incomingRows"
          :key="row.roomId"
          class="rounded-xl border p-4 flex items-center justify-between gap-2"
          :class="opened?.roomId === row.roomId ? 'border-blue-400 bg-blue-50' : 'border-gray-200 bg-white'"
          :data-kind="row.kind"
          data-testid="it-incoming-row"
        >
          <div class="min-w-0">
            <div class="flex items-center gap-2">
              <span class="w-2 h-2 rounded-full bg-green-400 animate-pulse" />
              <span
                v-if="remoteRooms"
                class="shrink-0 text-xs px-2 py-0.5 rounded-full font-medium"
                :class="row.kind === 'remote' ? 'bg-purple-100 text-purple-700' : 'bg-blue-100 text-blue-700'"
              >{{ row.kind === 'remote' ? '遠隔' : 'IT' }}</span>
              <span class="text-sm font-medium text-gray-800 truncate">{{ row.kind === 'remote' ? '遠隔点呼' : roomLabel(row.roomId) }}</span>
            </div>
            <div class="mt-1 text-xs text-gray-400 font-mono truncate">{{ row.roomId }}</div>
          </div>
          <button
            class="shrink-0 px-3 py-1.5 text-sm rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-medium transition-colors disabled:opacity-50"
            :disabled="connecting"
            @click="row.kind === 'remote' ? requestRemoteCall(row.roomId) : requestCall(row.roomId)"
          >
            通話する
          </button>
        </div>
      </div>

      <!-- 未完了の IT点呼 (運行管理者の判定がまだ確定していない記録) -->
      <div class="space-y-3" data-testid="it-pending">
        <h3 class="text-sm font-semibold text-gray-600">
          未完了の IT点呼
          <span class="ml-1 text-gray-400">({{ pending.length }}件)</span>
        </h3>
        <div v-if="pendingError" class="rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">
          {{ pendingError }}
        </div>
        <div v-else-if="pendingLoading && pending.length === 0" class="text-center py-8 text-gray-400 text-sm">
          読み込み中...
        </div>
        <div v-else-if="pending.length === 0" class="text-center py-8 text-gray-400 text-sm">
          未完了の IT点呼 はありません
        </div>
        <div
          v-for="s in pending"
          :key="s.id"
          class="rounded-xl border border-gray-200 bg-white p-4 flex items-center justify-between gap-2"
          data-testid="it-pending-row"
        >
          <div class="min-w-0">
            <div class="flex items-center gap-2">
              <span class="text-sm font-medium text-gray-800 truncate">{{ employeeName(s.employee_id) }}</span>
              <span
                v-if="itTenkoRoomOf(s.id, activeRooms)"
                class="text-xs px-2 py-0.5 rounded-full bg-green-100 text-green-700 font-medium"
              >
                通話中
              </span>
            </div>
            <div class="mt-1 text-xs text-gray-500">開始 {{ formatTime(s.started_at ?? s.created_at) }}</div>
          </div>
          <button
            class="shrink-0 px-3 py-1.5 text-sm rounded-lg font-medium transition-colors disabled:opacity-50"
            :disabled="connecting"
            :class="itTenkoRoomOf(s.id, activeRooms)
              ? 'bg-blue-600 hover:bg-blue-700 text-white'
              : 'bg-gray-100 hover:bg-gray-200 text-gray-700'"
            @click="requestRow(s)"
          >
            {{ itTenkoRoomOf(s.id, activeRooms) ? '通話する' : '通話なしで確定する' }}
          </button>
        </div>
      </div>
    </div>

    <!-- 画面共有 (警告デバイスが繋がっている席で、共有中の画面が在るときだけ)。
         点呼を開いている・繋いでいる途中・社員番号を聞いている間は見始められない -->
    <div v-if="showScreenShare" class="rounded-xl border border-gray-200 bg-white p-4" data-testid="it-screen-share">
      <ScreenShareAdminView
        :disabled="opened !== null || connecting || waiting !== null || callConfirm !== null"
        @update:viewing="onScreenViewing"
      />
    </div>
  </div>

  <!-- 未登録のまま開こうとしたとき・未登録の席に IT点呼 の着信が来たとき: 指静脈 (機体がつながっていれば
       指を置くだけ) か社員番号 (そのまま、または顔認証で確かめて) で席に登録し、そのまま開く -->
  <div
    v-if="waiting"
    class="fixed inset-0 z-50 flex items-center justify-center bg-black/60"
    data-testid="it-manager-id"
  >
    <div class="bg-white rounded-2xl p-4 shadow-xl w-full max-w-2xl mx-2 max-h-[95vh] overflow-y-auto">
      <h3 class="text-lg font-semibold text-gray-800 mb-1">
        {{ waiting.kind === 'remote' ? '遠隔点呼 の着信' : waiting.roomId ? 'IT点呼 の着信' : '点呼開始前の確認' }}
      </h3>
      <p class="text-sm text-gray-500">運行管理者の確認ができたら、そのまま{{ waiting.roomId ? '通話をつなぎます' : '開きます' }}</p>
      <RemoteCallInstruction v-if="waiting.kind === 'remote'" :session-id="waiting.roomId!" />
      <ItTenkoVeinRegister :on-employee="onVeinEmployee" :idle="veinIdle" auto />
      <p class="mt-4 mb-2 text-sm text-gray-500" data-testid="it-manager-id-hint">顔認証の一覧から選ぶか、指静脈をしてください</p>
      <div v-if="idError" class="mb-3 rounded-xl bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-700">
        {{ idError }}
      </div>
      <ItTenkoManagerCodeEntry
        v-model="idInput"
        submit-label="次へ"
        :biometric-only="waiting.kind === 'remote'"
        :employees="employees"
        :disabled="registering > 0"
        @submit="onIdSubmit"
        @verified="emp => void onFaceEmployee(emp, 'modal')"
        @active="faceActive = $event"
      />
      <button
        class="w-full mt-4 text-sm text-gray-500 hover:text-gray-700 underline"
        @click="cancelIdInput"
      >
        キャンセル
      </button>
    </div>
  </div>

  <!-- 確認を閉じてから通話の画面が出るまで (カメラ・マイク・接続を待つ間): 一覧のボタンを押させない -->
  <div
    v-if="connecting || handingOff"
    class="fixed inset-0 z-40 flex items-center justify-center bg-black/50"
    data-testid="it-connecting"
  >
    <div class="bg-white rounded-2xl px-8 py-6 shadow-xl flex items-center gap-4">
      <span class="w-8 h-8 rounded-full border-4 border-blue-200 border-t-blue-600 animate-spin" aria-hidden="true" />
      <span class="text-lg font-semibold text-gray-800">通話をつないでいます…</span>
    </div>
  </div>

  <!-- 登録済みの席に来た着信: 今の運行管理者のまま通話するか、登録を変えて通話するか。遠隔点呼の「そのまま」は
       今の運行管理者の顔認証へ進む。指静脈の機体がつながっていれば、指を置けば 1:N で照合して当たった人でつなぐ -->
  <div
    v-if="callConfirm"
    class="fixed inset-0 z-50 flex items-center justify-center bg-black/60"
    data-testid="it-call-confirm"
  >
    <div class="bg-white rounded-2xl p-4 shadow-xl w-full max-w-2xl mx-2 max-h-[95vh] overflow-y-auto">
      <h3 class="text-lg font-semibold text-gray-800 mb-1">{{ callConfirm.kind === 'remote' ? '遠隔点呼 の着信' : 'IT点呼 の着信' }}</h3>
      <p class="text-sm text-gray-500">いまの運行管理者</p>
      <p class="text-3xl font-bold text-gray-900 break-all my-2" data-testid="it-call-confirm-name">{{ managerName }}</p>
      <RemoteCallInstruction v-if="callConfirm.kind === 'remote'" :session-id="callConfirm.roomId!" />
      <FaceIdentityOption
        v-if="keepFace"
        auto
        :employee="keepFaceEmployee"
        :label="`${managerName}さんとして顔認証で確かめる`"
        back-label="選び直す"
        :log-context="{ screen: 'it-tenko', scope: 'manager-device', ...(keepFaceAuto ? { skipUnfinished: true } : {}) }"
        @active="faceActive = $event"
        @verified="onKeepFaceVerified(callConfirm)"
        @back="keepFace = false"
      />
      <div v-else class="grid grid-cols-2 gap-3 mt-4">
        <button
          data-testid="it-call-confirm-keep"
          class="px-4 py-3 bg-blue-600 text-white rounded-xl font-bold hover:bg-blue-700 transition-colors"
          @click="onCallConfirmKeep(callConfirm)"
        >
          <span class="block text-lg">そのまま通話</span>
          <span v-if="callConfirm.kind === 'remote'" class="block text-xs font-normal" data-testid="it-call-confirm-remote-hint">{{ managerName }}さんの顔認証</span>
        </button>
        <button
          data-testid="it-call-confirm-change"
          class="px-4 py-3 bg-white border border-gray-300 text-gray-700 rounded-xl font-medium hover:bg-gray-50 transition-colors"
          @click="onCallConfirmChange(callConfirm)"
        >
          <span class="block text-lg">登録を変えて通話</span>
          <span class="block text-xs">{{ callConfirm.kind === 'remote' ? '別の人を選んで顔認証' : '別の人を選ぶ' }}</span>
        </button>
      </div>
      <!-- 指静脈はボタンにせず別枠: 置けば誰でも通る (1:N)。顔認証のカメラを出している間だけ止める -->
      <ItTenkoVeinRegister
        v-show="!faceActive"
        class="rounded-xl border-2 border-emerald-300 bg-emerald-50 p-3"
        hint="指静脈の人は、ボタンを押さずに指を置いてください (誰でも)"
        :on-employee="onVeinEmployee"
        :idle="veinIdle"
        auto
      />
      <button
        data-testid="it-call-confirm-cancel"
        class="w-full mt-4 text-sm text-gray-500 hover:text-gray-700 underline"
        @click="cancelCallConfirm"
      >
        キャンセル
      </button>
    </div>
  </div>
</template>
