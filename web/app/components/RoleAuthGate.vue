<script setup lang="ts">
/**
 * 【セキュリティ要件】
 * - manager: 指静脈 (NFC — カード・免許証・携帯の社員アプリ — は本人を決めて「この端末の指を足す」か「顔認証でやる」まで。顔認証は本人が選んだときだけ。
 *   Refs ippoan/alc-app#975)、
 *   **前にこの PC で確かめた人の顔認証** — この入口で入れた人・点呼受付で登録した人 (社員番号だけは除く)・遠隔点呼の
 *   通話前に確かめた人のうち、最後の人の社員 id だけをこの PC に控え (`utils/last-gate-manager`)、次に開いたとき
 *   「○○さんとして顔認証で入る」を出す (Refs ippoan/alc-app#1114。指静脈も NFC もつながらない PC のため)。
 *   **控えは誰の顔と照合するかを決めるだけ**で、顔が一致しなければ通さない。名前・権限・在籍・顔の登録は開くたびに
 *   取り直し、権限の無い人・退職した人・居ない人の控えは消す。最初の 1 回はほかの入り方が要る、
 *   または **LINE WORKS ログイン** — 血圧の通知の設定で LINE WORKS のユーザーに結び付けた社員の role に
 *   manager / admin があれば通す (`GET /api/bp-notify/me`)。指静脈は遠隔点呼の通話を始めるときに
 *   TenkoRemoteAdminView が改めて求める (LINE WORKS で入った人も、遠隔点呼だけは指静脈で本人確認する)。
 *   **スマホでログイン** (ペアリング済みの携帯が机の上にある・呼び出しに応答する間だけのログイン。`useBtLogin`) も、
 *   ログインが入った後はこの LINE WORKS ログインと同じ道 (結び付いた社員の role) で通す (Refs ippoan/alc-app#1228)。
 *   Google ログイン単独では通過不可 (Google の users の行には LINE WORKS の id が無く、結び付く社員が引けない)。
 *   **社員番号の手入力は出さない** (番号を知っていれば誰でも顔認証の段まで進めるため。控えで出るのは、最後に確かめた 1 人だけ)。
 *   顔認証を出している間は、指静脈・カード・LINE WORKS・指紋では通さない (別の人として通らないように)。
 *   **指静脈で特定できたら顔認証は挟まない** — 指静脈が本人確認そのもの (血圧測定台と同じ扱い。
 *   照合の手順は useVeinEmployeeIdentify でキオスク・血圧測定台と共通)。権限は変わらず見る
 *   **顔が未登録でもスキップは認めない** — 認めると、顔写真を一切出さないまま
 *   管理画面へ入れてしまう。乗務員の点呼 (TenkoKiosk) は未登録なら通すが、
 *   管理者のこの入口だけは通さない (Refs ippoan/alc-app-s3#135)。
 *   判定そのものは utils/face-approval.ts に集約したまま、**通すかどうかの方針を
 *   この入口が決める** (判定を 2 系統に割らない)。
 *   例外: 開発者の Google ログインのときだけ (端末は問わない)、運行管理者の画面へ入るボタンを出す
 *   (社員は特定しない。遠隔点呼の通話は TenkoRemoteAdminView が改めて指静脈を求める。Refs ippoan/alc-app#983)。
 * - admin  : Google ログインで通過 (watch で即時認証)。NFC/社員番号/指静脈 + 顔認証でも通れる。
 *
 * 注意: Google ログインリンクは admin タブ専用。
 * manager タブでは表示しないこと (バイパス防止)。
 * (/login 後は /dashboard にリダイレクトされ顔認証が完全にスキップされるため)
 */
import type { FaceAuthResult } from '~/types'
import { getEmployeeByNfcId, getEmployeeByCode, getEmployeeById, getMyLinkedEmployee, lookupEmployeeByCard, updateDeviceLastLogin } from '~/utils/api'
import { lineworksLoginUrl, loadLineworksAddress, saveLineworksAddress } from '~/utils/lineworks-login'
import { PHONE_NFC_FAILED_MESSAGE } from '~/utils/phone-nfc'
import { checkFaceApproval } from '~/utils/face-approval'
import { employeeNotFoundByNfc, employeeNotFoundByCode, employeeLookupFailureMessage } from '~/utils/employee-lookup-messages'
import { inService } from '~/utils/employee-in-service'
import { jstTodayDate } from '~/utils/jst'
import { clearLastGateManager, readLastGateManager, writeLastGateManager } from '~/utils/last-gate-manager'
import { isDeveloperGoogleLogin } from '~/utils/alert-mail-developers'

const props = defineProps<{
  requiredRole: 'manager' | 'admin'
}>()

const { isAuthenticated, user, deviceId, logoutInPlace } = useAuth()
// 「スマホでログイン」(運行管理者の入口だけ。見張りは pages/index.vue の useBtLogin)
const bt = useBtLoginControls()
const { setManagerId, setVerifiedManager, loadFromDevice, authenticatedManagerId } = useManagerAuth()

