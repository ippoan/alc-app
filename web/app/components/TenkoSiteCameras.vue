<script setup lang="ts">
import { listCamClipsCamerasForTenko, MANAGER_DEVICE_AUTH_FAILED_MESSAGE } from '~/utils/api'
import { selectSendToken } from '~/utils/token-selection'
import type { CamClipsCameraSummary } from '~/utils/cam-clips'
import { errorText } from '~/utils/cam-clips'

/**
 * 遠隔点呼の通話中に、乗務員の端末 (kiosk) が置かれた拠点のカメラを映す。
 * kiosk の端末 ID (signaling が kiosk の鍵の sub = `alarm:<fingerprint>` を渡す) を `device_ids` に含むカメラを全部 `CamLiveTile` (roomId = camera.id) で出す。
 * 通話を終えて外される (unmount) と、タイルごと切れる。端末 ID が変わったら引き直す。
 * システム管理者の画面共有でも、共有している端末の ID (screen-sys- の部屋に入った鍵の sub) を渡して、映像の横に縦に積む (`stacked`)。
 * `deviceId` を渡さなければ、席の鍵で見られるカメラを全部並べる (運行管理者の ≡ の「拠点カメラ」)。そのときは自動では繋がず、「接続」で繋ぐ
 */
const props = defineProps<{
  deviceId?: string
  /**
   * システム管理者の画面共有の映像の横に置く形 (白い背景)。紐づくカメラが何台あっても映すのは選んだ 1 台だけ
   * (名前のリストで切り替える。選んだカメラは端末ごとに localStorage に覚え、次も同じカメラで始める。最初は 1 台目)。6 台を同時に繋ぐと重く、映像の横に収まらないため
   */
  stacked?: boolean
}>()

const { accessToken } = useAuth()
const { getManagerJwt } = useManagerDeviceToken()

/**
 * cam-room への入室に付けるトークン。カメラ一覧 (`'manager-device'` の口) と同じ規則 —
 * 管理者ログインがあればその JWT、無ければ運行管理者席の鍵 (期限・再取得は getManagerJwt が持つ)
 */
async function getSeatToken(): Promise<string> {
  const token = await selectSendToken(accessToken.value, 'manager-device', getManagerJwt)
  if (!token) throw new Error(MANAGER_DEVICE_AUTH_FAILED_MESSAGE)
  return token
}

const cameras = ref<CamClipsCameraSummary[]>([])
const loading = ref(true)
const error = ref('')

async function load(deviceId: string | undefined) {
  loading.value = true
  error.value = ''
  try {
    const { cameras: all } = await listCamClipsCamerasForTenko()
    // 待つあいだに別の端末に変わっていたら、古い結果は捨てる
    if (deviceId !== props.deviceId) return
    cameras.value = deviceId ? all.filter(c => c.device_ids.includes(deviceId)) : all
  }
  catch (e) {
    if (deviceId !== props.deviceId) return
    cameras.value = []
    error.value = errorText(e, 'カメラの一覧を取得できませんでした')
  }
  loading.value = false
}

watch(() => props.deviceId, id => load(id), { immediate: true })

/** `stacked` で選んだカメラを端末ごとに覚えておく localStorage の鍵 (次に同じ端末を見るとき同じカメラで始める) */
const SITE_CAMERA_PICK_KEY_PREFIX = 'alc-site-camera-pick:'

function readPick(deviceId: string | undefined): string | null {
  if (!deviceId) return null
  try {
    return localStorage.getItem(SITE_CAMERA_PICK_KEY_PREFIX + deviceId)
  }
  catch {
    return null
  }
}

/** `stacked` のとき映しているカメラ (覚えたものが一覧に無ければ 1 台目) */
const selectedId = ref<string | null>(readPick(props.deviceId))
watch(() => props.deviceId, (id) => { selectedId.value = readPick(id) })

function pick(cameraId: string) {
  selectedId.value = cameraId
  if (!props.deviceId) return
  try {
    localStorage.setItem(SITE_CAMERA_PICK_KEY_PREFIX + props.deviceId, cameraId)
  }
  catch { /* 保存できなくても今の選択は効く */ }
}
const selectedCamera = computed(() => cameras.value.find(c => c.id === selectedId.value) ?? cameras.value[0])
/** 並べるタイル (`stacked` は選んだ 1 台だけ) */
const shownCameras = computed(() => props.stacked ? cameras.value.filter(c => c === selectedCamera.value) : cameras.value)
</script>

<template>
  <div class="space-y-2" data-testid="site-cameras">
    <h3 class="text-xs font-semibold" :class="stacked ? 'text-gray-600' : 'text-gray-300'">拠点カメラ</h3>
    <p v-if="loading" class="text-xs text-gray-400" data-testid="site-cameras-loading">読み込み中...</p>
    <div v-else-if="error" class="rounded-lg bg-red-50 border border-red-200 px-2 py-1 text-xs text-red-700" data-testid="site-cameras-error">
      {{ error }}
    </div>
    <p v-else-if="cameras.length === 0" class="text-xs text-gray-400" data-testid="site-cameras-empty">
      {{ deviceId ? 'この端末に紐づくカメラはありません' : '見られるカメラはありません' }}
    </p>
    <select
      v-if="stacked && cameras.length > 1 && !loading && !error"
      class="w-full border border-gray-300 rounded-lg px-2 py-1 text-sm bg-white"
      :value="selectedCamera?.id"
      data-testid="site-cameras-picker"
      @change="pick(($event.target as HTMLSelectElement).value)"
    >
      <option v-for="c in cameras" :key="c.id" :value="c.id">{{ c.name }}</option>
    </select>
    <div v-if="!loading && !error && cameras.length > 0" :class="stacked ? 'flex flex-col gap-2' : deviceId ? 'flex gap-2 overflow-x-auto' : 'grid gap-3 sm:grid-cols-2'">
      <CamLiveTile
        v-for="c in shownCameras"
        :key="c.id"
        :room-id="c.id"
        :label="c.name"
        :auto-connect="!!deviceId"
        :get-token="getSeatToken"
        :class="stacked ? 'w-full' : deviceId ? 'w-80 shrink-0' : ''"
      />
    </div>
  </div>
</template>
