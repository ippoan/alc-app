<script setup lang="ts">
import { playChime } from '~/utils/chime'

const config = useRuntimeConfig()
const { user, logout } = useAuth()

async function handleLogout() {
  await logout()
  navigateTo('/login')
}

// WebRTC (admin として接続)
const { isConnected, isPeerConnected, remoteStream, error: rtcError, connect, disconnect } = useWebRtc('admin')

const roomId = ref('')
const isRtcActive = ref(false)

async function connectRtc() {
  if (!roomId.value.trim()) return
  const signalingUrl = (config.public.signalingUrl as string).replace(/^http/, 'ws')
  await connect(signalingUrl, roomId.value.trim())
  isRtcActive.value = true
}

function disconnectRtc() {
  disconnect()
  isRtcActive.value = false
}

/**
 * タブの定義。**テンプレートの描画と `?tab=` の検証で同じ配列を使う** —
 * 2 か所に並べると、タブを足したときに URL から開けないものが混ざる。
 */
const TABS = [
  { key: 'employees', label: '乗務員' },
  { key: 'screen_share', label: '画面共有' },
  { key: 'test_call', label: 'テスト着信' },
  { key: 'license', label: '免許証' },
  { key: 'queue', label: '送信キュー' },
  { key: 'webhooks', label: 'Webhook' },
  { key: 'tenko_call', label: '中間点呼' },
  { key: 'camera', label: 'リモートカメラ' },
  { key: 'site_camera', label: '拠点カメラ' },
  { key: 'cam_live', label: 'カメラ一覧' },
  { key: 'cam_clips', label: '拠点カメラの録画' },
  // この PC の IDIS の録画機から MP4 を取り出す (拡張 alc-cam 0.5.9〜。保存先はこの PC)
  { key: 'cam_idis', label: '録画データの取り出し' },
  { key: 'timecard', label: 'タイムカード' },
  { key: 'devices', label: 'デバイス管理' },
  { key: 'tenko', label: '点呼' },
  { key: 'hub_measurements', label: 'ハブ測定値' },
  { key: 'vein_fleet', label: '端末の指静脈' },
  { key: 'auth_log', label: '認証の履歴' },
  { key: 'vein_records', label: '指静脈の登録 (人ごと)' },
  { key: 'bp_notify', label: '血圧の通知' },
  { key: 'alert_mail', label: 'アルコール検知メール' },
  { key: 'tenko_anomaly_mail', label: '点呼の異常メール' },
  { key: 'tenko_filing', label: '点呼の届出' },
  { key: 'tenko_offices', label: '点呼の営業所' },
  { key: 'firmware', label: '端末のファーム' },
  { key: 'device_key_status', label: '端末の鍵の状態' },
] as const

type TabKey = typeof TABS[number]['key']

const props = defineProps<{
  /** `?tab=` の値。未指定・不正値は 'employees' に倒す (ManagerDashboard と同じ形) */
  initialTab?: string
}>()

/** タブが変わったことを親へ知らせる。URL への反映は index.vue が一括で持つ */
const emit = defineEmits<{ 'update:tab': [TabKey] }>()

/** 改名したタブの旧い `?tab=` (Refs ippoan/alc-app#975: 指静脈の履歴 → 認証の履歴) */
const TAB_ALIASES: Record<string, TabKey> = { vein_auth_log: 'auth_log' }

function toTabKey(v: string | undefined): TabKey {
  const key = (v && TAB_ALIASES[v]) || v
  return TABS.some(t => t.key === key) ? (key as TabKey) : 'employees'
}

const activeTab = ref<TabKey>(toTabKey(props.initialTab))
watch(activeTab, tab => emit('update:tab', tab))
// 旧い `?tab=` で開いたら URL も新しい名前に直す
onMounted(() => {
  if (props.initialTab && TAB_ALIASES[props.initialTab]) emit('update:tab', activeTab.value)
})
// 同じ画面のまま `?tab=` が変わったら (指静脈の履歴のカメラのリンク等で `/` へ飛んだ) そのタブへ切り替える
watch(() => props.initialTab, (tab) => {
  activeTab.value = toTabKey(tab)
})
const cameraActive = computed(() => activeTab.value === 'camera')

// --- 「本番 / 開発用の記録」の切替 (Refs ippoan/alc-app#983) ---
// 開発用の端末で開発者がログインしているときだけ出す。開発用のときはログインの鍵で送る要求に
// X-Dev-Axis: 1 が付き (api.ts)、全部のタブが開発用の記録を読む。切り替えたらタブの中身を作り直す
const { available: devAxisAvailable, devAxis, setDevAxis } = useAdminDevAxis()