// デバイスに保存された管理者情報を表示用に取得 (確かめていない控え。`verifiedManager` には入れない)
const deviceManagerName = ref<string | null>(null)
onMounted(async () => {
  loadFromDevice()
  if (authenticatedManagerId.value) {
    try {
      const emp = await getEmployeeById(authenticatedManagerId.value)
      deviceManagerName.value = emp.name
    }
    catch { deviceManagerName.value = null }
  }
})
const { sync: faceSync, isSyncing: isFaceSyncing } = useFaceSync()

// 認証状態
const authState = ref<'pending' | 'authenticated' | 'denied'>('pending')

// admin は Google ログインで直接通過 (computed で reactive に判定)
const isGranted = computed(() =>
  authState.value === 'authenticated' ||
  (props.requiredRole === 'admin' && isAuthenticated.value)
)
const authenticatedEmployee = ref<{ id: string; name: string; role: string[] } | null>(null)
const errorMessage = ref<string | null>(null)

// NFC / 手動入力
const employeeId = ref('')
const employeeName = ref('')
const manualIdInput = ref('')
/** 社員番号の手入力を出せるか (運行管理者の入口では出さない — 冒頭の【セキュリティ要件】) */
const allowManualInput = computed(() => props.requiredRole !== 'manager')
const useManualInput = ref(allowManualInput.value)
const manualError = ref<string | null>(null)
const isSubmitting = ref(false)
const step = ref<'nfc' | 'face_auth'>('nfc')


// ロール階層チェック
function hasRole(employeeRole: string[]): boolean {
  if (props.requiredRole === 'manager') {
    return employeeRole.includes('manager') || employeeRole.includes('admin')
  }
  return employeeRole.includes('admin')
}


const roleLabel: Record<string, string> = {
  manager: '運行管理者',
  admin: 'システム管理者',
}

// 「この端末の指を足す」(Refs ippoan/alc-app#558)。NFC で決まった運行管理者に出す (scope は運行管理者席の鍵)
const fingerAdd = useVeinAddDevice({ scope: 'manager-device' })
// 指静脈が FP の層でだけ当たったときの「この端末で撮り直す」の提案。ログインは止めない
const refresh = useVeinRefreshSuggest({ scope: 'manager-device', label: 'manager' })
type GateEmployee = { id: string; name: string; role: string[]; face_approval_status?: string; face_embedding_at?: string | null }
/** NFC で決まった運行管理者。ログインはしていない (この端末の指を足すか、「顔認証でやる」で入る) */
const addFingerTarget = ref<GateEmployee | null>(null)

// --- 前にこの PC で入った運行管理者の顔認証 (Refs ippoan/alc-app#1114) ---
/** 控えの人 (取り直せて、権限があるときだけ)。null なら出さない */
const lastManager = ref<GateEmployee | null>(null)
/** 控えの人の顔認証の途中 (顔データの取り直しを含む)。この間はほかの方法で通さない */
const lastManagerFaceActive = ref(false)
/** 取り直しの世代。通った・消した後に届いた古い結果を捨てる */
let lastManagerLoad = 0

/** 控えの人の名前・権限・在籍・顔の登録を取り直す */
async function loadLastManager() {
  const id = props.requiredRole === 'manager' ? readLastGateManager() : null
  if (!id) return
  const load = ++lastManagerLoad
  try {
    const emp = await getEmployeeById(id, 'manager-device')
    if (load !== lastManagerLoad) return
    if (hasRole(emp.role) && inService(emp, jstTodayDate())) lastManager.value = emp
    else forgetLastManager()
  }
  catch (e) {
    // 居なくなった (404) ときだけ消す。通信・席の鍵の失敗では控えを残し、ボタンは出さない
    if (load === lastManagerLoad && (e as { status?: number } | null)?.status === 404) forgetLastManager()
  }
}
onMounted(loadLastManager)
// 取り直しの途中で画面を離れたら、その結果で控えを消さない
onUnmounted(() => { lastManagerLoad += 1 })

/** 控えを消す (「この人の控えを消す」・権限を失った人) */
function forgetLastManager() {
  lastManagerLoad += 1
  lastManager.value = null
  clearLastGateManager()
}

/** 控えの人の顔が一致した (権限・在籍は出す前に見てある) */
function onLastManagerVerified(result: FaceAuthResult, emp: GateEmployee) {
  employeeId.value = emp.id
  employeeName.value = emp.name
  authenticatedEmployee.value = { id: emp.id, name: emp.name, role: emp.role }
  onFaceAuthResult(result)
}

/**
 * 特定できた人 (NFC・社員番号) の権限を見る。運行管理者の入口は NFC ではログインせず、この端末の指を足すか
 * 「顔認証でやる」を選ばせる。それ以外 (管理者の入口) は顔認証へ進める。
 * 進めなかったときは画面に出す理由を返す
 */
