<script setup lang="ts">
/**
 * 生体認証符号・体温・血圧の取扱いへの同意の記録の一覧 (管理者だけ)。
 *
 * 指静脈の登録のたびに同意の画面 (`BiometricConsent`) で同意を取り、vein-worker が登録ごとに 1 行残す。監査で
 * 「誰がいつどの文面に同意したか」を示すため、ここで新しい順に表で並べる (`GET /api/vein/consents`)。
 * `?employee_id=<社員>` でその人だけに絞れる。文面の版は `utils/biometric-consent` の版と同じ文字列。
 *
 * ログインの守り方は `vein-exclusions.vue` と同じ (未ログインはログインへ送り、戻り先にこのページを渡す)。
 */
import { initApi, listBiometricConsents, type ApiBiometricConsent } from '~/utils/api'
import { BIOMETRIC_CONSENT_VERSION } from '~/utils/biometric-consent'

const config = useRuntimeConfig()
const route = useRoute()
const { isAuthenticated, loginWithGoogleRedirect, user, accessToken, deviceTenantId, refreshAccessToken } = useAuth()

initApi(
  config.public.apiBase as string,
  () => accessToken.value,
  () => deviceTenantId.value,
  () => refreshAccessToken(),
)

/** 表に出す件数 (サーバーの上限) */
const LIMIT = 1000

const employeeId = typeof route.query.employee_id === 'string' ? route.query.employee_id : ''
const isAdmin = computed(() => user.value?.role === 'admin')

const consents = ref<ApiBiometricConsent[]>([])
const loading = ref(false)
const loadError = ref<string | null>(null)

async function load(): Promise<void> {
  loading.value = true
  loadError.value = null
  try {
    consents.value = await listBiometricConsents({ employeeId: employeeId || undefined, limit: LIMIT })
  }
  catch (e) {
    loadError.value = `同意の記録を読み込めませんでした: ${e instanceof Error ? e.message : String(e)}`
  }
  finally {
    loading.value = false
  }
}

function formatAt(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('ja-JP')
}

// ログイン済みの管理者なら読み込む
watch(
  () => isAuthenticated.value && isAdmin.value,
  (ok) => {
    if (ok) void load()
  },
  { immediate: true },
)

onMounted(() => {
  if (!isAuthenticated.value) loginWithGoogleRedirect(route.fullPath)
})
</script>

<template>
  <div class="min-h-screen bg-gray-100 p-4">
    <div class="mx-auto w-full max-w-3xl space-y-4">
      <h1 class="text-lg font-bold text-gray-800">個人情報の取扱いへの同意の記録</h1>

      <div v-if="!isAuthenticated" data-testid="bc-login" class="rounded-2xl bg-white p-6 text-sm text-gray-600 shadow-sm">
        ログイン確認中...
      </div>

      <div v-else-if="!isAdmin" data-testid="bc-not-admin" class="rounded-2xl bg-white p-6 text-sm text-red-600 shadow-sm">
        管理者でログインしてください
      </div>

      <section v-else class="rounded-2xl bg-white p-6 shadow-sm">
        <p class="mb-3 text-sm text-gray-600">
          指静脈の登録のたびに取った同意です (新しい順)。いまの同意の文面は「{{ BIOMETRIC_CONSENT_VERSION }}」です。
          <span v-if="employeeId" data-testid="bc-filtered">1 人に絞って表示しています。</span>
        </p>
        <p v-if="loading" class="text-sm text-gray-500">読み込み中...</p>
        <p v-else-if="loadError" data-testid="bc-load-error" class="text-sm text-red-600">{{ loadError }}</p>
        <p v-else-if="consents.length === 0" data-testid="bc-empty" class="text-sm text-gray-500">同意の記録はまだありません</p>
        <table v-else class="w-full text-left text-sm">
          <thead class="text-gray-500">
            <tr>
              <th class="py-1 pr-2 font-medium">日時</th>
              <th class="py-1 pr-2 font-medium">社員番号</th>
              <th class="py-1 pr-2 font-medium">氏名</th>
              <th class="py-1 pr-2 font-medium">文面</th>
              <th class="py-1 font-medium">端末</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in consents" :key="row.id" data-testid="bc-row" class="border-t border-gray-100">
              <td class="py-2 pr-2 whitespace-nowrap">{{ formatAt(row.agreed_at) }}</td>
              <td class="py-2 pr-2">{{ row.code || '-' }}</td>
              <td class="py-2 pr-2">{{ row.name || '-' }}</td>
              <td class="py-2 pr-2">{{ row.consent_version }}</td>
              <td class="break-all py-2 font-mono text-xs">{{ row.device_id || '-' }}</td>
            </tr>
          </tbody>
        </table>
      </section>
    </div>
  </div>
</template>
