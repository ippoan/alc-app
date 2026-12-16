<script setup lang="ts">
/**
 * 点呼 1 件の中断・再開・取消 (運行管理者の操作)。点呼の一覧 (`TenkoSessionMonitor`) と
 * 点呼の表 (`HubMeasurementsViewer` の運行管理者の画面) の行に置く。
 *
 * 出し分けは点呼の段階 (`tenkoPhase`) で決める。進行中は「中断・キャンセル」、判定待ちは「キャンセル」だけ
 * (サーバーは判定待ちの中断を 400 で断る。`isTenkoPhaseInterruptible`)、中断中は「再開・中断で終了」
 * (キャンセルは出さない。サーバーも中断の取消は 409 で断る)、終わった点呼 (完了・取消) は何も出さない。
 * 子の点呼で続けた親 (段階 `continued`) は「再開して続けた」だけを出す。
 * 運行管理者が再開した中断は status が `interrupted` のまま (乗務員がキオスクで続けると新しい点呼 (子) になる) なので、
 * 「再開」の代わりに「再開済み (運行管理者: 氏名)」を出す (Refs yhonda-ohishi-alc/alc-app#676)。
 * 企業設定の「体温・血圧が平時の範囲外のときの動き」が ① 中断 以外なら「中断」を、③ 中止なら「再開」も出さない
 * (画面で隠すだけ。サーバーは今までどおり受け付ける。Refs yhonda-ohishi-alc/alc-app#676)。
 * 中断中で運行管理者が再開していなければ「中断で終了」も出す (再開せずに中断のまま終える。③ 中止でも出す)。
 * 「中断で終了」は入力欄を開き、「従事できないと判断した理由」「代替措置の内容」と氏名がそろうまで送れない
 * (国交省の自動点呼機器認定要領 二十 タ。サーバーも空なら 400)。2 欄は前回までの入力を候補 (`<datalist>`) に出す:
 * 欄を開いたときに中断の一覧 (`status=interrupted`) と企業設定 (`getTenkoSettings`) を 1 回だけ引き、
 * 理由 = [その点呼の中断の判定結果 (不合格項目)、企業設定 ③ 中止の理由、終えた中断の理由…]、
 * 代替措置 = [企業設定 ③ 中止の代替措置、終えた中断の代替措置…] を重複なしで出す (前回までの入力は新しい順に各 20 件)。
 * ③ 中止の文は企業設定が ③ かどうかに関係なくいつも入れる (設定の文が空・読めなければ既定文)。
 * 理由の欄に初期値は入れない (datalist は入力済みの文字で絞るため)。
 *
 * 氏名 (再開・中断で終了) の決め方は `useResponsibleManagerName` の doc (書き換えられない表示。手入力はさせない)。
 * 終えた中断 (`interrupt_closed_at` がある。③ 中止の中断はサーバーが中断と同時に終える) は「中断で終了」
 * (氏名があれば「(運行管理者: 氏名)」を添える) だけを出す (Refs yhonda-ohishi-alc/alc-app#676)。
 * 送り方は `'tenko-monitor'` (運行管理者席の鍵でも通る口。auth-worker の許可表と対)。
 */
import type { CancelTenkoSession, TenkoSession } from '~/types'
import { interruptTenkoSession, resumeTenkoSession, cancelTenkoSession, closeInterruptedTenkoSession, listTenkoSessions, getTenkoSettings, apiErrorMessage } from '~/utils/api'
import { vitalsCancelTexts } from '~/utils/vitals-cancel-texts'
import { tenkoPhase, tenkoPhaseLabel, isTenkoPhaseCancellable, isTenkoPhaseInterruptible, isTenkoInterruptPhase } from '~/utils/tenko-phase'
import { failedItemLabels } from '~/utils/safety-judgment'

const props = defineProps<{
  sessionId: string
  status: string
  /** 点呼の再開・終了の欄 (再開の判断を行った運行管理者の氏名・キオスクで続けたときの本人確認の方法・中断を終えた運行管理者の氏名)。無ければ今まで通り */
  session?: Pick<TenkoSession, 'resumed_by_name' | 'resume_identity_method' | 'interrupt_closed_at' | 'interrupt_closed_by_name'>
    & Partial<Pick<TenkoSession, 'safety_judgment' | 'child_session_id' | 'phase'>> | null
}>()
const emit = defineEmits<{ done: [], error: [message: string] }>()

const { name: managerName } = useResponsibleManagerName()
const { showInterrupt, showResume } = useManagerVitalsAction()

/** 点呼の段階 (サーバーの `phase`、古いサーバーは画面で計算) */
const phase = computed(() => tenkoPhase({ ...props.session, status: props.status }))
/** 取消せる点呼 (進行中・判定待ち) */
const isActive = computed(() => isTenkoPhaseCancellable(phase.value))
/** 中断できる点呼 (進行中だけ。判定待ちの中断はサーバーが 400 で断る)。「中断」ボタンと中断の入力欄はここでだけ出す */
const isInterruptible = computed(() => isTenkoPhaseInterruptible(phase.value))
/** 中断のどれか (中断中・再開済み・子で続けた・中断で終了) */
const isInterrupt = computed(() => isTenkoInterruptPhase(phase.value))
/** 運行管理者が再開した中断。もう一度は再開できない (サーバーが 400 で断る) */
const resumedByName = computed(() => props.session?.resumed_by_name)
const managerResumed = computed(() => phase.value === 'resumed_waiting')
/** 子の点呼で続けた親 (続きは子の行で操作する) */
const continued = computed(() => phase.value === 'continued')
/** 中断のまま終えた中断 (再開・終了・キャンセルはもう出さない)。氏名は無いことがある (③ 中止で自動で終えたとき) */
const closed = computed(() => phase.value === 'interrupt_closed')
const closedByName = computed(() => props.session?.interrupt_closed_by_name)

