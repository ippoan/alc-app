<script setup lang="ts">
/**
 * 端末ごとの指静脈の認証の記録 (タイムカードの形。管理者だけ)。
 * 日付 (日本時間、既定は今日) を選ぶと、端末ごとに「何時に誰が認証したか」を古い順に並べる。
 * `?device_id=<端末>` でその端末だけに絞り、`?day=YYYY-MM-DD` で日付を決めて開ける。
 * 記録は alc-vein-worker の `GET /api/vein/auth-log` (認証ログ。90 日より古いものは消える)。
 *
 * ログインの守り方は `biometric-consents.vue` と同じ (未ログインはログインへ送り、戻り先にこのページを渡す)。
 */
import { initApi, getVeinAuthLog, type ApiVeinAuthLog } from '~/utils/api'
import { groupByDevice, jstClock, jstToday, personLabel, resultLabel } from '~/utils/vein-auth-log'

const config = useRuntimeConfig()
const route = useRoute()
const { isAuthenticated, loginWithGoogleRedirect, user, accessToken, deviceTenantId, refreshAccessToken } = useAuth()

initApi(
  config.public.apiBase as string,
  () => accessToken.value,
  () => deviceTenantId.value,
  () => refreshAccessToken(),
)

function queryText(key: string): string {
  const v = route.query[key]
  return typeof v === 'string' ? v : ''
}

const isAdmin = computed(() => user.value?.role === 'admin')
const today = jstToday()
const day = ref(queryText('day') || today)
const deviceId = queryText('device_id')

const log = ref<ApiVeinAuthLog | null>(null)
const loading = ref(false)
const loadError = ref<string | null>(null)

const devices = computed(() => groupByDevice(log.value?.entries ?? []))

async function load(): Promise<void> {
  loading.value = true
  loadError.value = null
  try {
    log.value = await getVeinAuthLog({ day: day.value, deviceId: deviceId || undefined })
  }
  catch (e) {
    log.value = null
    loadError.value = `認証の記録を読み込めませんでした: ${e instanceof Error ? e.message : String(e)}`
  }
  finally {
    loading.value = false
  }
}

watch(day, () => {
  if (isAdmin.value) void load()
})

onMounted(() => {
  if (!isAuthenticated.value) {
    loginWithGoogleRedirect(route.fullPath)
    return
  }
  if (isAdmin.value) void load()
})
</script>

<template>
  <div class="min-h-screen bg-gray-100 p-4">
    <div class="mx-auto w-full max-w-3xl space-y-4">
      <h1 class="text-lg font-bold text-gray-800">指静脈の認証の記録 (端末ごと)</h1>

      <div v-if="!isAuthenticated" data-testid="val-login" class="rounded-2xl bg-white p-6 text-sm text-gray-600 shadow-sm">
        ログイン確認中...
      </div>

      <div v-else-if="!isAdmin" data-testid="val-not-admin" class="rounded-2xl bg-white p-6 text-sm text-gray-600 shadow-sm">管理者でログインしてください</div>

      <template v-else>
        <div class="flex flex-wrap items-center gap-3 rounded-2xl bg-white p-4 text-sm shadow-sm">
          <label class="flex items-center gap-2">
            日付
            <input v-model="day" data-testid="val-day" type="date" :max="today" class="rounded border px-2 py-1">
          </label>
          <span v-if="deviceId" data-testid="val-filtered" class="text-gray-600">この端末だけを表示中</span>
          <span v-if="loading" class="text-gray-500">読み込み中...</span>
        </div>

        <p v-if="loadError" data-testid="val-load-error" class="rounded-2xl bg-red-50 p-4 text-sm text-red-700">{{ loadError }}</p>

        <p v-else-if="log && devices.length === 0" data-testid="val-empty" class="rounded-2xl bg-white p-6 text-sm text-gray-600 shadow-sm">
          この日の認証の記録はありません
        </p>

        <section
          v-for="d in devices"
          :key="d.deviceId"
          data-testid="val-device"
          class="rounded-2xl bg-white p-4 shadow-sm"
        >
          <h2 class="mb-2 font-bold text-gray-800">{{ d.deviceName }} <span class="text-sm font-normal text-gray-500">({{ d.entries.length }} 件)</span></h2>
          <table class="w-full text-left text-sm">
            <thead>
              <tr class="border-b text-gray-500">
                <th class="py-1 pr-4">時刻</th>
                <th class="py-1 pr-4">名前</th>
                <th class="py-1">結果</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(e, i) in d.entries" :key="i" data-testid="val-row" class="border-b last:border-0">
                <td class="py-1 pr-4 tabular-nums">{{ jstClock(e.at) }}</td>
                <td class="py-1 pr-4">{{ personLabel(e) }}</td>
                <td class="py-1">{{ resultLabel(e.module_result) }}</td>
              </tr>
            </tbody>
          </table>
        </section>

        <p v-if="log?.more" data-testid="val-more" class="text-sm text-gray-600">1000 件を超えたため、先頭の 1000 件だけを表示しています</p>
      </template>
    </div>
  </div>
</template>
