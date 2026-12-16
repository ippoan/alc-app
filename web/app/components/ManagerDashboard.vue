<script setup lang="ts">
import type { DevAxisBanner } from '~/components/DevAxisToggle.vue'

type TabKey = 'employees' | 'license' | 'tenko' | 'remote_tenko' | 'screen_share' | 'schedules' | 'baselines' | 'failures' | 'carrying_items' | 'work_hours' | 'timecard' | 'devices' | 'cam_live' | 'cam_clips' | 'cam_idis' | 'consents' | 'auth_log' | 'it_guide' | 'alert_mail'

const props = defineProps<{
  initialTab?: string
  initialRoomId?: string | null
}>()

const tenkoDashboardSummaryRef = ref<{ refresh: () => void } | null>(null)
const tenkoMeasurementsViewerRef = ref<{ refresh: () => void } | null>(null)
const tenkoUnconfirmedInterruptsRef = ref<{ refresh: () => void } | null>(null)
// 点呼タブの設定マーク (⚙) で開閉する点呼の企業設定。開いたときだけ出す (= そのとき読む)。Refs #676
const showTenkoSettings = ref(false)

const tabs: { key: TabKey, label: string }[] = [
  { key: 'employees', label: '乗務員' },
  { key: 'license', label: '免許証' },
  { key: 'tenko', label: '点呼' },
  { key: 'remote_tenko', label: '遠隔点呼' },
  { key: 'screen_share', label: '画面共有' },
  { key: 'schedules', label: '予定管理' },
  { key: 'baselines', label: '健康基準' },
  { key: 'failures', label: '故障記録' },
  { key: 'carrying_items', label: '携行品' },
  { key: 'work_hours', label: '労働時間' },
  { key: 'timecard', label: 'タイムカード' },
  { key: 'devices', label: 'デバイス管理' },
  // 拠点カメラ (管理者の画面と同じ 2 タブ)。カメラの登録・切り出しは管理者の画面だけ
  { key: 'cam_live', label: 'カメラ一覧' },
  { key: 'cam_clips', label: '拠点カメラの録画' },
  // この PC の IDIS の録画機から MP4 を取り出す (拡張 alc-cam 0.5.9〜。保存先はこの PC)
  { key: 'cam_idis', label: '録画データの取り出し' },
  // 生体認証符号・体温・血圧の取扱いへの同意の記録 (第九号)。読めるのは管理者でログインしたときだけ
  { key: 'consents', label: '同意の記録' },
  // 指静脈と顔の照合・登録の履歴 (席の鍵で読む。管理者でログインしていればその鍵)
  { key: 'auth_log', label: '認証の履歴' },
  // 通知メールの宛先 (アルコール検知・点呼の異常・点呼通知の印。席の鍵で編集できる。管理者でログインしていればその鍵)
  { key: 'alert_mail', label: '通知メール' },
  // IT点呼 の手順書 (印刷用)。常に出す
  { key: 'it_guide', label: 'IT点呼 の手順' },
]

/** タブが変わったことを親へ知らせる。URL (`?role=manager&tab=`) への反映は index.vue が持つ (AdminDashboard と同じ形) */
const emit = defineEmits<{ 'update:tab': [TabKey] }>()

/** `?tab=` の値をタブに。未指定・知らない値は点呼に倒す */
function toTabKey(v: string | undefined): TabKey {
  return tabs.some(t => t.key === v) ? (v as TabKey) : 'tenko'
}

const activeTab = ref<TabKey>(toTabKey(props.initialTab))
watch(activeTab, tab => emit('update:tab', tab))
// 同じ画面のまま `?tab=` が変わったらそのタブへ切り替える
watch(() => props.initialTab, (tab) => {
  activeTab.value = toTabKey(tab)
})

// --- 「本番 / 開発用の記録」の切替 (システム管理者の画面と同じ部品・同じ状態。Refs ippoan/alc-app#983) ---
// 開発用のときはログインの鍵で送る要求 (`'tenko-monitor'` を含む) に X-Dev-Axis: 1 が付く (api.ts)。
// 状態が変わったらタブの中身を作り直す。開発用の席 (`isDevDevice('manager-device')`) では
// `'tenko-monitor'` の口は切替に関係なく開発用になる (席の鍵の claim で決まる)
const { devAxis } = useAdminDevAxis()

/**
 * 席の鍵 (`'manager-device'` の口) で送るタブ。切替に関係なく本番の記録を読み書きするので、
 * 開発用を選んでいても帯を「このタブは本番の記録です」にする (メールの宛先の編集は本番に書かれる)。
 * 予定管理は開発用のときログインの鍵で開発用の予定を読み書きするので入れない (api.ts の scheduleScope)
 */
const PROD_ONLY_TABS: readonly TabKey[] = ['employees', 'cam_live', 'cam_clips', 'auth_log', 'alert_mail']
/**
 * 開発用を選んでいるときの帯の種類。健康基準は本番と開発用で共通の表 (api.ts の健康基準の口は
 * X-Dev-Axis を付けない)、予定管理は開発用の予定を読み書きできる (api.ts の scheduleScope)
 */
