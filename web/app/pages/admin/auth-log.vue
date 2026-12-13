<script setup lang="ts">
/**
 * 認証の履歴 (指静脈と顔。管理者だけ。Refs ippoan/alc-app#953・#975)。一覧の中身は `AuthLogView` (管理画面のタブと共用)。
 * 旧パス `/admin/vein-auth-log` は query ごとここへ送る (`pages/admin/vein-auth-log.vue`)。
 * `?device_id=<端末>` でその端末だけに絞り、`?day=YYYY-MM-DD` で日付を決めて開ける。
 *
 * ログインの守り方は `biometric-consents.vue` と同じ (未ログインはログインへ送り、戻り先にこのページを渡す)。
 */
import { initApi } from '~/utils/api'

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
const deviceId = queryText('device_id')

onMounted(() => {
  if (!isAuthenticated.value) loginWithGoogleRedirect(route.fullPath)
})
</script>

<template>
  <div class="min-h-screen bg-gray-100 p-4">
    <div class="mx-auto w-full max-w-5xl space-y-4">
      <h1 class="text-lg font-bold text-gray-800">認証の履歴</h1>

      <div v-if="!isAuthenticated" data-testid="val-login" class="rounded-2xl bg-white p-6 text-sm text-gray-600 shadow-sm">
        ログイン確認中...
      </div>

      <div v-else-if="!isAdmin" data-testid="val-not-admin" class="rounded-2xl bg-white p-6 text-sm text-gray-600 shadow-sm">管理者でログインしてください</div>

      <AuthLogView v-else :device-id="deviceId || undefined" :initial-day="queryText('day') || undefined" />
    </div>
  </div>
</template>
