<script setup lang="ts">
/**
 * 点呼の企業設定 (予定超過の分数・体温・血圧が平時の範囲外のときの動き・③ 中止のときの理由と代替措置)。
 * 「予定管理」タブ (TenkoScheduleManager) と運行管理者の「点呼」タブの設定マーク (ManagerDashboard) の両方から出す。
 * Refs yhonda-ohishi-alc/alc-app#676
 */
import type { VitalsOutOfRangeAction, TenkoSettings } from '~/types'
import { getTenkoSettings, updateTenkoSettings, apiErrorMessage } from '~/utils/api'
import { vitalsActionOf } from '~/utils/vitals-action'
import { VITALS_CANCEL_REASON_DEFAULT, VITALS_CANCEL_ALTERNATIVE_DEFAULT } from '~/utils/vitals-cancel-texts'

const { load: reloadManagerVitalsAction } = useManagerVitalsAction()

// 予定超過の分数 (テナントの設定)
// 「開発用の記録」を選んでいても予定と違ってこの設定は本番と開発用で共通 (席の鍵で本番に書く。Refs ippoan/alc-app#983)
const { devAxis } = useAdminDevAxis()
const OVERDUE_MIN = 1
const OVERDUE_MAX = 1440
const overdueMinutes = ref<number | string>(60)
const overdueError = ref<string | null>(null)
const overdueSaved = ref(false)
const isSavingOverdue = ref(false)
// 体温・血圧が平時の範囲外のときの動き (企業オプション 3 択。Refs yhonda-ohishi-alc/alc-app#676)。
// 応答に欄が無い (サーバーが未対応) ときは ① 中断 (既定) として出す
const vitalsAction = ref<VitalsOutOfRangeAction>('interrupt')
const VITALS_ACTION_OPTIONS: { value: VitalsOutOfRangeAction, label: string, note: string }[] = [
  { value: 'interrupt', label: '中断する', note: 'キオスクで「遠隔点呼へ移行」か「中断」を選びます。中断ボタンも出します' },
  { value: 'auto_remote', label: '自動で遠隔点呼に切り替える', note: '中断ボタンは出しません' },
  { value: 'cancel', label: '中止する', note: '選ばせずに中断で終えます。再開はしません (中断ボタンも出しません)' },
]
// ③ 中止で自動で中断で終えるときに記録する理由・代替措置 (国交省の自動点呼機器認定要領 二十 タ)。
// 空ならサーバーが既定文を入れる (プレースホルダで見せる)。③ を選んでいるときだけ出す
const vitalsCancelReason = ref('')
const vitalsCancelAlternative = ref('')
function applyVitalsCancelTexts(settings: TenkoSettings) {
  vitalsCancelReason.value = settings.vitals_cancel_reason ?? ''
  vitalsCancelAlternative.value = settings.vitals_cancel_alternative_measure ?? ''
}

// 業務後の予定を業務前と一緒に作るときの初期値 (Refs yhonda-ohishi-alc/alc-app#676)。
// 応答に欄が無い・null なら「通知する」・8 時間後。時刻は画面では時間で入れ、分で送る (1〜1440 分)
const postOverdueNotify = ref(true)
const POST_OFFSET_DEFAULT_MINUTES = 480
const postOffsetHours = ref<number | string>(POST_OFFSET_DEFAULT_MINUTES / 60)
function applyPostOperationDefaults(settings: TenkoSettings) {
  postOverdueNotify.value = settings.post_operation_overdue_notify ?? true
  postOffsetHours.value = (settings.post_operation_offset_minutes ?? POST_OFFSET_DEFAULT_MINUTES) / 60
}
const postOffsetMinutes = computed(() => Math.round(Number(postOffsetHours.value) * 60))
const postOffsetValid = computed(() =>
  postOffsetHours.value !== '' && postOffsetMinutes.value >= OVERDUE_MIN && postOffsetMinutes.value <= OVERDUE_MAX)

const overdueValid = computed(() => {
  const n = Number(overdueMinutes.value)
  return overdueMinutes.value !== '' && Number.isInteger(n) && n >= OVERDUE_MIN && n <= OVERDUE_MAX
})

async function loadSettings() {
  try {
    const settings = await getTenkoSettings()
    overdueMinutes.value = settings.overdue_minutes
    vitalsAction.value = vitalsActionOf(settings)
    applyVitalsCancelTexts(settings)
    applyPostOperationDefaults(settings)
  } catch (e) {
    overdueError.value = e instanceof Error ? e.message : '設定の取得エラー'
  }
}

