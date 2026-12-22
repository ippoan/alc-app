<script setup lang="ts">
import type { ApiEmployee } from '~/types'
import type { RequestTokenScope } from '~/utils/api'
import { getEmployees, createEmployee, updateEmployee, deleteEmployee, uploadFacePhoto, updateEmployeeFace, approveFace, rejectFace, getTenkoCallDrivers, getPendingVeinTemplates, getApprovedVeinTemplates, getPendingVeinModuleTemplates, approveVeinTemplate, deleteVeinTemplate, type ApiVeinPendingModule, type TenkoCallDriver } from '~/utils/api'
import { failureStatus } from '~/utils/employee-lookup-messages'
import { veinDeviceLabel } from '~/utils/vein-device-label'
import { getRawFaceDescriptor, getAllDescriptorsWithTimestamp } from '~/utils/face-db'
import { FACE_MODEL_VERSION } from '~/composables/useFaceDetection'
import { reportFaceEvent } from '~/utils/face-event'

const props = withDefaults(defineProps<{
  /**
   * 乗務員の一覧を読む鍵。既定は管理画面の口 (`'admin'`)。運行管理者の画面は席の鍵 (`'manager-device'`) —
   * 管理者ログインの無い席の PC で `'admin'` はキオスクの鍵へ落ち、席の機体ではキオスクの鍵が取れずに失敗するため
   */
  scope?: RequestTokenScope
}>(), { scope: 'admin' })

const employees = ref<ApiEmployee[]>([])
const tenkoDrivers = ref<TenkoCallDriver[]>([])
const isLoading = ref(false)
const error = ref<string | null>(null)

const ROLES = [
  { value: 'driver', label: '運行者' },
  { value: 'manager', label: '運行管理者' },
  { value: 'admin', label: 'システム管理者' },
] as const

// 絞り込み (空文字は「すべて」)。営業所は社員の部門名 (`department`) で、部門を持つ人が居ないテナントでは欄も列も出さない
const NO_DEPARTMENT = '\0none'
const departmentFilter = ref('')
const roleFilter = ref('')
const departments = computed(() =>
  [...new Set(employees.value.flatMap(e => e.department ? [e.department] : []))].sort((a, b) => a.localeCompare(b, 'ja')),
)
const shownEmployees = computed(() => employees.value.filter(e =>
  (!departmentFilter.value || (e.department || NO_DEPARTMENT) === departmentFilter.value)
  && (!roleFilter.value || (e.role as string[]).includes(roleFilter.value)),
))

// 新規登録フォーム
const showForm = ref(false)
const newName = ref('')
const newCode = ref('')
const newRole = ref<string[]>(['driver'])
const isSaving = ref(false)

// 編集
const editingId = ref<string | null>(null)
const editName = ref('')
const editCode = ref('')
const editRole = ref<string[]>(['driver'])
const isUpdating = ref(false)

// 削除確認
const deletingId = ref<string | null>(null)
const isDeleting = ref(false)

// 顔登録
const faceRegEmployee = ref<ApiEmployee | null>(null)
const faceRegUploading = ref(false)

// ローカル顔データ (IndexedDB)
const localFaceIds = ref(new Set<string>())
const syncingId = ref<string | null>(null)

async function handleCreate() {
  if (!newName.value.trim() || !newCode.value.trim()) return
  isSaving.value = true
  error.value = null
  try {
    await createEmployee({ code: newCode.value.trim(), name: newName.value.trim(), role: newRole.value })
    newName.value = ''
    newCode.value = ''
    newRole.value = ['driver']
    showForm.value = false
    await fetchData()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '登録エラー'
  } finally {
    isSaving.value = false
  }
}

function startEdit(emp: ApiEmployee) {
  editingId.value = emp.id
  editName.value = emp.name
  editCode.value = emp.code || ''
  editRole.value = [...emp.role]
  deletingId.value = null
}

function cancelEdit() {
  editingId.value = null
}

async function handleUpdate() {
  if (!editingId.value || !editName.value.trim()) return
  isUpdating.value = true
  error.value = null
  try {
    await updateEmployee(editingId.value, {
      name: editName.value.trim(),
      code: editCode.value.trim() || null,
      role: editRole.value,
    })
    editingId.value = null
    await fetchData()
  } catch (e) {
    if (e instanceof Error && e.message.includes('409')) {
      error.value = 'この社員番号は既に使用されています'
    } else {
      error.value = e instanceof Error ? e.message : '更新エラー'
    }
  } finally {
    isUpdating.value = false
  }
}

