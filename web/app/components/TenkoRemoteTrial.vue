<script setup lang="ts">
import type { TenkoOffice } from '~/types'
import { getTenkoOfficesForSeat } from '~/utils/api'

/**
 * 遠隔点呼の試験 (IT点呼の画面のハンバーガーから開く)。相手の営業所を選び、遠隔点呼と同じ全画面を開いて、
 * その営業所の点呼端末に紐づく拠点カメラと自分のカメラ・マイクを確かめる。乗務員の端末とは繋がない。
 * 全画面と拠点カメラは `TenkoRemoteAdminView` (遠隔点呼の受け画面) のものをそのまま使う
 */
const emit = defineEmits<{ close: [] }>()

const offices = ref<TenkoOffice[]>([])
const companies = ref<{ id: string, name: string }[]>([])
const loading = ref(true)
const error = ref('')
const selectedId = ref('')
const selected = computed(() => offices.value.find(o => o.id === selectedId.value) ?? null)

const remote = ref<{ startTrial: (label: string, deviceIds: string[]) => Promise<void> } | null>(null)

onMounted(async () => {
  try {
    const res = await getTenkoOfficesForSeat()
    offices.value = res.offices
    companies.value = res.companies ?? []
    if (offices.value.length === 1) selectedId.value = offices.value[0]!.id
  }
  catch {
    error.value = '営業所の一覧を読めませんでした'
  }
  loading.value = false
})

/** 別の事業者に同じ名称の営業所 (本社営業所 等) があるので、事業者名を前に付ける */
function officeLabel(o: TenkoOffice): string {
  const company = (o.company_id && companies.value.find(c => c.id === o.company_id)?.name) || o.company_name
  return company ? `${company} ${o.name}` : o.name
}

function start() {
  if (!selected.value) return
  void remote.value?.startTrial(officeLabel(selected.value), selected.value.device_ids)
}
</script>

<template>
  <div class="w-full max-w-lg mx-auto space-y-4" data-testid="remote-trial">
    <h2 class="text-lg font-bold text-gray-800">遠隔点呼の試験</h2>
    <p class="text-sm text-gray-600">
      相手の営業所を選ぶと、遠隔点呼と同じ画面で、その営業所の監視カメラと自分のカメラ・マイクを確かめられます。乗務員の端末とはつながりません。
    </p>

    <p v-if="loading" class="text-sm text-gray-500">読み込み中...</p>
    <div v-else-if="error" class="rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700" data-testid="remote-trial-error">
      {{ error }}
    </div>
    <p v-else-if="offices.length === 0" class="text-sm text-gray-500" data-testid="remote-trial-empty">
      営業所が登録されていません
    </p>
    <template v-else>
      <label class="block text-sm font-medium text-gray-700">
        相手の営業所
        <select
          v-model="selectedId"
          data-testid="remote-trial-office"
          class="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-base text-gray-900"
        >
          <option value="" disabled>選んでください</option>
          <option v-for="o in offices" :key="o.id" :value="o.id">{{ officeLabel(o) }}</option>
        </select>
      </label>
      <p v-if="selected && selected.device_ids.length === 0" class="text-sm text-amber-700" data-testid="remote-trial-no-device">
        この営業所には点呼端末が登録されていないため、監視カメラは出ません
      </p>
      <button
        class="w-full px-4 py-3 bg-blue-600 text-white rounded-xl font-medium hover:bg-blue-700 transition-colors disabled:bg-gray-300 disabled:cursor-not-allowed"
        data-testid="remote-trial-start"
        :disabled="!selected"
        @click="start"
      >
        試験を始める
      </button>
    </template>

    <button class="w-full text-sm text-gray-500 hover:text-gray-700 underline" @click="emit('close')">
      IT点呼の画面に戻る
    </button>

    <!-- 全画面と拠点カメラ (自前の一覧は出さない) -->
    <TenkoRemoteAdminView ref="remote" embedded />
  </div>
</template>
