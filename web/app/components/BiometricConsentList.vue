<script setup lang="ts">
/**
 * 生体認証符号・体温・血圧の取扱いへの同意の記録の表 (管理者だけ)。
 *
 * 指静脈の登録のたびに同意の画面 (`BiometricConsent`) で同意を取り、vein-worker が登録ごとに 1 行残す。監査で
 * 「誰がいつどの文面に同意したか」を示すため、新しい順に表で並べる (`GET /api/vein/consents`)。
 * 読めるのは管理者でログインしたときだけ (席の鍵では読めない)。`/admin/biometric-consents` と
 * 運行管理者の画面の「同意の記録」タブの両方から使う。API の初期化 (`initApi`) は置き場の側でする。
 *
 * 絞り込んでいないときは、同意の行が 1 つも無い社員 (= 同意がまだの人) も並べる。同意は静脈登録のたびに取るので、
 * 同意の画面ができる前に登録した人と、まだ登録していない人がここに出る。
 * 退職した人は除く。退職日 (`retire_date`、大石は一番星から同期) が今日以前の人と、退職日が入る前から
 * 名前に「退職」と書いて残している人の両方を除く。
 */
import { getEmployees, listBiometricConsents, type ApiBiometricConsent } from '~/utils/api'
import type { ApiEmployee } from '~/types'
import { BIOMETRIC_CONSENT_VERSION } from '~/utils/biometric-consent'

const props = defineProps<{
  /** その社員だけに絞る */
  employeeId?: string
}>()

const { isAuthenticated, user } = useAuth()

/** 表に出す件数 (サーバーの上限) */
const LIMIT = 1000

const isAdmin = computed(() => isAuthenticated.value && user.value?.role === 'admin')

const consents = ref<ApiBiometricConsent[]>([])
const employees = ref<ApiEmployee[]>([])

/** 名前に退職と書いて残している社員 (例: 「山田 太郎(2023.2.27退職)」) */
const RETIRED_MARK = '退職'

/** 退職日が今日以前か、名前に退職と書いてあるか */
function isRetired(e: ApiEmployee, today: string): boolean {
  return (!!e.retire_date && e.retire_date <= today) || e.name.includes(RETIRED_MARK)
}

/** 同意の行が 1 つも無い社員 (退職した人を除く。社員番号の順) */
const notConsented = computed(() => {
  const agreed = new Set(consents.value.map(c => c.employee_id))
  const today = new Date().toLocaleDateString('sv-SE')
  return employees.value
    .filter(e => !agreed.has(e.id) && !isRetired(e, today))
    .sort((a, b) => (a.code ?? '').localeCompare(b.code ?? '', 'ja', { numeric: true }))
})
const loading = ref(false)
const loadError = ref<string | null>(null)

async function load(): Promise<void> {
  loading.value = true
  loadError.value = null
  try {
    const [rows, emps] = await Promise.all([
      listBiometricConsents({ employeeId: props.employeeId || undefined, limit: LIMIT }),
      props.employeeId ? Promise.resolve([]) : getEmployees(),
    ])
    consents.value = rows
    employees.value = emps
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
watch(isAdmin, (ok) => {
  if (ok) void load()
}, { immediate: true })
</script>

<template>
  <div v-if="!isAdmin" data-testid="bc-not-admin" class="rounded-2xl bg-white p-6 text-sm text-red-600 shadow-sm">
    管理者でログインしてください
  </div>

  <div v-else class="space-y-4">
  <section v-if="!loading && !loadError && !employeeId" data-testid="bc-pending" class="rounded-2xl bg-white p-6 shadow-sm">
    <h2 class="mb-2 text-sm font-semibold text-gray-700">同意がまだの人 ({{ notConsented.length }} 人)</h2>
    <p v-if="notConsented.length === 0" data-testid="bc-pending-none" class="text-sm text-gray-500">全員が同意しています</p>
    <template v-else>
      <p class="mb-2 text-xs text-gray-500">指静脈を登録し直すと、その場で同意の画面が出ます。</p>
      <table class="w-full text-left text-sm">
        <thead class="text-gray-500">
          <tr>
            <th class="py-1 pr-2 font-medium">社員番号</th>
            <th class="py-1 font-medium">氏名</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="e in notConsented" :key="e.id" data-testid="bc-pending-row" class="border-t border-gray-100">
            <td class="py-2 pr-2">{{ e.code || '-' }}</td>
            <td class="py-2">{{ e.name }}</td>
          </tr>
        </tbody>
      </table>
    </template>
  </section>

  <section class="rounded-2xl bg-white p-6 shadow-sm">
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
</template>