// --- システム管理者に見せる画面共有の知らせ (運行者のハンバーガーの「システム管理者に画面を見せる」) ---
// どのタブを開いていても、届いている数をタブのバッジと上の帯で出し、新しく届いたら音を鳴らす。
// 一覧はシステム管理者の鍵で購読する (`useSysAdminScreenRooms`。signaling は同じテナントの部屋だけ返す)
const { rooms: sysScreenRooms, start: startWatchingRooms, stop: stopWatchingRooms, reload: reloadActiveRooms } = useSysAdminScreenRooms()
watch(sysScreenRooms, (now, before) => {
  if (now.some(id => !before.includes(id))) playChime()
})
onMounted(() => {
  startWatchingRooms()
  void reloadActiveRooms()
})
onUnmounted(() => stopWatchingRooms())
</script>

<template>
  <div class="flex flex-col flex-1 overflow-hidden">
    <div class="px-4 pt-4 flex items-center gap-3">
      <div class="flex flex-wrap gap-1 bg-gray-200 rounded-lg p-1 w-fit">
        <button
          v-for="tab in TABS"
          :key="tab.key"
          class="px-4 py-2 rounded-md text-sm font-medium transition-colors"
          :class="activeTab === tab.key ? 'bg-white text-gray-800 shadow-sm' : 'text-gray-600 hover:text-gray-800'"
          @click="activeTab = tab.key"
        >
          {{ tab.label }}
          <span
            v-if="tab.key === 'screen_share' && sysScreenRooms.length > 0"
            class="ml-1 inline-flex items-center justify-center min-w-5 h-5 px-1 rounded-full bg-red-500 text-white text-xs font-bold"
            data-testid="admin-screen-share-badge"
          >{{ sysScreenRooms.length }}</span>
        </button>
      </div>
      <div class="flex items-center gap-2 ml-auto text-sm">
        <span v-if="user" class="text-gray-500">{{ user.email }}</span>
        <button class="text-red-600 hover:underline" @click="handleLogout">ログアウト</button>
      </div>
    </div>

    <!-- 本番 / 開発用の記録の切替 (開発者の Google ログインのときだけ。本番の端末でも出す) -->
    <div v-if="devAxisAvailable" class="mx-4 mt-3 flex flex-wrap items-center gap-2 text-sm" data-testid="admin-dev-axis-toggle">
      <span class="text-gray-600">表示する記録:</span>
      <div class="inline-flex gap-1 bg-gray-200 rounded-lg p-1">
        <button
          class="px-3 py-1 rounded-md font-medium"
          :class="!devAxis ? 'bg-white text-gray-800 shadow-sm' : 'text-gray-600'"
          data-testid="admin-dev-axis-prod"
          @click="setDevAxis(false)"
        >
          本番
        </button>
        <button
          class="px-3 py-1 rounded-md font-medium"
          :class="devAxis ? 'bg-amber-500 text-white shadow-sm' : 'text-gray-600'"
          data-testid="admin-dev-axis-dev"
          @click="setDevAxis(true)"
        >
          開発用の記録
        </button>
      </div>
    </div>
    <div
      v-if="devAxis"
      class="mx-4 mt-3 rounded-lg bg-amber-100 border-2 border-amber-400 px-4 py-2 text-sm font-bold text-amber-900"
      data-testid="admin-dev-axis-banner"
    >
      開発用の記録を表示しています (見るだけです。変更はできません)
    </div>

    <!-- 画面共有が届いている (画面共有タブ以外を開いているときだけ) -->
    <div
      v-if="sysScreenRooms.length > 0 && activeTab !== 'screen_share'"
      class="mx-4 mt-3 flex items-center gap-3 rounded-lg bg-red-50 border border-red-200 px-4 py-2 text-sm text-red-800"
      data-testid="admin-screen-share-banner"
    >
      <span class="w-2 h-2 rounded-full bg-red-500 animate-pulse" />
      <span class="flex-1">画面共有が届いています ({{ sysScreenRooms.length }} 件)</span>
      <button class="px-3 py-1 rounded-lg bg-red-600 text-white text-xs font-semibold hover:bg-red-700" @click="activeTab = 'screen_share'">
        見る
      </button>
    </div>

    <div :key="devAxis ? 'dev-axis' : 'prod'" class="flex-1 overflow-y-auto px-4 py-4">
      <div v-if="activeTab === 'screen_share'">
        <ScreenShareAdminView target="sysadmin" />
      </div>

      <div v-if="activeTab === 'test_call'">
        <RemoteTenkoTestCall />
      </div>

      <div v-if="activeTab === 'employees'">
        <EmployeeList />
      </div>

      <div v-if="activeTab === 'license'">
        <LicenseRegistration />
      </div>

      <div v-if="activeTab === 'queue'">
        <OfflineQueue />
      </div>

      <div v-if="activeTab === 'webhooks'">
        <WebhookConfigManager />
      </div>

      <div v-if="activeTab === 'tenko_call'">
        <TenkoCallManager />
      </div>

      <div v-if="activeTab === 'site_camera'">
        <TenkoCameraView />
      </div>

      <div v-if="activeTab === 'cam_live'">
        <CamLiveGrid />
      </div>

      <div v-if="activeTab === 'cam_clips'" class="space-y-4">
        <CamSetupGuide />
        <CamClipsManager />
        <CamClipEvents />
      </div>

      <div v-if="activeTab === 'cam_idis'">
        <CamIdisFetch />
      </div>

      <div v-if="activeTab === 'timecard'">
        <TimecardManager />
      </div>

      <div v-if="activeTab === 'devices'">
        <DeviceRegistrationManager />
      </div>

      <!-- 点呼だけ (打刻を除く)。打刻は 1 タップ 1 行で数が多く、混ぜると
           点呼が埋もれる (Refs ippoan/alc-app-s3#134) -->
      <div v-if="activeTab === 'tenko'">
        <HubMeasurementsViewer scope="tenko" />
      </div>

      <!-- CoreS3 統合ハブ (alc-app-s3) の測定値 (Refs ippoan/rust-alc-api#592)。
           点呼と打刻の両方を出す「全部入り」ビュー -->
      <div v-if="activeTab === 'hub_measurements'">
        <HubMeasurementsViewer />
      </div>

      <div v-if="activeTab === 'firmware'">
        <FirmwareManager />
      </div>

      <div v-if="activeTab === 'device_key_status'">
        <DeviceKeyStatus />
      </div>

      <div v-if="activeTab === 'bp_notify'">
        <BpNotifyManager />
      </div>

      <div v-if="activeTab === 'alert_mail'">
        <AlertMailManager scope="admin" />
      </div>

      <div v-if="activeTab === 'tenko_anomaly_mail'">
        <AlertMailManager scope="admin" kind="tenko-anomaly" />
      </div>

      <div v-if="activeTab === 'tenko_filing'">
        <TenkoFilingManager />
      </div>

      <div v-if="activeTab === 'tenko_offices'" class="space-y-4">
        <TenkoOfficeManager />
        <TenkoSeatManagerChanges />
      </div>

      <div v-if="activeTab === 'vein_fleet'">
        <VeinFleetManager />
      </div>

      <!-- 全端末・今日の認証の履歴 (指静脈と顔。initApi は pages/index.vue が済ませている) -->
      <div v-if="activeTab === 'auth_log'">
        <AuthLogView />
      </div>

      <div v-if="activeTab === 'vein_records'">
        <VeinRecordList />
      </div>

      <div v-if="activeTab === 'camera'" class="space-y-4">
        <!-- 接続コントロール -->
        <div class="bg-white rounded-xl p-4 shadow-sm">
          <div class="flex items-center gap-3">
            <input
              v-model="roomId"
              type="text"
              placeholder="ルームID"
              :disabled="isRtcActive"
              class="flex-1 px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-gray-100"
            >
            <button
              v-if="!isRtcActive"
              :disabled="!roomId.trim()"
              class="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm hover:bg-blue-700 transition-colors disabled:opacity-50"
              @click="connectRtc"
            >
              接続
            </button>
            <button
              v-else
              class="px-4 py-2 bg-red-600 text-white rounded-lg text-sm hover:bg-red-700 transition-colors"
              @click="disconnectRtc"
            >
              切断
            </button>
          </div>

          <!-- 接続状態 -->
          <div class="flex items-center gap-4 mt-3 text-xs">
            <span class="flex items-center gap-1">
              <span
                class="w-2 h-2 rounded-full"
                :class="isConnected ? 'bg-green-500' : 'bg-gray-300'"
              />
              シグナリング {{ isConnected ? '接続中' : '未接続' }}
            </span>
            <span class="flex items-center gap-1">
              <span
                class="w-2 h-2 rounded-full"
                :class="isPeerConnected ? 'bg-green-500' : 'bg-gray-300'"
              />
              測定端末 {{ isPeerConnected ? '接続中' : '未接続' }}
            </span>
          </div>

          <p v-if="rtcError" class="mt-2 text-xs text-red-600">{{ rtcError }}</p>
        </div>

        <!-- ローカルカメラ -->
        <div class="bg-white rounded-xl p-4 shadow-sm">
          <h3 class="text-sm font-medium text-gray-700 mb-2">ローカルカメラ</h3>
          <CameraPreview :active="cameraActive" />
        </div>

        <!-- リモートカメラ映像 -->
        <div class="bg-white rounded-xl p-4 shadow-sm">
          <h3 class="text-sm font-medium text-gray-700 mb-2">リモートカメラ</h3>
          <RemoteCamera :stream="remoteStream" />
        </div>
      </div>
    </div>
  </div>
</template>