async function handleDelete(id: string) {
  isDeleting.value = true
  error.value = null
  try {
    await deleteEmployee(id)
    deletingId.value = null
    await fetchData()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '削除エラー'
  } finally {
    isDeleting.value = false
  }
}

function startFaceReg(emp: ApiEmployee) {
  faceRegEmployee.value = emp
  editingId.value = null
  deletingId.value = null
}

function closeFaceReg() {
  faceRegEmployee.value = null
}

async function onFaceRegistered(snapshot: Blob | null) {
  if (!faceRegEmployee.value) return
  const employeeId = faceRegEmployee.value.id
  error.value = null

  faceRegUploading.value = true
  try {
    let url: string | undefined
    if (snapshot) {
      url = await uploadFacePhoto(snapshot)
    }
    const embedding = await getRawFaceDescriptor(faceRegEmployee.value.id)
    await updateEmployeeFace(faceRegEmployee.value.id, url, embedding ?? undefined, FACE_MODEL_VERSION)
    reportFaceEvent({ kind: 'enroll', result: 'success', employee_id: employeeId, screen: 'admin' })
  } catch (e) {
    error.value = e instanceof Error ? e.message : '顔写真アップロードエラー'
    reportFaceEvent({ kind: 'enroll', result: 'failure', employee_id: employeeId, screen: 'admin' })
  } finally {
    faceRegUploading.value = false
  }

  // 2秒後に自動で閉じてリロード
  setTimeout(async () => {
    faceRegEmployee.value = null
    await fetchData()
  }, 2000)
}

async function fetchLocalFaceData() {
  try {
    const records = await getAllDescriptorsWithTimestamp()
    localFaceIds.value = new Set(records.map(r => r.employeeId))
  } catch {
    // IndexedDB 読み取り失敗は無視
  }
}

async function handleSyncToServer(emp: ApiEmployee) {
  syncingId.value = emp.id
  error.value = null
  try {
    const embedding = await getRawFaceDescriptor(emp.id)
    if (!embedding) {
      error.value = 'ローカルに顔データが見つかりません'
      return
    }
    await updateEmployeeFace(emp.id, undefined, embedding, FACE_MODEL_VERSION)
    await fetchData()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '同期エラー'
  } finally {
    syncingId.value = null
  }
}

function faceStatus(emp: ApiEmployee): 'approved' | 'pending' | 'rejected' | 'local' | 'none' {
  if (emp.face_approval_status === 'approved') return 'approved'
  if (emp.face_approval_status === 'pending') return 'pending'
  if (emp.face_approval_status === 'rejected') return 'rejected'
  if (localFaceIds.value.has(emp.id)) return 'local'
  return 'none'
}

const approvingId = ref<string | null>(null)

async function handleApprove(id: string) {
  approvingId.value = id
  error.value = null
  try {
    await approveFace(id)
    await fetchData()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '承認エラー'
  } finally {
    approvingId.value = null
  }
}

async function handleReject(id: string) {
  approvingId.value = id
  error.value = null
  try {
    await rejectFace(id)
    await fetchData()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '却下エラー'
  } finally {
    approvingId.value = null
  }
}

// 「携帯で点呼」の携帯の登録を開いている乗務員 (Refs ippoan/alc-app#1237)。サーバーは管理者だけを受けるので、管理者にだけ出す
const phoneEmployee = ref<ApiEmployee | null>(null)

// 指静脈の承認 (Refs ippoan/alc-app#436)。登録は管理者が承認するまで照合に使われない。
// 承認待ちの一覧は管理者のログインでしか取れない (端末の鍵や他の役割では 403) ので、管理者のときだけ呼ぶ
const { user } = useAuth()
const isAdmin = computed(() => user.value?.role === 'admin')
// employee_id → 一覧で見た版 (updated_at)。承認はこの版を指定する
const pendingVein = ref(new Map<string, string>())
// 承認済みの指静脈がある employee_id。削除は乗務員の削除と同じ 2 段で確かめる (確認中の行は別に持つ)
const approvedVein = ref(new Set<string>())
// 端末ごとの記録の承認待ち (employee_id → その人の端末の分)。乗務員の記録は承認済みで、その端末で撮った分だけ待っている。
// 運行管理者が席で承認できない人 (本人が唯一の運行管理者だと自己承認になる) の分もここから承認する
const pendingVeinDevices = ref(new Map<string, ApiVeinPendingModule[]>())
const { keyLabelOf } = useDeviceNames()
const veinDeletingId = ref<string | null>(null)