const devAxisBanner = computed<DevAxisBanner>(() => {
  if (PROD_ONLY_TABS.includes(activeTab.value)) return 'prod-only'
  if (activeTab.value === 'baselines') return 'shared'
  if (activeTab.value === 'schedules') return 'schedules'
  return 'dev'
})
</script>

<template>
  <div class="flex flex-col flex-1 overflow-hidden">
    <div class="px-4 pt-4 flex justify-center">
      <div class="flex flex-wrap gap-1 bg-blue-100 rounded-lg p-1 w-fit">
        <button
          v-for="tab in tabs"
          :key="tab.key"
          class="px-4 py-2 rounded-md text-sm font-medium transition-colors"
          :class="activeTab === tab.key ? 'bg-white text-blue-800 shadow-sm' : 'text-blue-700 hover:text-blue-900'"
          @click="activeTab = tab.key"
        >
          {{ tab.label }}
        </button>
      </div>
    </div>

    <DevAxisToggle :banner="devAxisBanner" />

    <div :key="devAxis ? 'dev-axis' : 'prod'" class="flex-1 overflow-y-auto px-4 py-4">
      <div v-if="activeTab === 'employees'">
        <!-- 席の PC (管理者ログインなし) でも読めるよう席の鍵で読む。管理者ログインがあれば管理者の経路 -->
        <EmployeeList scope="manager-device" />
      </div>

      <div v-if="activeTab === 'license'">
        <LicenseRegistration />
      </div>

      <div v-if="activeTab === 'tenko'" class="space-y-4">
        <!-- 点呼の企業設定を開く設定マーク。もう一度押すと閉じる (Refs #676) -->
        <div class="flex justify-end">
          <button
            type="button"
            title="点呼の設定"
            aria-label="点呼の設定"
            :aria-expanded="showTenkoSettings"
            data-testid="tenko-settings-toggle"
            class="p-1.5 rounded-lg text-gray-500 hover:text-gray-800 hover:bg-gray-100"
            :class="showTenkoSettings ? 'text-gray-800 bg-gray-100' : ''"
            @click="showTenkoSettings = !showTenkoSettings"
          >
            <svg class="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
              <circle cx="12" cy="12" r="3" />
            </svg>
          </button>
        </div>
        <TenkoSettingsPanel v-if="showTenkoSettings" />
        <!-- 運行管理者の確認待ちの中断 (0 件なら出ない)。操作したら要約と一覧も引き直す (Refs #676) -->
        <TenkoUnconfirmedInterrupts
          ref="tenkoUnconfirmedInterruptsRef"
          @changed="tenkoDashboardSummaryRef?.refresh(); tenkoMeasurementsViewerRef?.refresh()"
        />
        <TenkoDashboardSummary ref="tenkoDashboardSummaryRef" />
        <HubMeasurementsViewer
          ref="tenkoMeasurementsViewerRef"
          scope="tenko"
          manager
          @changed="tenkoDashboardSummaryRef?.refresh(); tenkoUnconfirmedInterruptsRef?.refresh()"
        />
      </div>

      <div v-if="activeTab === 'remote_tenko'">
        <TenkoRemoteAdminView :initial-room-id="initialRoomId" />
      </div>

      <div v-if="activeTab === 'screen_share'">
        <ScreenShareAdminView />
      </div>

      <div v-if="activeTab === 'schedules'">
        <TenkoScheduleManager />
      </div>

      <div v-if="activeTab === 'baselines'">
        <HealthBaselineManager />
      </div>

      <div v-if="activeTab === 'failures'">
        <EquipmentFailureManager />
      </div>

      <div v-if="activeTab === 'carrying_items'">
        <CarryingItemsManager />
      </div>

      <div v-if="activeTab === 'work_hours'">
        <WorkHoursViewer />
      </div>

      <div v-if="activeTab === 'timecard'">
        <TimecardManager />
      </div>

      <div v-if="activeTab === 'devices'" class="space-y-4">
        <DeviceRegistrationManager />
      </div>

      <CamLiveGrid v-if="activeTab === 'cam_live'" seat />

      <!-- 録画は見るだけ (一覧と再生)。管理者ログインの無い席は席の鍵で取る。切り出しは管理者の画面だけ -->
      <CamClipEvents v-if="activeTab === 'cam_clips'" seat />

      <CamIdisFetch v-if="activeTab === 'cam_idis'" />

      <BiometricConsentList v-if="activeTab === 'consents'" />

      <AuthLogView v-if="activeTab === 'auth_log'" scope="manager-device" />

      <ItTenkoGuide v-if="activeTab === 'it_guide'" />

      <AlertMailManager v-if="activeTab === 'alert_mail'" scope="manager-device" class="w-full max-w-3xl mx-auto" />
    </div>
  </div>
</template>