async function beginFaceAuth(emp: GateEmployee): Promise<string | null> {
  employeeId.value = emp.id
  employeeName.value = emp.name
  if (!hasRole(emp.role)) {
    return `${emp.name}さんには${roleLabel[props.requiredRole]}の権限がありません (現在のロール: ${emp.role.join(', ')})`
  }
  if (props.requiredRole === 'manager') {
    addFingerTarget.value = emp
    fingerAdd.reset()
    return null
  }
  return startFaceAuth(emp)
}

/** 運行管理者の入口の「顔認証でやる」(NFC で決まった人)。進めなかった理由は画面に出す */
async function onManagerFaceClick(emp: GateEmployee) {
  errorMessage.value = await startFaceAuth(emp)
}

/** 顔の登録を見て顔認証の段へ進める。進めなかったときは画面に出す理由を返す */
async function startFaceAuth(emp: GateEmployee): Promise<string | null> {
  // 管理者の入口は顔認証が必須 — 未登録でもスキップは認めない
  const approval = checkFaceApproval(emp)
  if (approval.kind !== 'require_face') {
    return approval.kind === 'unregistered'
      ? `${approval.message}。${roleLabel[props.requiredRole]}の認証には顔認証が必要です。顔データを登録してください`
      : approval.message
  }
  authenticatedEmployee.value = { id: emp.id, name: emp.name, role: emp.role }
  // **ここだけは待つし、間引きもしない** (Refs ippoan/rust-alc-api#644)。
  // 管理者の入口の顔認証は必須でスキップの逃げ道が無く、古い顔データで落とすと
  // 管理者が入れなくなる。通常点呼の入口 (NormalMeasurement) とは要件が違う
  await faceSync({ force: true })
  step.value = 'face_auth'
  return null
}

// NFC 読み取り
async function onNfcRead(nfcId: string) {
  if (isSubmitting.value || lastManagerFaceActive.value) return
  isSubmitting.value = true
  errorMessage.value = null
  try {
    errorMessage.value = await beginFaceAuth(await getEmployeeByNfcId(nfcId))
  } catch (e) {
    errorMessage.value = employeeLookupFailureMessage(e, employeeNotFoundByNfc(nfcId))
  } finally {
    isSubmitting.value = false
  }
}

/** 席で読んだカードが登録されていないとき */
const CARD_NOT_REGISTERED = 'このカードは登録されていません。管理者画面で社員証か免許証を登録してください'

/**
 * 運行管理者席で読んだカード (`useSeatCardRead`。IT点呼 の画面と同じ合図) で本人を決める。
 * 免許証の NFC (`NfcStatus`) と同じく `beginFaceAuth` に渡す (運行管理者の入口は「この端末の指を足す」まで)。
 * 引くのは IT点呼 の登録と同じカードの台帳 (`lookupEmployeeByCard`、運行管理者席の鍵)。
 * 運行管理者の入口で、NFC の段にいるあいだだけ受ける。USB の機体の免許証は `NfcStatus` にも届くが、
 * 先に始まった方が `isSubmitting` を立てるので、引くのは 1 回だけ
 */
const acceptsSeatTouch = () => props.requiredRole === 'manager' && !isGranted.value && step.value === 'nfc' && !lastManagerFaceActive.value

async function onSeatTouch(find: () => ReturnType<typeof getEmployeeById>, notFound: string) {
  if (!acceptsSeatTouch() || isSubmitting.value) return
  isSubmitting.value = true
  errorMessage.value = null
  try {
    errorMessage.value = await beginFaceAuth(await find())
  } catch (e) {
    errorMessage.value = employeeLookupFailureMessage(e, notFound)
  } finally {
    isSubmitting.value = false
  }
}
useSeatCardRead(lookupId => void onSeatTouch(() => lookupEmployeeByCard(lookupId, 'manager-device'), CARD_NOT_REGISTERED), {
  active: acceptsSeatTouch,
  // 携帯 (社員アプリ) は、サーバーの検算が通った人。カードと同じく本人を決めるだけで、ログインはさせない
  onPhone: (employeeId) => {
    if (employeeId !== null) void onSeatTouch(() => getEmployeeById(employeeId, 'manager-device'), PHONE_NFC_FAILED_MESSAGE)
    else if (acceptsSeatTouch()) errorMessage.value = PHONE_NFC_FAILED_MESSAGE
  },
})

/**
 * 指静脈で特定できた人を通す。指静脈が本人確認そのものなので顔認証は挟まない (顔の登録も見ない)。
 * 権限が無ければ理由を返す
 */
function grantByVein(emp: { id: string; name: string; role: string[] }, via: 'FV' | 'FP' | null): string | null {
  employeeId.value = emp.id
  employeeName.value = emp.name
  if (!hasRole(emp.role)) {
    return `${emp.name}さんには${roleLabel[props.requiredRole]}の権限がありません (現在のロール: ${emp.role.join(', ')})`
  }
  authenticatedEmployee.value = { id: emp.id, name: emp.name, role: emp.role }
  grantAccess()
  refresh.offer(emp.id, via)
  return null
}

