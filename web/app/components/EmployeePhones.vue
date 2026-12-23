<script setup lang="ts">
/**
 * 乗務員 1 人の「携帯で点呼」の携帯: 登録・登録済みの一覧・1 台ずつの削除 (管理者だけ。Refs ippoan/alc-app#1237)。
 * 1 人が何台でも登録できる。登録は Chrome から社員アプリへ渡す (`utils/phone-credential.ts`。携帯がこの PC の近くに要る)
 */
import { createEmployeePhoneCode, deleteEmployeePhone, listEmployeePhones, type ApiEmployeePhone } from '~/utils/api'
import { canIssuePhoneCredential, issuePhoneCredential } from '~/utils/phone-credential'

const props = defineProps<{ employee: { id: string, name: string } }>()
const emit = defineEmits<{ close: [] }>()

const phones = ref<ApiEmployeePhone[]>([])
const loaded = ref(false)
const error = ref<string | null>(null)
const notice = ref<string | null>(null)

const statusOf = (e: unknown) => (e as { status?: number })?.status
function failure(e: unknown, action: string): string {
  const status = statusOf(e)
  if (status === 403) return '管理者でログインし直してください'
  if (status === 503) return `${action}。まだ準備中です。時間をおいて、もう一度お試しください`
  return `${action}。通信を確かめて、もう一度お試しください`
}

async function load() {
  error.value = null
  try {
    phones.value = await listEmployeePhones(props.employee.id)
    loaded.value = true
  }
  catch (e) { error.value = failure(e, '登録済みの携帯を読めませんでした') }
}
onMounted(load)

// --- 登録 ---
const canIssue = canIssuePhoneCredential()
const issuing = ref(false)
const abort = new AbortController()

async function register() {
  issuing.value = true
  error.value = notice.value = null
  try {
    // 始める前の一覧。これに無い携帯が増えたら登録できた
    const known = new Set(phones.value.map(p => p.id))
    const { code } = await createEmployeePhoneCode(props.employee.id)
    const accepted = await issuePhoneCredential(code, abort.signal)
    await load()
    const added = phones.value.find(p => !known.has(p.id))
    if (added) notice.value = `${added.label} を登録しました`
    // 一覧を読めなかったときは load が理由を出している
    else if (!error.value) {
      error.value = accepted
        ? '携帯は受け取りましたが、登録を確かめられません。この画面を開き直して、一覧を見てください'
        : '登録できませんでした。携帯をこの PC のそばに置き、両方の Bluetooth をオンにして、もう一度押してください'
    }
  }
  catch (e) { error.value = statusOf(e) === 404 ? '在籍していない人の携帯は登録できません' : failure(e, '登録を始められませんでした') }
  finally { issuing.value = false }
}

onUnmounted(() => abort.abort())

// --- 削除 ---
const confirmingId = ref<string | null>(null)
const deleting = ref(false)
async function remove(phone: ApiEmployeePhone) {
  deleting.value = true
  error.value = notice.value = null
  try {
    await deleteEmployeePhone(phone.id)
    phones.value = phones.value.filter(p => p.id !== phone.id)
    notice.value = `${phone.label} の登録を消しました`
  }
  catch (e) {
    if (statusOf(e) === 404) {
      // 本人が先に消した等
      await load()
      notice.value = 'この携帯の登録は、もう消えています'
    }
    else error.value = failure(e, '消せませんでした')
  }
  finally {
    deleting.value = false
    confirmingId.value = null
  }
}

const formatDate = (iso: string) => new Date(iso).toLocaleString('ja-JP', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
</script>

<template>
  <div data-testid="employee-phones" class="fixed inset-0 z-50 flex items-center justify-center bg-black/50" @click.self="emit('close')">
    <div class="bg-white rounded-2xl shadow-xl w-full max-w-lg mx-4 p-6 max-h-[90vh] overflow-y-auto space-y-4 text-sm text-gray-700">
      <div class="flex items-center justify-between">
        <h3 class="text-lg font-semibold text-gray-800">携帯で点呼: {{ employee.name }}</h3>
        <button data-testid="employee-phones-close" aria-label="閉じる" class="text-gray-400 hover:text-gray-600 text-xl leading-none" @click="emit('close')">&times;</button>
      </div>

      <section class="space-y-2">
        <h4 class="font-medium">登録済みの携帯</h4>
        <p v-if="loaded && phones.length === 0" data-testid="employee-phones-empty" class="text-gray-500">まだありません</p>
        <ul class="divide-y divide-gray-100">
          <li v-for="p in phones" :key="p.id" data-testid="employee-phones-row" class="py-2 flex items-center justify-between gap-2">
            <span>{{ p.label }}<span class="block text-xs text-gray-500">{{ formatDate(p.registered_at) }} に登録</span></span>
            <span v-if="confirmingId === p.id" class="flex items-center gap-2 text-xs">
              この携帯の登録を消しますか？
              <button data-testid="employee-phones-delete-yes" class="px-2 py-1 bg-red-600 text-white rounded disabled:opacity-50" :disabled="deleting" @click="remove(p)">消す</button>
              <button data-testid="employee-phones-delete-no" class="px-2 py-1 border border-gray-300 rounded" :disabled="deleting" @click="confirmingId = null">やめる</button>
            </span>
            <button v-else data-testid="employee-phones-delete" class="px-2 py-1 text-xs text-red-600 hover:bg-red-50 rounded" @click="confirmingId = p.id">削除</button>
          </li>
        </ul>
      </section>

      <section class="space-y-2">
        <button data-testid="employee-phones-register" class="px-3 py-1.5 rounded-lg bg-blue-600 text-white disabled:opacity-50" :disabled="!loaded || !canIssue || issuing" @click="register">
          {{ issuing ? 'Chrome の画面で進めてください...' : '携帯を登録する' }}
        </button>
        <p v-if="!canIssue" data-testid="employee-phones-unsupported" class="text-amber-800">この PC の Chrome では登録できません。Chrome を最新にしてください</p>
        <ol v-else class="list-decimal pl-5 space-y-1">
          <li>{{ employee.name }} さん本人の携帯に「社員アプリ」を入れ、一度開いておく</li>
          <li>携帯とこの PC の Bluetooth をオンにして、携帯をこの PC のそばに置く</li>
          <li>「携帯を登録する」を押し、Chrome が出した QR を携帯のカメラで読む</li>
          <li>携帯で「社員アプリ」を選ぶ</li>
        </ol>
      </section>

      <p v-if="notice" data-testid="employee-phones-notice" class="text-green-700">{{ notice }}</p>
      <p v-if="error" data-testid="employee-phones-error" class="text-red-600">{{ error }}</p>
    </div>
  </div>
</template>
