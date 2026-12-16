<script setup lang="ts">
/**
 * 点呼 1 件の中断・再開・取消 (運行管理者の操作)。点呼の一覧 (`TenkoSessionMonitor`) と
 * 点呼の表 (`HubMeasurementsViewer` の運行管理者の画面) の行に置く。
 *
 * 進行中は「中断・キャンセル」、中断中は「再開・中断で終了」(キャンセルは出さない)、終わった点呼 (完了・取消) は何も出さない。
 * 運行管理者が再開した中断は status が `interrupted` のまま (乗務員がキオスクで続けると新しい点呼 (子) になる) なので、
 * 「再開」の代わりに「再開済み (運行管理者: 氏名)」を出す (Refs yhonda-ohishi-alc/alc-app#676)。
 * 企業設定の「体温・血圧が平時の範囲外のときの動き」が ① 中断 以外なら「中断」を、③ 中止なら「再開」も出さない
 * (画面で隠すだけ。サーバーは今までどおり受け付ける。Refs yhonda-ohishi-alc/alc-app#676)。
 * 中断中で運行管理者が再開していなければ「中断で終了」も出す (再開せずに中断のまま終える。③ 中止でも出す)。
 * 「中断で終了」は入力欄を開き、「従事できないと判断した理由」「代替措置の内容」と氏名がそろうまで送れない
 * (国交省の自動点呼機器認定要領 二十 タ。サーバーも空なら 400)。2 欄は前回までの入力を候補 (`<datalist>`) に出す:
 * 欄を開いたときに中断の一覧 (`status=interrupted`) を 1 回だけ引き、終えた中断の理由・代替措置を新しい順に重複なしで各 20 件。
 * 理由の候補の先頭はその点呼の中断の判定結果 (不合格項目)。理由の欄に初期値は入れない (datalist は入力済みの文字で絞るため)。
 *
 * **氏名 (再開・中断で終了) の決め方** — 毎回確かめ直さなくてよいようにここに書く:
 * 運行管理者席はログインしていなくても「生体で確かめた運行管理者」(useManagerAuth の `verifiedManager`。
 * 入口 RoleAuthGate の `grantAccess` か、遠隔点呼の通話前の確認 `onManagerVein` で入る) が責任者。
 * 氏名はログイン名 → 確かめた運行管理者の順で取る。ログイン名は初期値で書き換えられる。確かめた運行管理者の名前は
 * 書き換えられない表示にする。確かめていない控え (Android に残った前回の id・端末の last_login) は使わず、
 * 席の鍵だけでも手入力にはしない。どちらも無ければ送れず「運行管理者の本人確認をしてください」と出す。
 * 終えた中断 (`interrupt_closed_at` がある。③ 中止の中断はサーバーが中断と同時に終える) は「中断で終了」
 * (氏名があれば「(運行管理者: 氏名)」を添える) だけを出す (Refs yhonda-ohishi-alc/alc-app#676)。
 * 送り方は `'tenko-monitor'` (運行管理者席の鍵でも通る口。auth-worker の許可表と対)。
 */
import type { CancelTenkoSession, TenkoSession } from '~/types'
import { interruptTenkoSession, resumeTenkoSession, cancelTenkoSession, closeInterruptedTenkoSession, listTenkoSessions, apiErrorMessage } from '~/utils/api'
import { isTenkoSessionFinished } from '~/utils/tenko-status'
import { failedItemLabels } from '~/utils/safety-judgment'

const props = defineProps<{
  sessionId: string
  status: string
  /** 点呼の再開・終了の欄 (再開の判断を行った運行管理者の氏名・キオスクで続けたときの本人確認の方法・中断を終えた運行管理者の氏名)。無ければ今まで通り */
  session?: Pick<TenkoSession, 'resumed_by_name' | 'resume_identity_method' | 'interrupt_closed_at' | 'interrupt_closed_by_name'>
    & Partial<Pick<TenkoSession, 'safety_judgment'>> | null
}>()
const emit = defineEmits<{ done: [], error: [message: string] }>()

const { user } = useAuth()
const { verifiedManager } = useManagerAuth()
const { showInterrupt, showResume } = useManagerVitalsAction()

