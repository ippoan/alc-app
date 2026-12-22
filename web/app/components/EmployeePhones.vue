<script setup lang="ts">
/**
 * 乗務員 1 人の「携帯で点呼」の携帯: 登録の QR・登録済みの一覧・1 台ずつの削除 (管理者だけ。Refs ippoan/alc-app#1237)。
 * 1 人が何台でも登録できる。QR は 10 分・1 回だけ使える
 */
import QRCode from 'qrcode'
import { createEmployeePhoneCode, deleteEmployeePhone, listEmployeePhones, type ApiEmployeePhone } from '~/utils/api'
import { phoneTenkoRegisterUrl } from '~/utils/phone-tenko'

const props = defineProps<{ employee: { id: string, name: string } }>()
const emit = defineEmits<{ close: [] }>()

const QR_LIFETIME_MS = 10 * 60_000
const QR_POLL_MS = 3000

const phones = ref<ApiEmployeePhone[]>([])
const loaded = ref(false)
const error = ref<string | null>(null)
const notice = ref<string | null>(null)
let closed = false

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

// --- 登録の QR ---
const qrImage = ref<string | null>(null)
const qrStarting = ref(false)
let pollTimer: ReturnType<typeof setTimeout> | undefined
let limitTimer: ReturnType<typeof setTimeout> | undefined

function closeQr() {
  clearTimeout(pollTimer)
  clearTimeout(limitTimer)
  qrImage.value = null
}

async function startQr() {
  qrStarting.value = true
  error.value = notice.value = null
  try {
    // 始める前の一覧。これに無い携帯が増えたら登録できた
    const known = new Set((await listEmployeePhones(props.employee.id)).map(p => p.id))
    const { code } = await createEmployeePhoneCode(props.employee.id)
    const image = await QRCode.toDataURL(phoneTenkoRegisterUrl(code), { width: 280, margin: 2 })
    if (closed) return
    qrImage.value = image
    pollTimer = setTimeout(() => { void poll(known, image) }, QR_POLL_MS)
    limitTimer = setTimeout(() => {
      closeQr()
      notice.value = '10 分たったので QR を閉じました。登録するときは、もう一度 QR を出してください'
    }, QR_LIFETIME_MS)
  }
  catch (e) { error.value = statusOf(e) === 404 ? '在籍していない人の携帯は登録できません' : failure(e, 'QR を出せませんでした') }
  finally { qrStarting.value = false }
}

async function poll(known: Set<string>, image: string) {
  const now = await listEmployeePhones(props.employee.id).catch(() => null)
  // 待っている間に閉じた・出し直した
  if (qrImage.value !== image) return
  const added = now?.find(p => !known.has(p.id))
  if (now && added) {
    closeQr()
    phones.value = now
    notice.value = `${added.label} を登録しました`
    return
  }
  pollTimer = setTimeout(() => { void poll(known, image) }, QR_POLL_MS)
}

onUnmounted(() => {
  closed = true
  closeQr()
})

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
        <button v-if="!qrImage" data-testid="employee-phones-qr-start" class="px-3 py-1.5 rounded-lg bg-blue-600 text-white disabled:opacity-50" :disabled="qrStarting" @click="startQr">
          {{ qrStarting ? 'QR を作っています...' : '携帯を登録する QR を出す' }}
        </button>
        <div v-else data-testid="employee-phones-qr" class="rounded-lg border border-blue-200 bg-blue-50 p-4 space-y-3">
          <img :src="qrImage" alt="本人の携帯で読む QR" class="w-56 h-56 mx-auto">
          <ol class="list-decimal pl-5 space-y-1">
            <li>{{ employee.name }} さん本人の携帯 (Android 12 以上) で、アプリ「アルコールチェッカー」を開く</li>
            <li>運行者 → ☰ →「QR を読む」で、この QR を読む</li>
            <li>「付近のデバイス」の許可を求められたら、許可を押す</li>
          </ol>
          <p class="font-medium text-amber-800">この QR は 10 分間、1 回だけ使えます。本人以外には見せないでください</p>
          <button data-testid="employee-phones-qr-close" class="px-3 py-1 rounded border border-gray-300 bg-white" @click="closeQr">QR を閉じる</button>
        </div>
      </section>

      <p v-if="notice" data-testid="employee-phones-notice" class="text-green-700">{{ notice }}</p>
      <p v-if="error" data-testid="employee-phones-error" class="text-red-600">{{ error }}</p>
    </div>
  </div>
</template>