async function handleVeinDecision(id: string, decide: () => Promise<void>) {
  approvingId.value = id
  error.value = null
  let message: string | null = null
  try {
    await decide()
  } catch (e) {
    message = failureStatus(e) === 409
      ? '登録が更新されました。もう一度確認してください'
      : e instanceof Error ? e.message : '指静脈の承認エラー'
  }
  await fetchData()
  if (message) error.value = message
  approvingId.value = null
}

function handleVeinApprove(id: string) {
  return handleVeinDecision(id, () => approveVeinTemplate(id, pendingVein.value.get(id)!))
}

function handleVeinDeviceApprove(p: ApiVeinPendingModule) {
  return handleVeinDecision(p.employee_id, () => approveVeinTemplate(p.employee_id, p.updated_at, p.device_id))
}

function handleVeinReject(id: string) {
  return handleVeinDecision(id, () => deleteVeinTemplate(id))
}

function handleVeinDelete(id: string) {
  veinDeletingId.value = null
  return handleVeinDecision(id, () => deleteVeinTemplate(id))
}

// employee_code でマッチ
const tenkoDriverMap = computed(() => {
  const map = new Map<string, TenkoCallDriver>()
  for (const d of tenkoDrivers.value) {
    if (d.employee_code) map.set(d.employee_code, d)
  }
  return map
})

function getTenkoDriver(emp: ApiEmployee): TenkoCallDriver | undefined {
  if (!emp.code) return undefined
  return tenkoDriverMap.value.get(emp.code)
}

async function fetchData() {
  isLoading.value = true
  error.value = null
  try {
    const [emps, drivers, veins, approved, modules] = await Promise.all([
      getEmployees(props.scope),
      getTenkoCallDrivers().catch(() => [] as TenkoCallDriver[]),
      // 取れなくても乗務員の一覧は出す (承認待ち・承認済みが出ないだけ)
      isAdmin.value ? getPendingVeinTemplates().catch(() => []) : [],
      isAdmin.value ? getApprovedVeinTemplates().catch(() => []) : [],
      isAdmin.value ? getPendingVeinModuleTemplates('admin').catch(() => [] as ApiVeinPendingModule[]) : [],
    ])
    employees.value = emps
    tenkoDrivers.value = drivers
    pendingVein.value = new Map(veins.map(v => [v.employee_id, v.updated_at]))
    approvedVein.value = new Set(approved.map(v => v.employee_id))
    const devices = new Map<string, ApiVeinPendingModule[]>()
    for (const m of modules) {
      if (!m.device_id) continue
      devices.set(m.employee_id, [...(devices.get(m.employee_id) ?? []), m])
    }
    pendingVeinDevices.value = devices
  } catch (e) {
    error.value = e instanceof Error ? e.message : '取得エラー'
  } finally {
    isLoading.value = false
  }
  await fetchLocalFaceData()
}

function formatDate(iso: string) {
  return new Date(iso).toLocaleString('ja-JP', {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit',
  })
}

const faceRegisteredCount = computed(() =>
  employees.value.filter(e => e.face_approval_status === 'approved').length
)

const facePendingCount = computed(() =>
  employees.value.filter(e => e.face_approval_status === 'pending').length
)

const localOnlyCount = computed(() =>
  employees.value.filter(e => faceStatus(e) === 'local').length
)

const nfcLinkedCount = computed(() =>
  employees.value.filter(e => e.nfc_id).length
)

onMounted(() => fetchData())
</script>