// --- LINE WORKS ログイン (運行管理者の入口だけ) ---
const config = useRuntimeConfig()
/** LINE WORKS のドメインまたはメール (ログインの開始に使う)。前回入れた値を出しておく */
const lwAddress = ref('')
// localStorage はブラウザでしか読めない (SSR の描画と食い違わせない)
onMounted(() => { lwAddress.value = loadLineworksAddress() })
/** LINE WORKS ログインで通した (ログアウトでセッションごと切る) */
const grantedByLineworks = ref(false)
const isCheckingLineworks = ref(false)
/** 控えの人の顔認証を始めたときのログイン (途中で替わったかを見る) */
let loginAtFaceStart: string | undefined
const LINEWORKS_NOT_LINKED = 'ログイン中のアカウントに結び付いた社員がいません。LINE WORKS のアカウントを管理者画面の「血圧の通知」で社員に結び付けてください'

function loginWithLineworks() {
  const address = lwAddress.value.trim()
  if (!address) return
  saveLineworksAddress(address)
  // ログイン前に開いていたタブ (`?tab=`) へ戻す (Refs yhonda-ohishi-alc/alc-app#676)
  const tab = new URLSearchParams(window.location.search).get('tab')
  // スマホでのログインの期限が切れていれば、このログインで覚え直す
  window.location.href = lineworksLoginUrl(config.public.authWorkerUrl as string, window.location.origin, address, 'manager', tab, bt.expired.value ? 'bt_phone' : undefined)
}

/** ログイン中のユーザーに結び付いた社員を引き、運行管理者なら通す */
async function checkLineworksLogin() {
  // 控えの人の顔認証の途中は確かめない。やめたときに確かめ直す (下の watch)
  if (isGranted.value || isCheckingLineworks.value || lastManagerFaceActive.value) return
  isCheckingLineworks.value = true
  errorMessage.value = null
  const checkedUser = user.value?.id
  try {
    const { employee } = await getMyLinkedEmployee()
    // 照会の途中でログインが替わった (cookie の前のログイン → LINE WORKS から戻ったトークン): 結果を捨てて引き直す
    if (user.value?.id !== checkedUser) return
    if (!employee) {
      errorMessage.value = LINEWORKS_NOT_LINKED
      return
    }
    employeeId.value = employee.id
    employeeName.value = employee.name
    if (!hasRole(employee.role)) {
      errorMessage.value = `${employee.name}さんには${roleLabel[props.requiredRole]}の権限がありません (現在のロール: ${employee.role.join(', ')})`
      return
    }
    authenticatedEmployee.value = { id: employee.id, name: employee.name, role: employee.role }
    grantedByLineworks.value = true
    grantAccess()
  } catch (e) {
    errorMessage.value = employeeLookupFailureMessage(e, LINEWORKS_NOT_LINKED)
  } finally {
    isCheckingLineworks.value = false
    if (user.value?.id !== checkedUser && isAuthenticated.value) void checkLineworksLogin()
  }
}

// --- スマホでログイン (運行管理者の入口だけ。Refs ippoan/alc-app#1228) ---
/** 有効にしてある PC で、拡張が居るときだけ出す */
const showBtLogin = computed(() => props.requiredRole === 'manager' && !!bt.settings.value.phone && !bt.extensionAbsent.value)

/** 入口の案内。「机の上に限る」人には、理由が無いときも置くように書く */
const btHint = computed(() => bt.message.value ?? (bt.deskMin.value === null ? null : '携帯を机の上に置いて、「スマホで入る」を押してください'))

/** 「スマホで入る」。もう携帯で入っているのに通っていない (社員を引けなかった) ときは、引き直すだけ */
function onBtLogin() {
  if (bt.keptUntil.value === null) void bt.resume()
  else void checkLineworksLogin()
}

if (props.requiredRole === 'manager') {
  // ほかの方法で通った人の画面へ、後から携帯の持ち主のログインを入れさせない
  watch(isGranted, passed => bt.setGatePassed(passed), { immediate: true, flush: 'sync' })
  onUnmounted(() => bt.setGatePassed(false))
  // ログイン中かだけでなく「誰か」も見る: 前のログイン (Google 等) が cookie から先に戻り、
  // LINE WORKS から戻ったトークンが後から入っても、ログイン中のままなので isAuthenticated だけでは引き直さない
  watch(() => (isAuthenticated.value ? (user.value?.id ?? '') : null), (loggedInAs) => {
    if (loggedInAs !== null) void checkLineworksLogin()
    // 無操作のログアウトなどでセッションが切れたら、LINE WORKS で通した分も閉じる
    else if (grantedByLineworks.value) resetAuth()
  }, { immediate: true })
  // 顔認証の途中で LINE WORKS のログインが入っていたら、やめたときに確かめる
  watch(lastManagerFaceActive, (active) => {
    if (active) loginAtFaceStart = user.value?.id
    else if (isAuthenticated.value && user.value?.id !== loginAtFaceStart) void checkLineworksLogin()
  })
}