const isActive = computed(() => !isTenkoSessionFinished(props.status))
/** 運行管理者が再開した中断 (`isManagerResumed` と同じ見方)。もう一度は再開できない (サーバーが 400 で断る) */
const resumedByName = computed(() => props.session?.resumed_by_name)
const managerResumed = computed(() => props.status === 'interrupted' && Boolean(resumedByName.value) && !props.session?.resume_identity_method)
/** 中断のまま終えた中断 (再開・終了・キャンセルはもう出さない)。氏名は無いことがある (③ 中止で自動で終えたとき) */
const closed = computed(() => Boolean(props.session?.interrupt_closed_at))
const closedByName = computed(() => props.session?.interrupt_closed_by_name)

/** 開いている入力欄 */
const mode = ref<'' | 'interrupt' | 'resume' | 'close' | 'cancel'>('')
const interruptReason = ref('')
const resumeReason = ref('')
const cancelReason = ref('')
const cancelAlternative = ref('')
const closeReason = ref('')
const closeAlternative = ref('')

/**
 * 責任者の氏名 (再開・中断で終了。決め方は冒頭の doc): ログイン名 → 生体で確かめた運行管理者。
 * ログイン名は欄の初期値 (`managerNameInput`、書き換えられる)、確かめた運行管理者は書き換えられない
 */
const loginName = computed(() => user.value?.name?.trim() ?? '')
const verifiedName = computed(() => verifiedManager.value?.name?.trim() ?? '')
/** 確かめた運行管理者の名前を書き換えられない表示で出す (ログイン名が無いとき) */
const nameFixed = computed(() => !loginName.value && Boolean(verifiedName.value))
/** 氏名を決められない (ログイン名も確かめた運行管理者も無い) — 送れない */
const needsManagerCheck = computed(() => !loginName.value && !verifiedName.value)
const managerNameInput = ref('')
const managerName = computed(() => loginName.value ? managerNameInput.value.trim() : verifiedName.value)

function startResume() {
  mode.value = 'resume'
  resumeReason.value = ''
  managerNameInput.value = loginName.value
}

/** 候補の件数 (各欄) */
const CLOSE_OPTIONS_SIZE = 20
const closeReasonHistory = ref<string[]>([])
const closeAlternativeHistory = ref<string[]>([])
/** その点呼の中断の判定結果 (理由の候補の先頭)。判定が無い・不合格項目が無ければ出さない */
const judgmentReason = computed(() => {
  const items = failedItemLabels(props.session?.safety_judgment)
  return items.length > 0 ? `${items.join('・')}が許容外` : ''
})
const closeReasonOptions = computed(() =>
  [...new Set([judgmentReason.value, ...closeReasonHistory.value].filter(Boolean))])

function uniqueTexts(values: (string | null | undefined)[]): string[] {
  return [...new Set(values.map(v => v?.trim()).filter((t): t is string => !!t))].slice(0, CLOSE_OPTIONS_SIZE)
}

/** 前回までの入力 = 終えた中断 (`interrupt_close_reason` がある) の理由・代替措置。取れなければ候補なしで入力だけ */
async function loadCloseOptions() {
  try {
    const { sessions } = await listTenkoSessions({ status: 'interrupted', per_page: 100 }, 'tenko-monitor')
    const done = sessions
      .filter(s => s.interrupt_close_reason?.trim())
      .sort((a, b) => (b.interrupt_closed_at ?? '').localeCompare(a.interrupt_closed_at ?? ''))
    closeReasonHistory.value = uniqueTexts(done.map(s => s.interrupt_close_reason))
    closeAlternativeHistory.value = uniqueTexts(done.map(s => s.alternative_measure))
  }
  catch {
    closeReasonHistory.value = []
    closeAlternativeHistory.value = []
  }
}

/** 「中断で終了」の欄を開く。候補はここで 1 回だけ引く (行ごとに描画されるので onMounted では読まない) */
function startClose() {
  mode.value = 'close'
  closeReason.value = ''
  closeAlternative.value = ''
  managerNameInput.value = loginName.value
  loadCloseOptions()
}

const canClose = computed(() => Boolean(closeReason.value.trim() && closeAlternative.value.trim() && managerName.value))

function startCancel() {
  mode.value = 'cancel'
  cancelReason.value = ''
  cancelAlternative.value = ''
}

