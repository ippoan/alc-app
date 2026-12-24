<script setup lang="ts">
/**
 * 登録済みの携帯の全員分: 持ち主・機種・社員アプリの状態 (運行管理者の画面のメニュー。Refs ippoan/alc-app#1250)。
 * 見るだけ。登録の削除は、管理者の社員の画面 (`EmployeePhones.vue`) でする
 */
import { listAllEmployeePhones } from '~/utils/api'
import { phoneOffItems } from '~/utils/phone-app-status'

defineProps<{ closeLabel: string }>()
const emit = defineEmits<{ close: [] }>()

type Row = Awaited<ReturnType<typeof listAllEmployeePhones>>[number]
const phones = ref<Row[]>([])
const loading = ref(false)
const failed = ref(false)

/** 直してもらう携帯を先に、次に状態の届いていない携帯。同じ中では名前の順 (サーバーの順) のまま */
const rank = (p: Row) => !p.status ? 1 : phoneOffItems(p.status).length > 0 ? 0 : 2
const sorted = computed(() => [...phones.value].sort((a, b) => rank(a) - rank(b)))

async function load() {
  loading.value = true
  failed.value = false
  try { phones.value = await listAllEmployeePhones() }
  catch { failed.value = true }
  finally { loading.value = false }
}
onMounted(load)
</script>

<template>
  <div class="bg-white rounded-2xl p-4 shadow-sm space-y-3">
    <div class="flex items-center justify-between">
      <h2 class="text-lg font-semibold text-gray-700">登録済みの携帯<span v-if="phones.length" class="ml-2 text-sm font-normal text-gray-500">{{ phones.length }} 台</span></h2>
      <button data-testid="phones-overview-reload" class="px-3 py-1.5 border border-gray-300 rounded-lg text-sm text-gray-700 disabled:opacity-50" :disabled="loading" @click="load">{{ loading ? '読み込み中...' : '読み直す' }}</button>
    </div>
    <p class="text-xs text-gray-500">状態は、本人が社員アプリを開いたときのものです</p>
    <p v-if="failed" data-testid="phones-overview-error" class="text-sm text-red-600">読めませんでした。通信を確かめて、もう一度お試しください</p>
    <p v-else-if="!loading && phones.length === 0" data-testid="phones-overview-empty" class="text-sm text-gray-500">まだありません</p>
    <ul class="divide-y divide-gray-100">
      <li v-for="p in sorted" :key="p.id" data-testid="phones-overview-row" class="py-2 text-sm text-gray-800">
        <span class="font-medium">{{ p.employee_name }}</span><span class="ml-2 text-gray-500">{{ p.label }}</span>
        <PhoneAppStatus :phone="p" />
      </li>
    </ul>
    <button data-testid="phones-overview-close" class="w-full text-sm text-gray-500 hover:text-gray-700 underline" @click="emit('close')">{{ closeLabel }}</button>
  </div>
</template>