// 指静脈 (照合の手順はキオスク・血圧測定台と共通)
const vein = useVeinEmployeeIdentify({
  label: 'manager',
  missMessage: '指静脈が一致する人が見つかりません。もう一度置くか、NFC で読み取ってください',
  pendingMessage: name => `${name ?? 'この人'}さんの指静脈は未承認です。血圧測定の画面の「未承認の指静脈」から承認してください`,
  onEmployee: grantByVein,
  // 指を足している間は受けない (登録で置くたびに合図が来て、ポートが登録の応答待ちのまま照合が失敗する)
  // 通った後 (中の画面を出している間) は指の合図を受けない。受けると中の画面の照合 (遠隔点呼の通話前の確認など) と
  // 同じ指を取り合い、中の側が次の指を待ったまま止まる (2026-11-02 実機)
  isIdle: () => !isGranted.value && !lastManagerFaceActive.value && step.value === 'nfc' && !isSubmitting.value && !isFaceSyncing.value && !vein.busy.value && !fingerAdd.adding.value && !refresh.adding.value,
  // 運行管理者の入口は運行管理者席の鍵で照合データを取り、当たった人を引く (キオスクの鍵が無い席がある)
  scope: props.requiredRole === 'manager' ? 'manager-device' : 'default',
  onStart: () => {
    errorMessage.value = null
  },
})

// 照合・指の追加・登録し直しの間は「機体を使用中」と申告する — 指静脈端末のファームの更新を
// その間は始めない (運行管理者席の 1 台指定の更新。Refs ippoan/alc-app-s3#352)
useKioskScreen().declareDeviceBusy(() => vein.busy.value || fingerAdd.adding.value || refresh.adding.value)

// 手動入力
async function onManualSubmit() {
  const input = manualIdInput.value.trim()
  if (!input || isSubmitting.value) return
  isSubmitting.value = true
  manualError.value = null
  errorMessage.value = null
  try {
    errorMessage.value = await beginFaceAuth(await getEmployeeByCode(input))
  } catch (e) {
    manualError.value = employeeLookupFailureMessage(e, employeeNotFoundByCode(input))
  } finally {
    isSubmitting.value = false
  }
}

/** 本人確認が済んだ (顔認証・指紋・指静脈) — 通して、運行管理者なら端末に控える */
function grantAccess() {
  authState.value = 'authenticated'
  // 控えの人の顔認証はここで終わり (画面ごと外れてカメラも止まる)
  lastManagerLoad += 1
  lastManagerFaceActive.value = false
  if (props.requiredRole === 'manager' && authenticatedEmployee.value) {
    // 次にこの PC で顔認証だけで入れるように、入れた人の id を控える (ログアウトでは消さない)
    writeLastGateManager(authenticatedEmployee.value.id)
    // 生体 (指静脈・顔・指紋) で確かめた運行管理者として控える (点呼の再開・中断で終了の責任者の氏名になる。
    // LINE WORKS で入ったときもここを通るが、そのときはログイン名が先に使われる — TenkoSessionActions の doc)
    setVerifiedManager(authenticatedEmployee.value)
    // デバイス登録済みなら最終ログインを記録
    if (deviceId.value) {
      updateDeviceLastLogin(
        deviceId.value,
        authenticatedEmployee.value.id,
        authenticatedEmployee.value.name,
        authenticatedEmployee.value.role,
      ).catch(() => {})
    }
  }
}

// --- 開発者として運行管理者の画面に入る (開発者の Google ログインだけ。端末は問わない。Refs ippoan/alc-app#983) ---
/** 開発者の Google のログイン (運行管理者の入口だけ)。LINE WORKS の ID の形は出さない — 開発の軸の切替と合わせる */
const canEnterAsDeveloper = computed(() =>
  props.requiredRole === 'manager' && isDeveloperGoogleLogin(user.value?.email))

/**
 * 社員は特定せずに通す。前の運行管理者の ID を先に消す — 残すと開発者の操作が前の人の名前で記録されうる
 * (authenticatedEmployee も消す — 顔認証を途中でやめた人が残っていると、grantAccess がその人として控える。null なら
 * grantAccess は ID の控えも最終ログインの記録もせず、前に入った人の控えも変えない)
 */
function enterAsDeveloper() {
  authenticatedEmployee.value = null
  setManagerId(null)
  grantAccess()
}

// 顔認証完了
function onFaceAuthResult(result: FaceAuthResult) {
  if (result.verified) {
    if (employeeId.value) authorizeEmployee(employeeId.value)
    grantAccess()
  } else {
    errorMessage.value = '顔認証に失敗しました。もう一度お試しください。'
    step.value = 'nfc'
  }
}


// 指紋認証 (Android Bridge)
const {
  isFingerprintAvailable,
  isEmployeeAuthorized,
  authorizeEmployee,
  requestFingerprint: triggerFingerprint,
} = useFingerprint()

const canUseFingerprint = computed(() =>
  isFingerprintAvailable.value && employeeId.value && isEmployeeAuthorized(employeeId.value),
)

