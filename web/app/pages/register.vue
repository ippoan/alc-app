<script setup lang="ts">
import type { ApiEmployee } from '~/types'
import { initApi, getEmployees, getEmployeeByNfcId } from '~/utils/api'
import { employeeNotFoundByNfc, employeeLookupFailureMessage } from '~/utils/employee-lookup-messages'
import { veinEnrollCompareText, VEIN_ENROLL_CONFIRM_STREAK } from '~/utils/vein-enroll-score'

const config = useRuntimeConfig()
const { isAuthenticated, isLoading, accessToken, deviceTenantId, refreshAccessToken } = useAuth()

initApi(
  config.public.apiBase as string,
  () => accessToken.value,
  () => deviceTenantId.value,
  () => refreshAccessToken(),
)

// 未ログインならログイン画面へ
watch([isAuthenticated, isLoading], ([auth, loading]) => {
  if (!loading && !auth) navigateTo('/login?redirect=/register')
}, { immediate: true })

const employees = ref<ApiEmployee[]>([])
const selectedEmployee = ref<ApiEmployee | null>(null)
const lookupError = ref<string | null>(null)
const registered = ref(false)
// 登録の後の保存 (写真・特徴量)。ハンバーガーの「顔の登録」(`FaceRegistration`) と同じ 1 か所
const { uploading, uploadError, save: saveFace, retry: retryFaceSave, reset: resetFaceSave } = useFaceRegisterSave()

async function fetchEmployees() {
  try {
    employees.value = await getEmployees()
  } catch { /* ignore */ }
}

// NFC タッチで乗務員を特定
async function onNfcRead(nfcId: string) {
  lookupError.value = null
  try {
    const emp = await getEmployeeByNfcId(nfcId)
    selectedEmployee.value = emp
  } catch (e) {
    lookupError.value = employeeLookupFailureMessage(e, employeeNotFoundByNfc(nfcId))
  }
}

// ドロップダウンから選択
function onSelectEmployee(event: Event) {
  const id = (event.target as HTMLSelectElement).value
  selectedEmployee.value = id ? employees.value.find(e => e.id === id) || null : null
  lookupError.value = null
}

async function onRegistered(snapshot: Blob | null) {
  if (selectedEmployee.value) await saveFace(selectedEmployee.value.id, snapshot, { screen: 'register' })
  registered.value = true
}

function reset() {
  selectedEmployee.value = null
  lookupError.value = null
  resetFaceSave()
  registered.value = false
  vein.reset()
}

onMounted(() => fetchEmployees())

// --- 指静脈登録 (Refs ippoan/vein-match#20)。手順は useVeinEnroll の 1 か所 ---------------

const vein = useVeinEnroll()
const veinRegistering = vein.registering
const veinError = vein.error
const veinNotice = vein.notice
const veinStrictChoice = vein.strictChoice
const veinConfirmStreak = vein.confirmStreak
const veinRegistered = vein.registered
const veinBaselineCompare = vein.baselineCompare
const veinDisabledReason = vein.disabledReason
const veinStrictEnroll = vein.strictEnroll
// 登録の前に、人ごとに同意の画面を出す (顔・指静脈の両方の前。人を選び直したら同意も取り直す)
const consented = vein.consented
watch(() => selectedEmployee.value?.id, () => vein.reset())
</script>