/** 開いている入力欄 */
const mode = ref<'' | 'interrupt' | 'resume' | 'close' | 'cancel'>('')
const interruptReason = ref('')
const resumeReason = ref('')
const cancelReason = ref('')
const cancelAlternative = ref('')
const closeReason = ref('')
const closeAlternative = ref('')

function startResume() {
  mode.value = 'resume'
  resumeReason.value = ''
}

/** 候補の件数 (各欄) */
const CLOSE_OPTIONS_SIZE = 20
const closeReasonHistory = ref<string[]>([])
const closeAlternativeHistory = ref<string[]>([])
/** 企業設定 ③ 中止の理由・代替措置 (読む前・読めなければ既定文) */
const cancelTexts = ref(vitalsCancelTexts())
/** その点呼の中断の判定結果 (理由の候補の先頭)。判定が無い・不合格項目が無ければ出さない */
const judgmentReason = computed(() => {
  const items = failedItemLabels(props.session?.safety_judgment)
  return items.length > 0 ? `${items.join('・')}が許容外` : ''
})
const closeReasonOptions = computed(() =>
  [...new Set([judgmentReason.value, cancelTexts.value.reason, ...closeReasonHistory.value].filter(Boolean))])
const closeAlternativeOptions = computed(() =>
  [...new Set([cancelTexts.value.alternative, ...closeAlternativeHistory.value])])

function uniqueTexts(values: (string | null | undefined)[]): string[] {
  return [...new Set(values.map(v => v?.trim()).filter((t): t is string => !!t))].slice(0, CLOSE_OPTIONS_SIZE)
}

/** 企業設定 ③ 中止の理由・代替措置。読めなければ既定文だけ (送れることは変えない) */
async function loadCancelTexts() {
  try {
    cancelTexts.value = vitalsCancelTexts(await getTenkoSettings())
  }
  catch {
    cancelTexts.value = vitalsCancelTexts()
  }
}

/** 前回までの入力 = 終えた中断 (`interrupt_close_reason` がある) の理由・代替措置。取れなければ候補なしで入力だけ */
async function loadCloseHistory() {
  try {
    // 中断で終了したものだけを引く (`phase`。終わっていない中断・続けた親で 100 件が埋まらないように)。
    // 古いサーバーは phase を無視するが、終えた理由 (`interrupt_close_reason`) は中断で終了したときだけ入るので画面の選り分けは同じ
    const { sessions } = await listTenkoSessions({ status: 'interrupted', phase: 'interrupt_closed', per_page: 100 }, 'tenko-monitor')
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
  loadCloseHistory()
  loadCancelTexts()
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
  <div v-if="isActive || isInterrupt" class="flex items-center gap-1" data-testid="tenko-session-actions" @click.stop>
    <!-- 中断の欄を開いたまま判定待ちに変わったら閉じる (押しても 400 になる) -->
    <template v-if="mode === 'interrupt' && isInterruptible">
      <input v-model="interruptReason" type="text" placeholder="理由 (任意)" class="px-2 py-1 border border-gray-300 rounded text-xs w-24">
      <button class="px-2 py-1 bg-orange-600 text-white rounded text-xs" @click="handleInterrupt">中断</button>
      <button class="px-2 py-1 bg-gray-200 text-gray-700 rounded text-xs" @click="mode = ''">取消</button>
    </template>
    <template v-else-if="mode === 'resume'">
      <input v-model="resumeReason" type="text" placeholder="再開理由" class="px-2 py-1 border border-gray-300 rounded text-xs w-24">
      <span v-if="managerName" class="px-2 py-1 text-gray-700 text-xs" data-testid="resume-by-name-fixed">運行管理者: {{ managerName }}</span>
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
        <option v-for="o in closeAlternativeOptions" :key="o" :value="o" />
      </datalist>
      <span v-if="managerName" class="px-2 py-1 text-gray-700 text-xs" data-testid="close-by-name-fixed">運行管理者: {{ managerName }}</span>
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
        <button v-if="showInterrupt && isInterruptible" data-testid="tenko-session-interrupt" class="px-2 py-1 text-orange-600 hover:bg-orange-50 rounded text-xs" @click="mode = 'interrupt'">中断</button>
      </template>
      <span v-else-if="closed" class="px-2 py-1 text-gray-700 text-xs" data-testid="tenko-session-closed">{{ tenkoPhaseLabel('interrupt_closed') }}<template v-if="closedByName"> (運行管理者: {{ closedByName }})</template></span>
      <span v-else-if="managerResumed" class="px-2 py-1 text-green-700 text-xs" data-testid="tenko-session-resumed">{{ tenkoPhaseLabel('resumed_waiting') }} (運行管理者: {{ resumedByName }})</span>
      <span v-else-if="continued" class="px-2 py-1 text-gray-700 text-xs" data-testid="tenko-session-continued">{{ tenkoPhaseLabel('continued') }}</span>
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