function requestFingerprint() {
  triggerFingerprint()
}

onMounted(() => {
  const handler = (e: Event) => {
    const detail = (e as CustomEvent).detail
    if (detail?.success && !lastManagerFaceActive.value) {
      onFaceAuthResult({ verified: true, similarity: 1.0 })
    }
  }
  window.addEventListener('fingerprint-result', handler)
  onUnmounted(() => window.removeEventListener('fingerprint-result', handler))
})

/** 「ログアウト」を押した。携帯が近くに在っても、自動では入り直さない */
function onLogoutClick() {
  if (props.requiredRole === 'manager') bt.pause()
  resetAuth()
}

// リセット
function resetAuth() {
  // LINE WORKS で通した人はセッションごと切る (残すとログイン中のまま、次の表示でまた通ってしまう)
  let loggedOut: Promise<unknown> = Promise.resolve()
  if (grantedByLineworks.value) {
    grantedByLineworks.value = false
    loggedOut = logoutInPlace('lineworks_gate')
  }
  refresh.clear()
  addFingerTarget.value = null
  fingerAdd.reset()
  setManagerId(null)
  authState.value = 'pending'
  authenticatedEmployee.value = null
  errorMessage.value = null
  employeeId.value = ''
  employeeName.value = ''
  manualIdInput.value = ''
  manualError.value = null
  useManualInput.value = allowManualInput.value
  isSubmitting.value = false
  vein.error.value = null
  vein.reRegister.value = null
  step.value = 'nfc'
  lastManager.value = null
  // 切れていく途中のログインの鍵で取り直さないよう、ログアウトが済んでから (失敗しても取り直す)
  void loggedOut.catch(() => {}).then(loadLastManager)
}
</script>