<template>
  <div class="flex flex-col items-center min-h-screen p-4">
    <header class="w-full max-w-md text-center py-6">
      <h1 class="text-2xl font-bold text-gray-800">顔登録</h1>
    </header>

    <main class="w-full max-w-md flex-1">
      <div v-if="!registered" class="flex flex-col gap-4">
        <div class="bg-white rounded-2xl p-6 shadow-sm">
          <!-- NFC タッチ -->
          <label class="block text-sm font-medium text-gray-700 mb-2">NFC カードをタッチ</label>
          <NfcStatus license-only @read="onNfcRead" />

          <!-- ドロップダウン -->
          <div class="border-t border-gray-200 pt-3 mt-4">
            <label class="block text-sm font-medium text-gray-700 mb-2">または一覧から選択</label>
            <select
              class="w-full px-4 py-3 border border-gray-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
              :value="selectedEmployee?.id || ''"
              @change="onSelectEmployee"
            >
              <option value="">-- 選択してください --</option>
              <option v-for="emp in employees" :key="emp.id" :value="emp.id">
                {{ emp.code ? `[${emp.code}] ` : '' }}{{ emp.name }}
              </option>
            </select>
          </div>

          <p v-if="lookupError" class="mt-3 text-sm text-red-600">{{ lookupError }}</p>

          <!-- 選択結果 -->
          <div v-if="selectedEmployee" class="mt-4 p-3 bg-blue-50 rounded-lg">
            <p class="text-sm text-blue-800">
              <strong>{{ selectedEmployee.name }}</strong>
              <span v-if="selectedEmployee.code" class="text-blue-600 ml-2 text-xs">({{ selectedEmployee.code }})</span>
            </p>
          </div>

          <!-- 同意の画面 (顔・指静脈の登録の前に、登録のたびに) -->
          <BiometricConsent
            v-if="selectedEmployee && !consented"
            class="mt-4"
            :name="selectedEmployee.name"
            @agree="vein.agreeConsent()"
            @decline="reset"
          />

          <!-- 顔登録 -->
          <div v-if="selectedEmployee && consented" class="mt-4">
            <FaceAuth
              :employee-id="selectedEmployee.id"
              mode="register"
              @registered="onRegistered"
              @cancel="reset"
            />
            <p v-if="uploading" class="mt-3 text-sm text-blue-600 text-center">
              写真アップロード中...
            </p>
          </div>

          <!-- 指静脈登録 -->
          <div v-if="selectedEmployee && consented" class="mt-4 border-t border-gray-200 pt-4">
            <label class="block text-sm font-medium text-gray-700 mb-2">指静脈の登録</label>
            <template v-if="veinRegistered">
              <p class="text-sm text-green-700 text-center">
                指静脈を登録しました
              </p>
              <p v-if="veinBaselineCompare" data-testid="vein-registered-baseline" class="mt-1 text-sm text-gray-600 text-center">
                {{ veinEnrollCompareText(veinBaselineCompare) }}
              </p>
            </template>
            <template v-else>
              <button
                class="w-full px-4 py-3 bg-blue-600 text-white rounded-xl font-medium hover:bg-blue-700 transition-colors disabled:bg-gray-300 disabled:cursor-not-allowed"
                :disabled="!!veinDisabledReason || veinRegistering"
                @click="vein.enroll(selectedEmployee.id)"
              >
                {{ veinRegistering ? '指静脈を読み取り中... (端末の案内に従ってください)' : '指静脈を登録' }}
              </button>
              <button
                v-if="veinStrictEnroll && !veinRegistering"
                data-testid="vein-enroll-loose"
                class="w-full mt-2 px-4 py-2 text-sm text-blue-700 hover:underline disabled:text-gray-400"
                :disabled="!!veinDisabledReason"
                @click="vein.enroll(selectedEmployee.id, { loose: true })"
              >
                登録できないときは、照合の厳しさ 1 で登録する
              </button>
              <p v-if="veinDisabledReason && !veinRegistering" class="mt-2 text-sm text-gray-500 text-center">
                {{ veinDisabledReason }}
              </p>
              <p v-if="veinNotice" class="mt-2 text-sm text-blue-700 text-center">
                {{ veinNotice }}
              </p>
              <p v-if="veinConfirmStreak !== null" data-testid="vein-confirm-streak" class="mt-1 text-sm font-medium text-gray-700 text-center">
                確かめ {{ veinConfirmStreak }}/{{ VEIN_ENROLL_CONFIRM_STREAK }}
              </p>
              <VeinEnrollStrictChoice v-if="veinStrictChoice" :choice="veinStrictChoice" @choose="vein.chooseStrict" />
              <p v-if="veinError" class="mt-2 text-sm text-red-600 text-center whitespace-pre-line">
                {{ veinError }}
              </p>
            </template>
          </div>
        </div>
      </div>

      <div v-else class="bg-white rounded-2xl p-6 shadow-sm text-center">
        <div class="text-5xl mb-4">&#10003;</div>
        <h2 class="text-lg font-semibold text-green-700 mb-2">登録完了</h2>
        <p class="text-gray-500 mb-6">{{ selectedEmployee?.name }} の顔を登録しました</p>
        <p v-if="uploading" class="-mt-4 mb-6 text-sm text-blue-600">送信中...</p>
        <div v-else-if="uploadError" data-testid="register-face-upload-error" class="-mt-4 mb-6 text-sm text-amber-700">
          <p>顔をサーバーへ送れませんでした。この端末では顔認証できますが、ほかの端末ではまだ使えません</p>
          <p class="mt-1 text-xs text-gray-500">{{ uploadError }}</p>
          <button
            data-testid="register-face-retry"
            class="w-full mt-2 px-4 py-3 bg-amber-500 text-white rounded-xl font-medium hover:bg-amber-600 transition-colors"
            @click="retryFaceSave"
          >
            再送信
          </button>
        </div>
        <div class="flex gap-3 justify-center">
          <button
            class="px-6 py-3 bg-blue-600 text-white rounded-xl font-medium hover:bg-blue-700 transition-colors"
            @click="reset"
          >
            続けて登録
          </button>
          <NuxtLink
            to="/"
            class="px-6 py-3 bg-gray-200 text-gray-700 rounded-xl font-medium hover:bg-gray-300 transition-colors"
          >
            測定へ
          </NuxtLink>
        </div>
      </div>
    </main>

    <footer class="w-full max-w-md py-4">
      <div class="flex justify-center">
        <NuxtLink to="/" class="text-blue-600 hover:underline text-sm">
          測定画面へ戻る
        </NuxtLink>
      </div>
    </footer>
  </div>
</template>
