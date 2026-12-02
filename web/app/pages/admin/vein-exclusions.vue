<script setup lang="ts">
/**
 * 指静脈の端末ごとの一時除外 (Refs ippoan/alc-app#745)。
 *
 * 指静脈の登録が端末のモジュールの重複検査で止まると、端末が一致した相手 (B) を照合で特定して管理者へメールを送る。
 * メールのリンク (`?employee_id=<B>&device_id=<端末>&from=<登録しようとした人>`) でこの画面を開き、B をその端末だけ
 * 一時除外する。端末は次の同期で B の記録をモジュールから消し、B がその端末で本人確認すると登録し直しを案内する。
 * 登録し直すと除外は外れる。ここでは除外中の一覧と取り消しもできる。
 *
 * ログインの守り方は `device-approve.vue` と同じ (未ログインはログインへ送り、戻り先にこのページを渡す)。
 */
import {
  initApi,
  createVeinDeviceExclusion,
  deleteVeinDeviceExclusion,
  getEmployeeById,
  listVeinDeviceExclusions,
  type ApiVeinDeviceExclusion,
} from '~/utils/api'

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

/** メールのリンクで渡される、除外する人 (B)・端末・登録しようとした人 (A) */
const targetEmployeeId = queryText('employee_id')
const targetDeviceId = queryText('device_id')
const fromEmployeeId = queryText('from')
const hasTarget = targetEmployeeId !== '' && targetDeviceId !== ''

const isAdmin = computed(() => user.value?.role === 'admin')

const exclusions = ref<ApiVeinDeviceExclusion[]>([])
const loading = ref(false)
const loadError = ref<string | null>(null)
const busy = ref(false)
const actionError = ref<string | null>(null)
const excludedNow = ref(false)
/** 社員の氏名 (引けなければ null) */
const targetName = ref<string | null>(null)
const fromName = ref<string | null>(null)

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/** 氏名を引く。引けなければ null (画面は「別の人」などに読み替える) */
async function nameOf(employeeId: string): Promise<string | null> {
  if (!employeeId) return null
  try {
    return (await getEmployeeById(employeeId, 'admin')).name || null
  }
  catch {
    return null
  }
}

/** リンクの組み合わせが既に除外中か */
const alreadyExcluded = computed(() => exclusions.value.some(x => x.employee_id === targetEmployeeId && x.device_id === targetDeviceId))

const targetLabel = computed(() => targetName.value ? `${targetName.value} さん` : 'この人')
const fromLabel = computed(() => fromName.value ? `${fromName.value} さん` : '別の人')

async function loadList(): Promise<void> {
  loading.value = true
  loadError.value = null
  try {
    exclusions.value = await listVeinDeviceExclusions()
  }
  catch (e) {
    loadError.value = `一時除外の一覧を読み込めませんでした: ${messageOf(e)}`
  }
  finally {
    loading.value = false
  }
}

async function load(): Promise<void> {
  const names = hasTarget
    ? Promise.all([nameOf(targetEmployeeId), nameOf(fromEmployeeId)])
    : Promise.resolve([null, null] as const)
  await loadList()
  ;[targetName.value, fromName.value] = await names
}

async function exclude(): Promise<void> {
  busy.value = true
  actionError.value = null
  try {
    await createVeinDeviceExclusion(targetEmployeeId, targetDeviceId)
    excludedNow.value = true
    await loadList()
  }
  catch (e) {
    actionError.value = `一時除外できませんでした: ${messageOf(e)}`
  }
  finally {
    busy.value = false
  }
}

async function cancel(row: ApiVeinDeviceExclusion): Promise<void> {
  busy.value = true
  actionError.value = null
  try {
    await deleteVeinDeviceExclusion(row.id)
    await loadList()
  }
  catch (e) {
    actionError.value = `取り消せませんでした: ${messageOf(e)}`
  }
  finally {
    busy.value = false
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
  if (!isAuthenticated.value) {
    // 未ログイン → ログインへ (戻り先にこのページをクエリごと渡す)
    loginWithGoogleRedirect(route.fullPath)
  }
})
</script>

<template>
  <div class="min-h-screen bg-gray-100 p-4">
    <div class="mx-auto w-full max-w-2xl space-y-4">
      <h1 class="text-lg font-bold text-gray-800">指静脈の端末ごとの一時除外</h1>

      <div v-if="!isAuthenticated" data-testid="vx-login" class="rounded-2xl bg-white p-6 text-sm text-gray-600 shadow-sm">
        ログイン確認中...
      </div>

      <div v-else-if="!isAdmin" data-testid="vx-not-admin" class="rounded-2xl bg-white p-6 text-sm text-red-600 shadow-sm">
        管理者でログインしてください
      </div>

      <template v-else>
        <section v-if="hasTarget" data-testid="vx-target" class="space-y-3 rounded-2xl bg-white p-6 shadow-sm">
          <p class="text-sm text-gray-800">
            {{ fromLabel }}の登録が {{ targetLabel }}の登録と一致しました。この端末 ({{ targetDeviceId }}) で {{ targetLabel }}を一時除外しますか
          </p>
          <p v-if="excludedNow" data-testid="vx-done" class="text-sm text-green-700">
            一時除外しました。{{ targetLabel }}がこの端末で本人確認をすると、指静脈の登録し直しを案内します
          </p>
          <p v-else-if="alreadyExcluded" data-testid="vx-already" class="text-sm text-gray-600">
            {{ targetLabel }}はこの端末ですでに一時除外中です
          </p>
          <button
            v-else
            data-testid="vx-exclude"
            :disabled="busy || loading"
            class="rounded-lg bg-red-600 px-4 py-2 text-sm text-white hover:bg-red-700 disabled:opacity-50"
            @click="exclude"
          >
            一時除外する
          </button>
        </section>

        <p v-if="actionError" data-testid="vx-action-error" class="text-sm text-red-600">{{ actionError }}</p>

        <section class="rounded-2xl bg-white p-6 shadow-sm">
          <h2 class="mb-3 text-base font-semibold text-gray-700">一時除外中</h2>
          <p v-if="loading" class="text-sm text-gray-500">読み込み中...</p>
          <p v-else-if="loadError" data-testid="vx-load-error" class="text-sm text-red-600">{{ loadError }}</p>
          <p v-else-if="exclusions.length === 0" data-testid="vx-empty" class="text-sm text-gray-500">一時除外中の人はいません</p>
          <table v-else class="w-full text-left text-sm">
            <thead class="text-gray-500">
              <tr>
                <th class="py-1 pr-2 font-medium">氏名</th>
                <th class="py-1 pr-2 font-medium">端末</th>
                <th class="py-1 pr-2 font-medium">日時</th>
                <th class="py-1" />
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in exclusions" :key="row.id" data-testid="vx-row" class="border-t border-gray-100">
                <td class="py-2 pr-2">{{ row.name || '-' }}</td>
                <td class="break-all py-2 pr-2 font-mono text-xs">{{ row.device_id }}</td>
                <td class="py-2 pr-2">{{ formatAt(row.excluded_at) }}</td>
                <td class="py-2 text-right">
                  <button
                    data-testid="vx-cancel"
                    :disabled="busy"
                    class="rounded-lg border border-gray-300 px-3 py-1 text-xs text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                    @click="cancel(row)"
                  >
                    取り消す
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </section>
      </template>
    </div>
  </div>
</template>