<template>
  <!-- 認証済み → slot 表示 -->
  <div v-if="isGranted" class="flex flex-col flex-1">
    <!-- 認証者バナー -->
    <div v-if="authenticatedEmployee" class="bg-green-50 border-b border-green-200 px-4 py-1.5 text-center text-xs text-green-700">
      {{ authenticatedEmployee.name }} ({{ roleLabel[requiredRole] }}) としてログイン中
      <button class="ml-2 underline hover:text-green-900" @click="onLogoutClick">ログアウト</button>
    </div>
    <VeinRefreshSuggest v-if="refresh.target.value !== null" :suggest="refresh" class="mx-4 mt-2" />
    <!-- 記録の一部を管理者がこの端末で外した人: 通したうえで登録し直しを勧める (Refs ippoan/alc-app#745) -->
    <p v-if="vein.reRegister.value" data-testid="vein-re-register" class="mx-4 mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">{{ vein.reRegister.value }}</p>
    <slot />
  </div>

  <!-- 未認証 → 認証ゲート -->
  <div v-else class="flex flex-col items-center w-full flex-1 overflow-y-auto p-4">
    <div class="w-full max-w-md">
      <div class="bg-white rounded-2xl p-6 shadow-sm">
        <h2 class="text-lg font-semibold text-gray-700 mb-2">{{ roleLabel[requiredRole] }}認証</h2>
        <p class="text-sm text-gray-500 mb-4">
          {{ roleLabel[requiredRole] }}機能にアクセスするには、{{ allowManualInput ? 'ID + 顔認証' : '指静脈、顔認証 (前にこの PC で入った人か、NFC で確かめた人)、または LINE WORKS ログイン' }}が必要です。
        </p>

        <!-- デバイスに保存された管理者情報 -->
        <div v-if="deviceManagerName && requiredRole === 'manager'" class="mb-4 rounded-xl bg-blue-50 border border-blue-200 px-3 py-2 text-sm text-blue-700">
          登録済み管理者: <strong>{{ deviceManagerName }}</strong>
        </div>

        <!-- エラー -->
        <div v-if="errorMessage" class="bg-red-50 border border-red-200 rounded-xl p-3 mb-4 text-sm text-red-700">
          {{ errorMessage }}
        </div>

        <!-- 前にこの PC で入った人: 顔認証だけで入る (Refs ippoan/alc-app#1114)。別の人は下の今までの入り方 -->
        <div
          v-if="lastManager && step === 'nfc' && !isFaceSyncing"
          data-testid="last-manager"
          class="mb-4 rounded-xl bg-blue-50 border border-blue-200 p-4"
        >
          <div v-if="!lastManagerFaceActive" class="mb-3 flex items-center justify-between gap-2 text-sm text-blue-800">
            <span class="font-medium">{{ lastManager.name }}さん</span>
            <button data-testid="last-manager-forget" class="underline text-xs text-blue-700" @click="forgetLastManager">
              この人の控えを消す
            </button>
          </div>
          <FaceIdentityOption
            :employee="lastManager"
            :label="`${lastManager.name}さんとして顔認証で入る`"
            :disabled="vein.busy.value || fingerAdd.adding.value || isSubmitting || isCheckingLineworks"
            back-label="ほかの方法に戻る"
            :log-context="{ screen: 'manager', scope: 'manager-device' }"
            @active="lastManagerFaceActive = $event"
            @verified="result => onLastManagerVerified(result, lastManager!)"
          />
        </div>

        <!-- スマホでログイン: 有効にしてある PC だけ (Refs ippoan/alc-app#1228) -->
        <div v-if="showBtLogin" data-testid="bt-login" class="mb-4 space-y-3 rounded-xl bg-blue-50 border border-blue-200 p-4 text-sm text-blue-800">
          <p v-if="bt.checking.value" data-testid="bt-login-checking">{{ bt.deskMin.value === null ? '携帯を確認しています' : '携帯を机の上に置いてください。確認しています (15 秒ほどかかります)' }}</p>
          <template v-else>
            <p v-if="btHint" data-testid="bt-login-message">{{ btHint }}</p>
            <button
              v-if="!bt.expired.value"
              data-testid="bt-login-start"
              :disabled="isCheckingLineworks || lastManagerFaceActive"
              class="w-full px-4 py-3 bg-blue-600 text-white rounded-xl font-medium disabled:opacity-50 hover:bg-blue-700 transition-colors"
              @click="onBtLogin"
            >
              スマホで入る
            </button>
          </template>
        </div>

        <!-- 顔データ同期中 -->
        <div v-if="isFaceSyncing" class="flex items-center justify-center gap-2 py-6 text-gray-500">
          <svg class="animate-spin h-5 w-5" viewBox="0 0 24 24"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4" fill="none" /><path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" /></svg>
          <span class="text-sm">顔データを同期中...</span>
        </div>

        <!-- Step 1: NFC / 手動入力 -->
        <div v-else-if="step === 'nfc'" v-show="!lastManagerFaceActive" data-testid="gate-methods">
          <!-- NFC で決まった運行管理者: ログインせず、この端末の指を足させる (足したあとは指静脈で入る) -->
          <div v-if="addFingerTarget" data-testid="vein-add-device-card" class="mb-4 rounded-xl bg-blue-50 border border-blue-200 p-4 text-sm text-blue-800">
            <p class="font-medium">{{ addFingerTarget.name }}さん</p>
            <template v-if="fingerAdd.available.value">
              <p class="mt-1">NFC ではログインしません。この端末の指を足してから、「指静脈で本人確認」で入ってください。</p>
              <button
                data-testid="vein-add-device"
                :disabled="fingerAdd.adding.value"
                class="mt-3 w-full px-4 py-3 bg-emerald-600 text-white rounded-xl font-medium disabled:opacity-50 hover:bg-emerald-700 transition-colors"
                @click="fingerAdd.add(addFingerTarget.id)"
              >
                {{ fingerAdd.adding.value ? (fingerAdd.notice.value ?? '指を置いてください…') : 'この端末の指を足す' }}
              </button>
              <p v-if="fingerAdd.added.value" data-testid="vein-add-device-done" class="mt-2 text-emerald-700">この端末の指を足しました。「指静脈で本人確認」で入ってください</p>
            </template>
            <p v-else data-testid="vein-add-device-unavailable" class="mt-1">NFC だけでは入れません。指静脈の機体 (Vein Station / Vein Base) をつなぐか、顔認証で入ってください。</p>
            <p v-if="fingerAdd.error.value" data-testid="vein-add-device-error" class="mt-2 text-red-600">{{ fingerAdd.error.value }}</p>
            <!-- 指静脈の代わりに顔認証で入る (Refs ippoan/alc-app#975) -->
            <button
              data-testid="manager-face-start"
              :disabled="fingerAdd.adding.value || isFaceSyncing"
              class="mt-3 w-full px-4 py-3 bg-white border border-blue-600 text-blue-700 rounded-xl font-medium disabled:opacity-50 hover:bg-blue-50 transition-colors"
              @click="onManagerFaceClick(addFingerTarget)"
            >
              顔認証でやる
            </button>
            <button class="mt-3 underline text-xs text-blue-700" @click="addFingerTarget = null; fingerAdd.reset()">閉じる</button>
          </div>
          <div v-if="!useManualInput">
            <NfcStatus @read="onNfcRead" />
            <button
              v-if="allowManualInput"
              class="w-full mt-4 text-sm text-gray-500 hover:text-gray-700 underline"
              @click="useManualInput = true"
            >
              手動でIDを入力する
            </button>
          </div>
          <div v-else>
            <p class="text-sm text-gray-500 mb-4">社員番号を入力してください</p>
            <input
              v-model="manualIdInput"
              type="text"
              placeholder="社員番号 (例: 001)"
              class="w-full px-4 py-3 border border-gray-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
              @keyup.enter="onManualSubmit"
            >
            <p v-if="manualError" class="mt-2 text-sm text-red-600">{{ manualError }}</p>
            <button
              :disabled="!manualIdInput.trim() || isSubmitting"
              class="w-full mt-4 px-6 py-3 bg-blue-600 text-white rounded-xl font-medium disabled:opacity-50 hover:bg-blue-700 transition-colors"
              @click="onManualSubmit"
            >
              {{ isSubmitting ? '確認中...' : '次へ' }}
            </button>
            <button
              class="w-full mt-2 text-sm text-gray-500 hover:text-gray-700 underline"
              @click="useManualInput = false"
            >
              NFC で読み取る
            </button>
          </div>

          <!-- LINE WORKS ログイン (運行管理者の入口だけ)。結び付いた社員が運行管理者なら通す -->
          <div v-if="requiredRole === 'manager'" data-testid="lineworks-login" class="mt-4 pt-4 border-t border-gray-100">
            <p class="text-xs text-gray-400 mb-2">LINE WORKS でログイン</p>
            <p v-if="isCheckingLineworks" class="text-sm text-gray-500">確認中...</p>
            <div v-else class="flex gap-2">
              <input
                v-model="lwAddress"
                data-testid="lineworks-address"
                type="text"
                placeholder="ドメインまたはメール"
                class="flex-1 border rounded px-3 py-2 text-sm"
                @keyup.enter="loginWithLineworks"
              >
              <button
                data-testid="lineworks-login-button"
                class="px-4 py-2 bg-green-600 text-white rounded-xl font-medium hover:bg-green-700 transition-colors disabled:opacity-50"
                :disabled="!lwAddress.trim()"
                @click="loginWithLineworks"
              >
                ログイン
              </button>
            </div>
          </div>

          <!-- 開発者の Google ログインだけ (端末は問わない): 社員を特定せずに運行管理者の画面へ入る (Refs ippoan/alc-app#983) -->
          <div v-if="canEnterAsDeveloper" class="mt-4 pt-4 border-t border-gray-100">
            <button
              data-testid="dev-manager-enter"
              class="w-full px-6 py-3 bg-amber-500 text-white rounded-xl font-medium hover:bg-amber-600 transition-colors"
              @click="enterAsDeveloper"
            >
              開発者として運行管理者の画面に入る
            </button>
          </div>

          <!-- 指静脈 (Vein Station / Vein Base が繋がっている端末だけ)。特定できたら顔認証を挟まず通す -->
          <div v-if="vein.ready.value" class="mt-4 pt-4 border-t border-gray-100">
            <button
              data-testid="vein-identify"
              :disabled="vein.busy.value || isSubmitting"
              class="w-full px-6 py-3 bg-emerald-600 text-white rounded-xl font-medium disabled:opacity-50 hover:bg-emerald-700 transition-colors"
              @click="vein.identify()"
            >
              {{ vein.busy.value ? (vein.again.value ? 'もう一度置いてください…' : '指を置いてください…') : '指静脈で本人確認' }}
            </button>
            <p v-if="vein.error.value" data-testid="vein-error" class="mt-2 text-sm text-red-600">{{ vein.error.value }}</p>
          </div>
        </div>

        <!-- Step 2: 顔認証 -->
        <div v-else-if="step === 'face_auth'">
          <p class="text-sm text-gray-500 mb-4">{{ employeeName }}</p>
          <FaceAuth
            :employee-id="employeeId"
            mode="verify"
            :log-context="requiredRole === 'manager' ? { screen: 'manager', scope: 'manager-device' } : { screen: 'admin' }"
            @result="onFaceAuthResult"
            @cancel="step = 'nfc'"
          />
          <button
            v-if="canUseFingerprint"
            class="w-full mt-4 px-4 py-3 bg-indigo-600 text-white rounded-xl font-medium hover:bg-indigo-700 transition-colors flex items-center justify-center gap-2"
            @click="requestFingerprint"
          >
            <svg xmlns="http://www.w3.org/2000/svg" class="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 11c0-1.1.9-2 2-2s2 .9 2 2v3c0 1.66-1.34 3-3 3"/><path d="M8 15V11c0-2.21 1.79-4 4-4s4 1.79 4 4"/><path d="M2 11c0-5.52 4.48-10 10-10s10 4.48 10 10v3c0 3.31-2.69 6-6 6"/><path d="M12 11v4c0 .55-.45 1-1 1"/><path d="M6 11c0-3.31 2.69-6 6-6s6 2.69 6 6v2"/></svg>
            指紋認証で本人確認
          </button>
          <button
            class="w-full mt-4 text-sm text-gray-500 hover:text-gray-700 underline"
            @click="step = 'nfc'"
          >
            {{ requiredRole === 'manager' ? '指静脈に戻る' : '戻る' }}
          </button>
        </div>

        <!-- Google ログインリンク (admin のみ表示: manager では顔認証バイパス防止) -->
        <div v-if="requiredRole === 'admin'" class="mt-6 pt-4 border-t border-gray-200 text-center">
          <NuxtLink to="/login" class="text-blue-600 hover:underline text-sm">
            Google アカウントでログイン
          </NuxtLink>
        </div>
      </div>
    </div>
  </div>
</template>