<template>
  <div>
    <!-- 顔登録モーダル -->
    <div
      v-if="faceRegEmployee"
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
      @click.self="closeFaceReg"
    >
      <div class="bg-white rounded-2xl shadow-xl w-full max-w-md mx-4 p-6">
        <div class="flex items-center justify-between mb-4">
          <h3 class="text-lg font-semibold text-gray-800">
            顔登録: {{ faceRegEmployee.name }}
          </h3>
          <button
            class="text-gray-400 hover:text-gray-600 text-xl leading-none"
            @click="closeFaceReg"
          >
            &times;
          </button>
        </div>

        <FaceAuth
          :employee-id="faceRegEmployee.id"
          mode="register"
          @registered="onFaceRegistered"
          @cancel="closeFaceReg"
        />

        <p v-if="faceRegUploading" class="mt-3 text-sm text-blue-600 text-center">
          写真アップロード中...
        </p>
      </div>
    </div>

    <EmployeePhones v-if="phoneEmployee" :key="phoneEmployee.id" :employee="phoneEmployee" @close="phoneEmployee = null" />

    <!-- サマリ -->
    <div class="bg-white rounded-xl p-4 shadow-sm mb-4">
      <div class="flex items-center gap-6 text-sm text-gray-600">
        <span>登録数: <strong class="text-gray-800">{{ employees.length }}</strong> 名</span>
        <span>顔承認済: <strong class="text-green-700">{{ faceRegisteredCount }}</strong></span>
        <span v-if="facePendingCount > 0" class="text-yellow-700">承認待ち: <strong>{{ facePendingCount }}</strong></span>
        <span v-if="pendingVein.size > 0" class="text-yellow-700">指静脈の承認待ち: <strong>{{ pendingVein.size }}</strong></span>
        <span v-if="pendingVeinDevices.size > 0" class="text-yellow-700">端末の分の指静脈の承認待ち: <strong>{{ pendingVeinDevices.size }}</strong></span>
        <span v-if="localOnlyCount > 0" class="text-yellow-700">ローカルのみ: <strong>{{ localOnlyCount }}</strong></span>
        <span>NFC紐付: <strong class="text-blue-700">{{ nfcLinkedCount }}</strong></span>
        <div class="ml-auto flex gap-2">
          <button
            class="px-3 py-1.5 bg-green-600 text-white rounded-lg text-sm hover:bg-green-700 transition-colors"
            @click="showForm = !showForm"
          >
            {{ showForm ? '閉じる' : '+ 新規登録' }}
          </button>
          <button
            class="px-3 py-1.5 bg-blue-600 text-white rounded-lg text-sm hover:bg-blue-700 transition-colors"
            @click="fetchData"
          >
            更新
          </button>
        </div>
      </div>
    </div>

    <!-- 新規登録フォーム -->
    <div v-if="showForm" class="bg-white rounded-xl p-4 shadow-sm mb-4">
      <h3 class="text-sm font-medium text-gray-700 mb-3">乗務員を登録</h3>
      <div class="flex gap-3 items-end">
        <div class="flex-1">
          <label class="block text-xs text-gray-500 mb-1">社員番号</label>
          <input
            v-model="newCode"
            type="text"
            placeholder="001"
            class="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
        </div>
        <div class="flex-1">
          <label class="block text-xs text-gray-500 mb-1">名前</label>
          <input
            v-model="newName"
            type="text"
            placeholder="山田 太郎"
            class="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
        </div>
        <div class="flex items-end gap-2">
          <div>
            <label class="block text-xs text-gray-500 mb-1">役割</label>
            <div class="flex gap-2">
              <label v-for="r in ROLES" :key="r.value" class="flex items-center gap-1 text-xs cursor-pointer">
                <input type="checkbox" :value="r.value" v-model="newRole" class="rounded">
                {{ r.label }}
              </label>
            </div>
          </div>
          <button
            :disabled="!newName.trim() || !newCode.trim() || newRole.length === 0 || isSaving"
            class="px-4 py-2 bg-green-600 text-white rounded-lg text-sm hover:bg-green-700 transition-colors disabled:opacity-50"
            @click="handleCreate"
          >
            {{ isSaving ? '登録中...' : '登録' }}
          </button>
        </div>
      </div>
      <p class="mt-2 text-xs text-gray-400">NFC カードは測定端末でタッチして紐付けます</p>
    </div>

    <!-- エラー -->
    <div v-if="error" class="bg-red-50 text-red-700 p-3 rounded-lg mb-4 text-sm">
      {{ error }}
    </div>

    <!-- ローディング -->
    <div v-if="isLoading" class="text-center py-8 text-gray-500">
      読み込み中...
    </div>

    <!-- テーブル -->
    <div v-else-if="employees.length > 0" class="bg-white rounded-xl shadow-sm overflow-hidden">
      <!-- 絞り込み -->
      <div class="flex flex-wrap items-center gap-4 px-4 py-3 border-b border-gray-100 text-sm text-gray-600">
        <label v-if="departments.length > 0" class="flex items-center gap-2">
          営業所
          <select
            v-model="departmentFilter"
            data-testid="employee-department-filter"
            class="px-3 py-1.5 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            <option value="">すべて</option>
            <option v-for="d in departments" :key="d" :value="d">{{ d }}</option>
            <option :value="NO_DEPARTMENT">未設定</option>
          </select>
        </label>
        <label class="flex items-center gap-2">
          役割
          <select
            v-model="roleFilter"
            data-testid="employee-role-filter"
            class="px-3 py-1.5 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            <option value="">すべて</option>
            <option v-for="r in ROLES" :key="r.value" :value="r.value">{{ r.label }}</option>
          </select>
        </label>
        <span data-testid="employee-shown-count">表示: <strong class="text-gray-800">{{ shownEmployees.length }}</strong> 名</span>
      </div>
      <div class="overflow-x-auto">
        <table class="w-full text-sm">
          <thead class="bg-gray-50 text-gray-600">
            <tr>
              <th class="px-4 py-3 text-left font-medium">社員番号</th>
              <th class="px-4 py-3 text-left font-medium">名前</th>
              <th v-if="departments.length > 0" class="px-4 py-3 text-left font-medium">営業所</th>
              <th class="px-4 py-3 text-left font-medium">役割</th>
              <th class="px-4 py-3 text-center font-medium">NFC</th>
              <th class="px-4 py-3 text-center font-medium">顔登録</th>
              <th class="px-4 py-3 text-center font-medium">中間点呼</th>
              <th class="px-4 py-3 text-left font-medium">登録日</th>
              <th class="px-4 py-3 text-center font-medium">操作</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-gray-100">
            <tr v-for="emp in shownEmployees" :key="emp.id" class="hover:bg-gray-50">
              <!-- 編集モード -->
              <template v-if="editingId === emp.id">
                <td class="px-4 py-3">
                  <input
                    v-model="editCode"
                    type="text"
                    placeholder="001"
                    class="w-full px-2 py-1 border border-gray-300 rounded text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 font-mono"
                  >
                </td>
                <td class="px-4 py-3">
                  <input
                    v-model="editName"
                    type="text"
                    placeholder="名前"
                    class="w-full px-2 py-1 border border-gray-300 rounded text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                    @keyup.enter="handleUpdate"
                  >
                </td>
                <td v-if="departments.length > 0" class="px-4 py-3 text-gray-600">{{ emp.department || '-' }}</td>
                <td class="px-4 py-3">
                  <div class="flex flex-col gap-1">
                    <label v-for="r in ROLES" :key="r.value" class="flex items-center gap-1 text-xs cursor-pointer">
                      <input type="checkbox" :value="r.value" v-model="editRole" class="rounded">
                      {{ r.label }}
                    </label>
                  </div>
                </td>
                <td class="px-4 py-3 text-center">
                  <span
                    v-if="emp.nfc_id"
                    class="inline-block px-2 py-1 rounded-full text-xs font-medium bg-blue-100 text-blue-800"
                  >済</span>
                  <span v-else class="inline-block px-2 py-1 rounded-full text-xs font-medium bg-gray-100 text-gray-500">未</span>
                </td>
                <td class="px-4 py-3 text-center">
                  <span
                    v-if="faceStatus(emp) === 'approved'"
                    class="inline-block px-2 py-1 rounded-full text-xs font-medium bg-green-100 text-green-800"
                  >承認済</span>
                  <span
                    v-else-if="faceStatus(emp) === 'pending'"
                    class="inline-block px-2 py-1 rounded-full text-xs font-medium bg-yellow-100 text-yellow-800"
                  >承認待ち</span>
                  <span
                    v-else-if="faceStatus(emp) === 'rejected'"
                    class="inline-block px-2 py-1 rounded-full text-xs font-medium bg-red-100 text-red-800"
                  >却下</span>
                  <span
                    v-else-if="faceStatus(emp) === 'local'"
                    class="inline-block px-2 py-1 rounded-full text-xs font-medium bg-yellow-100 text-yellow-800"
                  >ローカルのみ</span>
                  <span v-else class="inline-block px-2 py-1 rounded-full text-xs font-medium bg-orange-100 text-orange-800">未登録</span>
                </td>
                <td class="px-4 py-3 text-center">
                  <template v-if="getTenkoDriver(emp)">
                    <span class="text-xs font-mono text-gray-600">{{ getTenkoDriver(emp)!.phone_number }}</span>
                  </template>
                  <span v-else class="text-xs text-gray-400">-</span>
                </td>
                <td class="px-4 py-3 text-gray-600">{{ formatDate(emp.created_at) }}</td>
                <td class="px-4 py-3 text-center">
                  <div class="flex justify-center gap-1">
                    <button
                      :disabled="!editName.trim() || isUpdating"
                      class="px-2 py-1 bg-blue-600 text-white rounded text-xs hover:bg-blue-700 disabled:opacity-50"
                      @click="handleUpdate"
                    >
                      {{ isUpdating ? '保存中...' : '保存' }}
                    </button>
                    <button
                      class="px-2 py-1 bg-gray-200 text-gray-700 rounded text-xs hover:bg-gray-300"
                      @click="cancelEdit"
                    >
                      取消
                    </button>
                  </div>
                </td>
              </template>

              <!-- 通常表示 -->
              <template v-else>
                <td class="px-4 py-3 text-gray-800 font-mono">{{ emp.code || '-' }}</td>
                <td class="px-4 py-3 text-gray-800 font-medium">{{ emp.name }}</td>
                <td v-if="departments.length > 0" class="px-4 py-3 text-gray-600">{{ emp.department || '-' }}</td>
                <td class="px-4 py-3">
                  <div class="flex flex-wrap gap-1">
                    <span
                      v-for="r in emp.role" :key="r"
                      class="inline-block px-1.5 py-0.5 rounded text-xs font-medium"
                      :class="{
                        'bg-gray-100 text-gray-700': r === 'driver',
                        'bg-blue-100 text-blue-800': r === 'manager',
                        'bg-purple-100 text-purple-800': r === 'admin',
                      }"
                    >{{ ROLES.find(x => x.value === r)?.label ?? r }}</span>
                  </div>
                </td>
                <td class="px-4 py-3 text-center">
                  <span
                    v-if="emp.nfc_id"
                    class="inline-block px-2 py-1 rounded-full text-xs font-medium bg-blue-100 text-blue-800"
                  >済</span>
                  <span v-else class="inline-block px-2 py-1 rounded-full text-xs font-medium bg-gray-100 text-gray-500">未</span>
                </td>
                <td class="px-4 py-3 text-center">
                  <span
                    v-if="faceStatus(emp) === 'approved'"
                    class="inline-block px-2 py-1 rounded-full text-xs font-medium bg-green-100 text-green-800"
                  >承認済</span>
                  <span
                    v-else-if="faceStatus(emp) === 'pending'"
                    class="inline-block px-2 py-1 rounded-full text-xs font-medium bg-yellow-100 text-yellow-800"
                  >承認待ち</span>
                  <span
                    v-else-if="faceStatus(emp) === 'rejected'"
                    class="inline-block px-2 py-1 rounded-full text-xs font-medium bg-red-100 text-red-800"
                  >却下</span>
                  <span
                    v-else-if="faceStatus(emp) === 'local'"
                    class="inline-block px-2 py-1 rounded-full text-xs font-medium bg-yellow-100 text-yellow-800"
                  >ローカルのみ</span>
                  <span v-else class="inline-block px-2 py-1 rounded-full text-xs font-medium bg-orange-100 text-orange-800">未登録</span>
                  <!-- 登録のとき撮った写真。承認待ちは出たときに読み、承認済・却下は「写真」を押したときに読む (Refs #975) -->
                  <div v-if="['pending', 'approved', 'rejected'].includes(faceStatus(emp))" class="mt-1">
                    <EmployeeFacePhoto :employee-id="emp.id" :has-photo="!!emp.face_photo_url" :auto="faceStatus(emp) === 'pending'" />
                  </div>
                </td>
                <td class="px-4 py-3 text-center">
                  <template v-if="getTenkoDriver(emp)">
                    <span class="text-xs font-mono text-gray-600">{{ getTenkoDriver(emp)!.phone_number }}</span>
                  </template>
                  <span v-else class="text-xs text-gray-400">-</span>
                </td>
                <td class="px-4 py-3 text-gray-600">{{ formatDate(emp.created_at) }}</td>
                <td class="px-4 py-3 text-center">
                  <div class="flex justify-center gap-1">
                    <button
                      v-if="faceStatus(emp) === 'local'"
                      :disabled="syncingId === emp.id"
                      class="px-2 py-1 text-yellow-700 hover:bg-yellow-50 rounded text-xs"
                      @click="handleSyncToServer(emp)"
                    >
                      {{ syncingId === emp.id ? '同期中...' : '同期' }}
                    </button>
                    <button
                      v-if="faceStatus(emp) === 'pending'"
                      :disabled="approvingId === emp.id"
                      class="px-2 py-1 text-green-700 hover:bg-green-50 rounded text-xs font-medium"
                      @click="handleApprove(emp.id)"
                    >
                      承認
                    </button>
                    <button
                      v-if="faceStatus(emp) === 'pending'"
                      :disabled="approvingId === emp.id"
                      class="px-2 py-1 text-red-600 hover:bg-red-50 rounded text-xs"
                      @click="handleReject(emp.id)"
                    >
                      却下
                    </button>
                    <template v-if="pendingVein.has(emp.id)">
                      <button
                        :disabled="approvingId === emp.id"
                        class="px-2 py-1 text-green-700 hover:bg-green-50 rounded text-xs font-medium"
                        @click="handleVeinApprove(emp.id)"
                      >
                        指静脈を承認
                      </button>
                      <button
                        :disabled="approvingId === emp.id"
                        class="px-2 py-1 text-red-600 hover:bg-red-50 rounded text-xs"
                        @click="handleVeinReject(emp.id)"
                      >
                        指静脈を却下
                      </button>
                    </template>
                    <template v-else-if="approvedVein.has(emp.id)">
                      <button
                        v-for="p in pendingVeinDevices.get(emp.id) ?? []"
                        :key="p.device_id"
                        :disabled="approvingId === emp.id"
                        data-testid="vein-device-approve"
                        class="px-2 py-1 text-green-700 hover:bg-green-50 rounded text-xs font-medium"
                        @click="handleVeinDeviceApprove(p)"
                      >
                        指静脈を承認 ({{ veinDeviceLabel(p.device_id, keyLabelOf(p.device_id)) }} の分)
                      </button>
                      <button
                        v-if="veinDeletingId === emp.id"
                        :disabled="approvingId === emp.id"
                        class="px-2 py-1 bg-red-600 text-white rounded text-xs hover:bg-red-700 disabled:opacity-50"
                        @click="handleVeinDelete(emp.id)"
                      >
                        本当に削除
                      </button>
                      <button
                        v-else
                        :disabled="approvingId === emp.id"
                        class="px-2 py-1 text-red-600 hover:bg-red-50 rounded text-xs"
                        @click="veinDeletingId = emp.id"
                      >
                        指静脈を削除
                      </button>
                    </template>
                    <button
                      class="px-2 py-1 text-green-600 hover:bg-green-50 rounded text-xs"
                      @click="startFaceReg(emp)"
                    >
                      顔登録
                    </button>
                    <button
                      v-if="isAdmin"
                      data-testid="employee-phones-open"
                      class="px-2 py-1 text-blue-600 hover:bg-blue-50 rounded text-xs"
                      @click="phoneEmployee = emp"
                    >
                      携帯で点呼
                    </button>
                    <button
                      class="px-2 py-1 text-blue-600 hover:bg-blue-50 rounded text-xs"
                      @click="startEdit(emp)"
                    >
                      編集
                    </button>
                    <button
                      v-if="deletingId === emp.id"
                      :disabled="isDeleting"
                      class="px-2 py-1 bg-red-600 text-white rounded text-xs hover:bg-red-700 disabled:opacity-50"
                      @click="handleDelete(emp.id)"
                    >
                      {{ isDeleting ? '削除中...' : '本当に削除' }}
                    </button>
                    <button
                      v-else
                      class="px-2 py-1 text-red-600 hover:bg-red-50 rounded text-xs"
                      @click="deletingId = emp.id"
                    >
                      削除
                    </button>
                  </div>
                </td>
              </template>
            </tr>
          </tbody>
        </table>
        <p v-if="shownEmployees.length === 0" class="text-center py-8 text-gray-500">条件に合う乗務員がいません</p>
      </div>
    </div>

    <!-- 空状態 -->
    <div v-else class="text-center py-8 text-gray-500">
      乗務員が登録されていません
    </div>
  </div>
</template>