/**
 * 押した結果をその行に出す (一覧の上の表示は下へ送った行から見えないため)。
 * 失敗は赤で残し、成功は緑で数秒だけ出す。一覧を読み直しても行は点呼の id で保たれるので消えない
 */
const DONE_SHOW_MS = 4000
const errorMessage = ref('')
const doneMessage = ref('')
let doneTimer: ReturnType<typeof setTimeout> | undefined

function clearDone() {
  clearTimeout(doneTimer)
  doneMessage.value = ''
}

watch(mode, () => { errorMessage.value = '' })
onBeforeUnmount(() => clearTimeout(doneTimer))

async function run(send: () => Promise<unknown>, fallback: string, doneText: string) {
  errorMessage.value = ''
  clearDone()
  try {
    await send()
    mode.value = ''
    doneMessage.value = doneText
    doneTimer = setTimeout(clearDone, DONE_SHOW_MS)
    emit('done')
  } catch (e) {
    const message = apiErrorMessage(e) ?? (e instanceof Error ? e.message : fallback)
    errorMessage.value = message
    emit('error', message)
  }
}

function handleInterrupt() {
  return run(async () => {
    await interruptTenkoSession(props.sessionId, { reason: interruptReason.value || undefined }, 'tenko-monitor')
    interruptReason.value = ''
  }, '中断エラー', '中断しました')
}

function handleResume() {
  if (!resumeReason.value.trim() || !managerName.value) return
  return run(() => resumeTenkoSession(props.sessionId, {
    reason: resumeReason.value.trim(),
    resumed_by_name: managerName.value,
  }, 'tenko-monitor'), '再開エラー', '再開しました')
}

/** 「中断で終了」を送る (理由・代替措置・氏名の 3 つ。そろうまでボタンは押せない) */
function handleClose() {
  return run(() => closeInterruptedTenkoSession(props.sessionId, {
    reason: closeReason.value.trim(),
    alternative_measure: closeAlternative.value.trim(),
    closed_by_name: managerName.value,
  }, 'tenko-monitor'), '中断の終了エラー', '中断で終了しました')
}

function handleCancel() {
  const body: CancelTenkoSession = { reason: cancelReason.value || '' }
  const alt = cancelAlternative.value.trim()
  if (alt) body.alternative_measure = alt
  return run(() => cancelTenkoSession(props.sessionId, body, 'tenko-monitor'), 'キャンセルエラー', '取り消しました')
}
</script>

