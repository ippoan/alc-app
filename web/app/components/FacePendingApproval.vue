<script setup lang="ts">
import type { ApiEmployee } from '~/types'
import type { FaceApproverMethod, RequestTokenScope } from '~/utils/api'
import { apiErrorCode, approveFaceByEmployee, getEmployees } from '~/utils/api'
import { canJudge } from '~/composables/useItTenkoManager'
import { checkFaceApproval } from '~/utils/face-approval'
import { inService } from '~/utils/employee-in-service'
import { loadVeinModuleEntries } from '~/utils/vein-db'
import { failureStatus } from '~/utils/employee-lookup-messages'

/**
 * 未承認の顔を、運行管理者が端末で承認する (Refs ippoan/alc-app#1033。「未承認の指静脈」と同じ運用)。
 *
 * 一覧から 1 人を選ぶ (登録の顔写真を出す) → 運行管理者が次のどちらかで自分を確かめる → サーバーへ承認を頼む。
 * - 指静脈: 指を置く → この端末のモジュールで照合 (1:N) して承認者を決める (承認済みで入っている人だけ)
 * - 顔: 顔が承認済みの運行管理者の一覧から自分を選ぶ → 顔認証 (1:1)
 * 承認者が運行管理者か・確かめた方法の登録が承認済みか・自分自身でないか・版はサーバーが確かめる。
 */

const props = withDefaults(defineProps<{
  /** 送る鍵。運行管理者の画面のハンバーガーから開くときは席の鍵 (`'manager-device'`) */
  scope?: RequestTokenScope
  /** 閉じるボタンの文言 */
  closeLabel?: string
}>(), { scope: 'default', closeLabel: '閉じる' })
const emit = defineEmits<{ close: [] }>()

const veinSerial = useVeinSerial()
const { sync: faceSync } = useFaceSync()
const employees = ref<ApiEmployee[]>([])
const loading = ref(true)
const listError = ref<string | null>(null)
const selected = shallowRef<ApiEmployee | null>(null)
/** 顔で確かめている運行管理者 */
const faceApprover = shallowRef<ApiEmployee | null>(null)
const busy = ref(false)
// 指静脈の読み取りの間は「機体を使用中」と申告する (指静脈端末のファームの更新をその間は始めない。Refs ippoan/alc-app#813)
useKioskScreen().declareDeviceBusy(busy)
const again = ref(false)
const message = ref<string | null>(null)
const error = ref<string | null>(null)

/** サーバーのエラーの code → 画面の文言 */
const APPROVE_ERRORS: Record<string, string> = {
  approver_not_manager: '確かめた人は運行管理者ではありません。運行管理者が確かめてください',
  approver_not_enrolled: '運行管理者の顔か指静脈が承認されていません',
  self_approval: '自分の登録は自分で承認できません。別の運行管理者が確かめてください',
}

/** 承認待ちの顔 (撮った版の在るものだけ) */
const pending = computed(() => employees.value.filter(e => e.face_approval_status === 'pending' && e.face_embedding_at))

/** 顔で確かめられる運行管理者 (判定ができる・顔が承認済み・在籍・承認する本人でない)。社員番号順 */
const faceManagers = computed(() => {
  const today = new Date().toLocaleDateString('sv-SE')
  return employees.value
    .filter(e => e.id !== selected.value?.id && canJudge(e) && checkFaceApproval(e).kind === 'require_face' && inService(e, today))
    .sort((a, b) => (a.code ?? '￿').localeCompare(b.code ?? '￿', 'ja', { numeric: true }))
})

async function load() {
  loading.value = true
  listError.value = null
  try {
    employees.value = await getEmployees(props.scope)
  }
  catch (e) {
    listError.value = `未承認の一覧を取得できませんでした (${e instanceof Error ? e.message : String(e)})`
  }
  loading.value = false
}

onMounted(load)

function select(e: ApiEmployee) {
  selected.value = e
  faceApprover.value = null
  message.value = null
  error.value = null
}

/** 承認者が決まったら承認を頼む */
async function approveBy(approverId: string, method: FaceApproverMethod) {
  const target = selected.value!
  try {
    await approveFaceByEmployee(target.id, approverId, method, target.face_embedding_at!, props.scope)
    message.value = `${target.name}さんの顔を承認しました`
    selected.value = null
    // 承認した顔をこの端末の顔データにも入れる (次の顔認証から本人確認に使える)
    void faceSync({ force: true, scope: props.scope }).catch(() => {})
    await load()
  }
  catch (e) {
    const code = apiErrorCode(e)
    error.value = (code ? APPROVE_ERRORS[code] : undefined)
      ?? (failureStatus(e) === 409
        ? 'その間に登録し直されたか、承認されました。一覧を読み直してください'
        : `承認できませんでした (${e instanceof Error ? e.message : String(e)})`)
    if (method === 'vein') await veinSerial.say('FAILED').catch(() => {})
  }
}

