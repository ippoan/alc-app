<script setup lang="ts">
import type { TenkoSchedule, TenkoSession, TenkoType } from '~/types'
import { tenkoTypeLabel } from '~/utils/tenko-type'
import { tenkoStatusLabel } from '~/utils/tenko-status'
import { noPendingSchedule } from '~/utils/employee-lookup-messages'

withDefaults(defineProps<{
  schedules: TenkoSchedule[]
  employeeName: string
  /**
   * 中断し、運行管理者が再開したセッション (Refs ippoan/alc-app#343・yhonda-ohishi-alc/alc-app#676)。
   * 続きは中断した点呼に結ぶ新しい点呼で、中断した段から (アルコール測定済みでもよい)。
   * **既定は空 = 今までどおり** — 再開の導線を出す側 (`TenkoKiosk.vue`) が明示的に渡す。
   */
  resumableSessions?: TenkoSession[]
  /**
   * 中断したまま運行管理者の再開を待っている点呼 (Refs yhonda-ohishi-alc/alc-app#676)。押せない形で出す。
   * **既定は空 = 今までどおり**
   */
  interruptedSessions?: TenkoSession[]
  /** 開発用の端末。予定なしで業務前としても進め、予定なしでも自動点呼として始める (サーバーがその場で予定を作る) */
  devDevice?: boolean
}>(), {
  resumableSessions: () => [],
  interruptedSessions: () => [],
  devDevice: false,
})

const emit = defineEmits<{
  select: [schedule: TenkoSchedule]
  /** 止まっているセッションを続きから再開する (Refs ippoan/alc-app#343) */
  resume: [session: TenkoSession]
  /**
   * 予定を選ばずに進む (**開発用の端末だけ**。サーバーがその場で開発用の予定を作る)。本番の端末には導線が無い —
   * 予定が無ければ点呼は始めず案内を出す (以前の「予定なしで業務後として進む」は撤去。Refs yhonda-ohishi-alc/alc-app#676)
   */
  'no-schedule': [type: TenkoType]
}>()

/**
 * 「どこまで済んでいるか」を出す (Refs ippoan/alc-app#343)。
 * **「再開できます」だけで中身を見せない**のは、確認できていないことを確認済みのように
 * 見せるのと同じなので、種別・状態・開始時刻を必ず並べる。
 */
function resumeSummary(s: TenkoSession): string {
  return `${tenkoTypeLabel(s.tenko_type)} / ${tenkoStatusLabel(s.status)} / ${formatStartedAt(s.started_at)}`
}

/** 開始時刻。サーバが `started_at` を持たない行を「不明」と正直に出す */
function formatStartedAt(iso: string | null): string {
  if (!iso) return '開始時刻 不明'
  return `開始 ${formatScheduledAt(iso)}`
}

function formatScheduledAt(iso: string): string {
  const d = new Date(iso)
  return d.toLocaleString('ja-JP', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

</script>

<template>
  <div class="flex flex-col gap-3">
    <!--
      途中で止まった点呼の再開 (Refs ippoan/alc-app#343)。**予定より先に出す** —
      顔認証の直後にフロントがハングして作られたセッションが溜まっており (#340 / #341 で
      ハング自体は手当て済み)、拾い直す手段が現場に無かった。
      出すのは中断して運行管理者が再開した点呼だけ (呼び出し側が絞る。Refs yhonda-ohishi-alc/alc-app#676)。
      押すと指静脈の本人確認の段へ進み、通ってから中断した点呼に結ぶ新しい点呼で、中断した段から続ける。
    -->
    <template v-if="resumableSessions.length > 0">
      <p class="text-sm text-gray-500">{{ employeeName }} さんの途中で止まっている点呼</p>
      <button
        v-for="s in resumableSessions"
        :key="s.id"
        data-testid="resume-session"
        class="w-full text-left p-4 rounded-xl border border-blue-300 bg-blue-50 hover:border-blue-500 hover:bg-blue-100 transition-colors"
        @click="emit('resume', s)"
      >
        <div class="flex items-center justify-between">
          <span class="px-2 py-0.5 rounded text-xs font-bold bg-blue-100 text-blue-700">
            続きから再開
          </span>
          <span class="text-sm text-gray-500">{{ resumeSummary(s) }}</span>
        </div>
        <p class="mt-2 text-xs text-gray-500">
          運行管理者が再開しました。指静脈で本人確認をしてから、中断したところから続きを実施します。
        </p>
      </button>
    </template>

    <!--
      中断したまま運行管理者の再開を待っている点呼 (Refs yhonda-ohishi-alc/alc-app#676)。押せない形で出し、
      乗務員に「まだ続けられない」と分かるようにする
    -->
    <template v-if="interruptedSessions.length > 0">
      <p class="text-sm text-gray-500">{{ employeeName }} さんの中断中の点呼</p>
      <div
        v-for="s in interruptedSessions"
        :key="s.id"
        data-testid="interrupted-session"
        aria-disabled="true"
        class="w-full text-left p-4 rounded-xl border border-gray-200 bg-gray-50 text-gray-400 cursor-not-allowed"
      >
        <div class="flex items-center justify-between">
          <span class="px-2 py-0.5 rounded text-xs font-bold bg-amber-100 text-amber-700">
            中断中 (運行管理者の再開待ち)
          </span>
          <span class="text-sm">{{ resumeSummary(s) }}</span>
        </div>
        <p class="mt-2 text-xs">
          運行管理者の再開を待っています。まだ続けられません。
        </p>
      </div>
    </template>

    <p class="text-sm text-gray-500">{{ employeeName }} さんの未実施予定</p>

    <button
      v-for="schedule in schedules"
      :key="schedule.id"
      class="w-full text-left p-4 rounded-xl border border-gray-200 hover:border-blue-400 hover:bg-blue-50 transition-colors"
      @click="emit('select', schedule)"
    >
      <div class="flex items-center justify-between">
        <span
          class="px-2 py-0.5 rounded text-xs font-bold"
          :class="schedule.tenko_type === 'pre_operation'
            ? 'bg-blue-100 text-blue-700'
            : 'bg-orange-100 text-orange-700'"
        >
          {{ tenkoTypeLabel(schedule.tenko_type) }}
        </span>
        <span class="text-sm text-gray-500">{{ formatScheduledAt(schedule.scheduled_at) }}</span>
      </div>
      <p class="mt-2 text-sm text-gray-700">
        運行管理者: {{ schedule.responsible_manager_name }}
      </p>
      <p v-if="schedule.instruction" class="mt-1 text-xs text-gray-400 truncate">
        指示: {{ schedule.instruction }}
      </p>
    </button>

    <p v-if="schedules.length === 0" class="text-center text-gray-400 py-4">
      {{ noPendingSchedule() }}
    </p>

    <!-- 開発用の端末だけ: 予定なしで業務前として進める (本番は予定が無ければ点呼を始めない) -->
    <button
      v-if="devDevice"
      data-testid="no-schedule-pre-operation"
      class="w-full text-left p-4 rounded-xl border border-dashed border-gray-300 hover:border-blue-400 hover:bg-blue-50 transition-colors text-sm text-gray-600"
      @click="emit('no-schedule', 'pre_operation')"
    >
      予定なしで業務前として進む (開発用)
    </button>
  </div>
</template>