<template>
  <div v-if="isActive || status === 'interrupted'" class="flex items-center gap-1" data-testid="tenko-session-actions" @click.stop>
    <template v-if="mode === 'interrupt'">
      <input v-model="interruptReason" type="text" placeholder="理由 (任意)" class="px-2 py-1 border border-gray-300 rounded text-xs w-24">
      <button class="px-2 py-1 bg-orange-600 text-white rounded text-xs" @click="handleInterrupt">中断</button>
      <button class="px-2 py-1 bg-gray-200 text-gray-700 rounded text-xs" @click="mode = ''">取消</button>
    </template>
    <template v-else-if="mode === 'resume'">
      <input v-model="resumeReason" type="text" placeholder="再開理由" class="px-2 py-1 border border-gray-300 rounded text-xs w-24">
      <input v-if="loginName" v-model="managerNameInput" type="text" placeholder="再開の判断を行った運行管理者の氏名" data-testid="resume-by-name" class="px-2 py-1 border border-gray-300 rounded text-xs w-40">
      <span v-else-if="nameFixed" class="px-2 py-1 text-gray-700 text-xs" data-testid="resume-by-name-fixed">運行管理者: {{ verifiedName }}</span>
      <span v-else class="px-2 py-1 text-red-600 text-xs" data-testid="resume-needs-manager">運行管理者の本人確認をしてください</span>
      <button :disabled="!resumeReason.trim() || !managerName" data-testid="resume-submit" class="px-2 py-1 bg-green-600 text-white rounded text-xs disabled:opacity-50" @click="handleResume">再開</button>
      <button class="px-2 py-1 bg-gray-200 text-gray-700 rounded text-xs" @click="mode = ''">取消</button>
    </template>
    <template v-else-if="mode === 'close'">
      <input v-model="closeReason" type="text" placeholder="従事できないと判断した理由" :list="`close-reason-options-${sessionId}`" data-testid="close-reason" class="px-2 py-1 border border-gray-300 rounded text-xs w-40">
      <datalist :id="`close-reason-options-${sessionId}`" data-testid="close-reason-options">
        <option v-for="o in closeReasonOptions" :key="o" :value="o" />
      </datalist>
      <input v-model="closeAlternative" type="text" placeholder="代替措置の内容" :list="`close-alternative-options-${sessionId}`" data-testid="close-alternative" class="px-2 py-1 border border-gray-300 rounded text-xs w-40">
      <datalist :id="`close-alternative-options-${sessionId}`" data-testid="close-alternative-options">
        <option v-for="o in closeAlternativeHistory" :key="o" :value="o" />
      </datalist>
      <input v-if="loginName" v-model="managerNameInput" type="text" placeholder="判断した運行管理者の氏名" data-testid="close-by-name" class="px-2 py-1 border border-gray-300 rounded text-xs w-32">
      <span v-else-if="nameFixed" class="px-2 py-1 text-gray-700 text-xs" data-testid="close-by-name-fixed">運行管理者: {{ verifiedName }}</span>
      <span v-else class="px-2 py-1 text-red-600 text-xs" data-testid="close-needs-manager">運行管理者の本人確認をしてください</span>
      <button :disabled="!canClose" data-testid="close-submit" class="px-2 py-1 bg-gray-700 text-white rounded text-xs disabled:opacity-50" @click="handleClose">中断で終了する</button>
      <button class="px-2 py-1 bg-gray-200 text-gray-700 rounded text-xs" data-testid="close-dismiss" @click="mode = ''">取消</button>
    </template>
    <template v-else-if="mode === 'cancel'">
      <input v-model="cancelReason" type="text" placeholder="理由 (任意)" class="px-2 py-1 border border-gray-300 rounded text-xs w-24">
      <textarea v-model="cancelAlternative" rows="1" placeholder="代替措置の内容 (任意)" data-testid="cancel-alternative" class="px-2 py-1 border border-gray-300 rounded text-xs w-36" />
      <button class="px-2 py-1 bg-red-600 text-white rounded text-xs" @click="handleCancel">確定</button>
      <button class="px-2 py-1 bg-gray-200 text-gray-700 rounded text-xs" @click="mode = ''">取消</button>
    </template>
    <template v-else>
      <template v-if="isActive">
        <button v-if="showInterrupt" data-testid="tenko-session-interrupt" class="px-2 py-1 text-orange-600 hover:bg-orange-50 rounded text-xs" @click="mode = 'interrupt'">中断</button>
      </template>
      <span v-else-if="closed" class="px-2 py-1 text-gray-700 text-xs" data-testid="tenko-session-closed">中断で終了<template v-if="closedByName"> (運行管理者: {{ closedByName }})</template></span>
      <span v-else-if="managerResumed" class="px-2 py-1 text-green-700 text-xs" data-testid="tenko-session-resumed">再開済み (運行管理者: {{ resumedByName }})</span>
      <template v-else>
        <button v-if="showResume" data-testid="tenko-session-resume" class="px-2 py-1 text-green-600 hover:bg-green-50 rounded text-xs" @click="startResume">再開</button>
        <button data-testid="tenko-session-close" class="px-2 py-1 text-gray-700 hover:bg-gray-100 rounded text-xs" @click="startClose">中断で終了</button>
      </template>
      <button v-if="isActive" data-testid="tenko-session-cancel" class="px-2 py-1 text-red-600 hover:bg-red-50 rounded text-xs" @click="startCancel">キャンセル</button>
    </template>
    <span v-if="errorMessage" class="text-red-600 text-xs" data-testid="tenko-action-error">{{ errorMessage }}</span>
    <span v-if="doneMessage" class="text-green-600 text-xs" data-testid="tenko-action-done">{{ doneMessage }}</span>
  </div>
  <!-- 取り消すと終わった点呼になりボタンは消えるが、結果はしばらく出す -->
  <span v-else-if="doneMessage" class="text-green-600 text-xs" data-testid="tenko-action-done">{{ doneMessage }}</span>
  <span v-else class="text-gray-400 text-xs">-</span>
</template>