/** 運行管理者が指を置いて照合し、承認者が決まったら承認を頼む。ボタンは人を選んだときだけ出て、照合の間は押せない */
async function approveByVein() {
  busy.value = true
  again.value = false
  error.value = null
  message.value = null
  try {
    await veinSerial.say('PLACE')
    const moduleId = await veinSerial.identify(() => { again.value = true })
    const approver = moduleId === null
      ? undefined
      : (await loadVeinModuleEntries()).find(e => e.moduleId === moduleId)
    if (!approver) {
      error.value = '指静脈が一致しませんでした。運行管理者がもう一度置いてください'
      await veinSerial.say('FAILED').catch(() => {})
      return
    }
    if (!approver.approved) {
      error.value = '指を置いた人の指静脈が未承認です。承認済みの運行管理者が置いてください'
      await veinSerial.say('FAILED').catch(() => {})
      return
    }
    await approveBy(approver.employeeId, 'vein')
  }
  catch (e) {
    error.value = `指静脈を読めませんでした (${e instanceof Error ? e.message : String(e)})`
    await veinSerial.say('FAILED').catch(() => {})
  }
  finally {
    busy.value = false
  }
}

function pickFace(e: ApiEmployee) {
  message.value = null
  error.value = null
  faceApprover.value = e
}

/** 顔が一致した運行管理者で承認を頼む */
async function onFaceVerified() {
  const approver = faceApprover.value!
  faceApprover.value = null
  busy.value = true
  try {
    await approveBy(approver.id, 'face')
  }
  finally {
    busy.value = false
  }
}

function versionOf(e: ApiEmployee): string {
  const d = new Date(e.face_embedding_at!)
  return Number.isNaN(d.getTime()) ? e.face_embedding_at! : d.toLocaleString('ja-JP')
}
</script>

<template>
  <div class="bg-white rounded-2xl p-4 shadow-sm">
    <h2 class="text-lg font-semibold text-gray-700 mb-3">未承認の顔</h2>
    <p v-if="loading" class="text-sm text-gray-500">読み込み中...</p>
    <p v-else-if="listError" data-testid="face-pending-list-error" class="text-sm text-red-600">{{ listError }}</p>
    <template v-else>
      <p v-if="!pending.length" data-testid="face-pending-empty" class="text-sm text-gray-500">未承認の登録はありません</p>
      <ul v-else class="divide-y border rounded-xl">
        <li v-for="p in pending" :key="p.id">
          <button
            data-testid="face-pending-row"
            class="w-full text-left px-3 py-2 text-sm"
            :class="selected?.id === p.id ? 'bg-blue-50' : 'hover:bg-gray-50'"
            @click="select(p)"
          >
            <span class="font-medium">{{ p.name }}</span>
            <span class="ml-2 text-gray-500">{{ versionOf(p) }} 登録</span>
          </button>
        </li>
      </ul>
      <div v-if="selected" class="mt-4" data-testid="face-pending-selected">
        <div class="flex items-center gap-3 mb-2">
          <EmployeeFacePhoto :key="selected.id" :employee-id="selected.id" :has-photo="!!selected.face_photo_url" :scope="scope" />
          <p class="text-sm text-gray-700">{{ selected.name }}さんの顔を承認します。写真が本人か確かめてから、運行管理者が指か顔で確かめてください</p>
        </div>
        <template v-if="faceApprover">
          <p class="mb-2 text-sm text-gray-700" data-testid="face-pending-approver-name">
            <span class="font-semibold text-gray-900">{{ faceApprover.name }}</span>さんの顔を確かめます
          </p>
          <FaceIdentityOption
            :employee="faceApprover"
            :log-context="{ screen: 'face-pending', scope }"
            :label="`${faceApprover.name}さんの顔で承認`"
            back-label="選び直す"
            auto
            @verified="onFaceVerified"
            @back="faceApprover = null"
          />
        </template>
        <template v-else>
          <button
            data-testid="face-pending-approve-vein"
            :disabled="busy || !veinSerial.isConnected.value"
            class="w-full px-4 py-4 bg-emerald-600 text-white rounded-2xl text-lg font-bold disabled:opacity-50"
            @click="approveByVein"
          >
            {{ busy ? (again ? 'もう一度置いてください…' : '指を置いてください…') : '運行管理者の指で承認' }}
          </button>
          <div class="mt-3 rounded-xl border border-dashed border-gray-200 p-2" data-testid="face-pending-face-list">
            <p class="mb-2 text-sm font-semibold text-gray-700">運行管理者の顔で承認 (自分を選ぶ)</p>
            <p v-if="!faceManagers.length" data-testid="face-pending-face-list-empty" class="text-sm text-gray-500">顔が承認済みの運行管理者はいません</p>
            <div v-else class="flex flex-col gap-2 max-h-60 overflow-y-auto">
              <button
                v-for="m in faceManagers"
                :key="m.id"
                data-testid="face-pending-face-pick"
                :disabled="busy"
                class="flex items-baseline justify-between gap-2 px-3 py-2 rounded-lg border border-gray-200 bg-white text-left hover:bg-blue-50 disabled:opacity-50"
                @click="pickFace(m)"
              >
                <span class="font-medium text-gray-900">{{ m.name }}</span>
                <span class="text-sm text-gray-500 tabular-nums">{{ m.code }}</span>
              </button>
            </div>
          </div>
        </template>
      </div>
    </template>
    <p v-if="message" data-testid="face-pending-message" class="mt-3 text-sm text-blue-700">{{ message }}</p>
    <p v-if="error" data-testid="face-pending-error" class="mt-3 text-sm text-red-600">{{ error }}</p>
    <div class="mt-4 grid grid-cols-2 gap-3">
      <button class="px-4 py-3 rounded-xl border border-gray-300 text-gray-700 font-medium" @click="load">読み直す</button>
      <button class="px-4 py-3 rounded-xl bg-blue-600 text-white font-medium" @click="emit('close')">{{ closeLabel }}</button>
    </div>
  </div>
</template>
