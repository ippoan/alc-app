<script setup lang="ts">
/**
 * 生体認証符号・体温・血圧の取扱いへの同意の記録の一覧 (管理者だけ)。表は `BiometricConsentList` (運行管理者の画面の
 * 「同意の記録」タブと同じもの)。`?employee_id=<社員>` でその人だけに絞れる。
 *
 * ログインの守り方は `vein-exclusions.vue` と同じ (未ログインはログインへ送り、戻り先にこのページを渡す)。
 */
import { initApi } from '~/utils/api'

const config = useRuntimeConfig()
const route = useRoute()
const { isAuthenticated, loginWithGoogleRedirect, accessToken, deviceTenantId, refreshAccessToken } = useAuth()

initApi(
  config.public.apiBase as string,
  () => accessToken.value,
  () => deviceTenantId.value,
  () => refreshAccessToken(),
)

const employeeId = typeof route.query.employee_id === 'string' ? route.query.employee_id : ''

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

      <BiometricConsentList v-else :employee-id="employeeId" />
    </div>
  </div>
</template>
