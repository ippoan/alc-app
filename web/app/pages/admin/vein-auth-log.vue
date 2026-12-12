<script setup lang="ts">
/**
 * 指静脈の履歴 (管理者だけ。Refs ippoan/alc-app#953)。
 * 日付 (日本時間、既定は今日) を選ぶと、全端末の照合と登録を 1 つの表に時刻の古い順で並べる。
 * 照合は失敗した回・指紋互換で通した回も載る (新しいサーバーだけ。古いサーバーは照合の記録だけを返し、それも同じ表に出る)。
 * `?device_id=<端末>` でその端末だけに絞り、`?day=YYYY-MM-DD` で日付を決めて開ける。
 * 記録は alc-vein-worker の `GET /api/vein/auth-log` (90 日より古いものは消える)。
 *
 * ログインの守り方は `biometric-consents.vue` と同じ (未ログインはログインへ送り、戻り先にこのページを渡す)。
 */
import { initApi, getVeinAuthLog, type ApiVeinAuthLog } from '~/utils/api'
import { deviceLabel, jstClock, jstToday, kindLabel, noteLabel, personLabel, resultLabel, screenLabel, sortByTime } from '~/utils/vein-auth-log'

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

const rows = computed(() => sortByTime(log.value?.entries ?? []))

async function load(): Promise<void> {
  loading.value = true
  loadError.value = null
  try {
    log.value = await getVeinAuthLog({ day: day.value, deviceId: deviceId || undefined })
  }
  catch (e) {
    log.value = null
    loadError.value = `指静脈の履歴を読み込めませんでした: ${e instanceof Error ? e.message : String(e)}`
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
    <div class="mx-auto w-full max-w-5xl space-y-4">
      <h1 class="text-lg font-bold text-gray-800">指静脈の履歴</h1>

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

        <p v-else-if="log && rows.length === 0" data-testid="val-empty" class="rounded-2xl bg-white p-6 text-sm text-gray-600 shadow-sm">
          この日の指静脈の履歴はありません
        </p>

        <section v-else-if="log" class="rounded-2xl bg-white p-4 shadow-sm">
          <p data-testid="val-count" class="mb-2 text-sm text-gray-600">{{ rows.length }} 件</p>
          <div class="overflow-x-auto">
            <table class="w-full text-left text-sm">
              <thead>
                <tr class="border-b text-gray-500">
                  <th class="whitespace-nowrap py-1 pr-4">時刻</th>
                  <th class="whitespace-nowrap py-1 pr-4">端末</th>
                  <th class="whitespace-nowrap py-1 pr-4">画面</th>
                  <th class="whitespace-nowrap py-1 pr-4">種類</th>
                  <th class="whitespace-nowrap py-1 pr-4">名前</th>
                  <th class="whitespace-nowrap py-1 pr-4">結果</th>
                  <th class="py-1">補足</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(e, i) in rows" :key="i" data-testid="val-row" class="border-b last:border-0">
                  <td class="whitespace-nowrap py-1 pr-4 tabular-nums">{{ jstClock(e.at) }}</td>
                  <td class="py-1 pr-4">{{ deviceLabel(e) }}</td>
                  <td data-testid="val-screen" class="py-1 pr-4">
                    <template v-if="e.kind === 'enroll'">-</template>
                    <template v-else>
                      <div>{{ screenLabel(e) }}</div>
                      <div v-if="e.page_url" data-testid="val-page-url" class="text-xs text-gray-400 break-all">{{ e.page_url }}</div>
                    </template>
                  </td>
                  <td class="whitespace-nowrap py-1 pr-4">{{ kindLabel(e) }}</td>
                  <td class="py-1 pr-4">{{ personLabel(e) }}</td>
                  <td class="whitespace-nowrap py-1 pr-4">{{ resultLabel(e.module_result) }}</td>
                  <td class="py-1 text-gray-600">{{ noteLabel(e) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <p v-if="log?.more" data-testid="val-more" class="text-sm text-gray-600">1000 件を超えたため、先頭の 1000 件だけを表示しています</p>
      </template>
    </div>
  </div>
</template>