async function saveOverdue() {
  if (!overdueValid.value) {
    overdueError.value = `${OVERDUE_MIN} 〜 ${OVERDUE_MAX} の整数で入力してください`
    return
  }
  if (!postOffsetValid.value) {
    overdueError.value = '業務後の予定の時刻は 24 時間以内 (1 分以上) で入力してください'
    return
  }
  isSavingOverdue.value = true
  overdueError.value = null
  overdueSaved.value = false
  try {
    const body: TenkoSettings = {
      overdue_minutes: Number(overdueMinutes.value),
      vitals_out_of_range_action: vitalsAction.value,
      post_operation_overdue_notify: postOverdueNotify.value,
      post_operation_offset_minutes: postOffsetMinutes.value,
    }
    // 2 欄は ③ 中止で欄を出しているときだけ送る。空は空文字で送る (サーバーは "" で既定文へ戻し、
    // null・省略は今の値のまま)。欄を出していないときは送らない (今の値のまま)
    if (vitalsAction.value === 'cancel') {
      body.vitals_cancel_reason = vitalsCancelReason.value.trim()
      body.vitals_cancel_alternative_measure = vitalsCancelAlternative.value.trim()
    }
    const saved = await updateTenkoSettings(body)
    overdueMinutes.value = saved.overdue_minutes
    vitalsAction.value = vitalsActionOf(saved)
    applyVitalsCancelTexts(saved)
    applyPostOperationDefaults(saved)
    overdueSaved.value = true
    // 点呼タブの中断・再開ボタンの出し方 (useState で 1 回だけ読んだ値) を保存した値に合わせて読み直す
    void reloadManagerVitalsAction()
  } catch (e) {
    overdueError.value = apiErrorMessage(e) ?? (e instanceof Error ? e.message : '設定の保存エラー')
  } finally {
    isSavingOverdue.value = false
  }
}

onMounted(() => { loadSettings() })
</script>

<template>
  <div class="bg-white rounded-xl p-4 shadow-sm mb-4" data-testid="overdue-settings">
    <h3 class="text-sm font-medium text-gray-700 mb-1">予定超過の分数</h3>
    <p class="text-xs text-gray-500 mb-2">予定の時刻からこの分数を過ぎても点呼が完了していないと、予定超過として通知します (1 〜 1440 分)。</p>
    <p v-if="devAxis" class="text-xs font-bold text-sky-800 mb-2" data-testid="overdue-shared-note">この設定は本番と開発用で共通です (変更は両方に効きます)</p>
    <div class="flex items-center gap-2">
      <input
        v-model="overdueMinutes"
        type="number"
        :min="OVERDUE_MIN"
        :max="OVERDUE_MAX"
        step="1"
        data-testid="overdue-minutes"
        class="w-24 px-2 py-1.5 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
        @input="overdueSaved = false"
      >
      <span class="text-sm text-gray-600">分</span>
      <button
        :disabled="isSavingOverdue || !overdueValid || !postOffsetValid"
        data-testid="overdue-save"
        class="px-3 py-1.5 bg-blue-600 text-white rounded-lg text-sm hover:bg-blue-700 transition-colors disabled:opacity-50"
        @click="saveOverdue"
      >{{ isSavingOverdue ? '保存中...' : '保存' }}</button>
      <span v-if="overdueSaved" class="text-xs text-green-700" data-testid="overdue-saved">保存しました</span>
    </div>
    <fieldset class="mt-3 text-sm text-gray-700">
      <legend class="mb-1">体温・血圧が平時の範囲外のとき</legend>
      <label v-for="opt in VITALS_ACTION_OPTIONS" :key="opt.value" class="flex items-start gap-2 mt-1">
        <input
          v-model="vitalsAction"
          type="radio"
          name="vitals-out-of-range-action"
          :value="opt.value"
          :data-testid="`vitals-action-${opt.value}`"
          class="mt-0.5"
          @change="overdueSaved = false"
        >
        <span>
          {{ opt.label }}
          <span class="block text-xs text-gray-500">{{ opt.note }}</span>
        </span>
      </label>
    </fieldset>
    <div v-if="vitalsAction === 'cancel'" class="mt-2 ml-6 space-y-2 text-sm text-gray-700" data-testid="vitals-cancel-texts">
      <p class="text-xs text-gray-500">中止で終えた点呼に記録します。空なら既定の文を使います。</p>
      <label class="block">
        中止のときの理由
        <input
          v-model="vitalsCancelReason"
          type="text"
          :placeholder="VITALS_CANCEL_REASON_DEFAULT"
          data-testid="vitals-cancel-reason"
          class="mt-1 w-full px-2 py-1.5 border border-gray-300 rounded-lg text-sm"
          @input="overdueSaved = false"
        >
      </label>
      <label class="block">
        中止のときの代替措置
        <input
          v-model="vitalsCancelAlternative"
          type="text"
          :placeholder="VITALS_CANCEL_ALTERNATIVE_DEFAULT"
          data-testid="vitals-cancel-alternative"
          class="mt-1 w-full px-2 py-1.5 border border-gray-300 rounded-lg text-sm"
          @input="overdueSaved = false"
        >
      </label>
    </div>
    <fieldset class="mt-3 text-sm text-gray-700" data-testid="post-operation-defaults">
      <legend class="mb-1">業務前の予定と一緒に作る業務後の予定</legend>
      <label class="flex items-center gap-2 mt-1">
        <input
          v-model="postOverdueNotify"
          type="checkbox"
          data-testid="post-overdue-notify"
          @change="overdueSaved = false"
        >
        業務後の予定超過を通知する
      </label>
      <label class="flex items-center gap-2 mt-1">
        業務後の予定の時刻: 業務前の
        <input
          v-model="postOffsetHours"
          type="number"
          min="0.5"
          max="24"
          step="0.5"
          data-testid="post-offset-hours"
          class="w-20 px-2 py-1.5 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          @input="overdueSaved = false"
        >
        時間後
      </label>
      <p class="text-xs text-gray-500 mt-1">予定を作るときの初期値です。予定ごとに変えられます。</p>
    </fieldset>
    <p v-if="overdueError" class="text-red-600 text-xs mt-2" data-testid="overdue-error">{{ overdueError }}</p>
  </div>
</template>
