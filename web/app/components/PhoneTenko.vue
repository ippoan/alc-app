<script setup lang="ts">
/**
 * 通常点呼の「携帯で点呼」: 机に置いた携帯の持ち主の名前を出し、押したら始める (Refs ippoan/alc-app#1237)。
 * 有効にして基準を合わせた端末だけが置く (`NormalMeasurement.vue`)。**置いている間はビーコンを出し続ける** ので、
 * 名前を出さない段 (`ready` が false) でも置いたままにする
 */
import type { PhoneTenkoPerson } from '~/utils/api'
import { PHONE_OFFLINE_MESSAGE } from '~/composables/usePhoneTenko'

const props = defineProps<{ deskMin: number, ready: boolean }>()
const emit = defineEmits<{ pick: [person: PhoneTenkoPerson] }>()

const { phase, people, chosen, notice, offline, beaconMessage, choose, start, cancel }
  = usePhoneTenko(props.deskMin, () => props.ready, person => emit('pick', person))
// カードの照会・手入力が始まったら、置いた側がやめさせる
defineExpose({ cancel })

/** 名前が無いときの 1 行。拡張やサーバーの詳しい理由は、管理者の設定の画面にだけ出す */
const hint = computed(() => {
  if (beaconMessage.value) return '携帯は今は使えません。免許証・社員証・手入力をお使いください'
  return offline.value ? PHONE_OFFLINE_MESSAGE : '登録した携帯を机に置くと、名前が出ます。携帯の画面をつけると早く出ます'
})
</script>

<template>
  <!-- 高さを先に取っておく: 名前は勝手に出るので、下のキーパッドを押している途中でずれないように -->
  <div v-if="ready" data-testid="phone-tenko" class="bg-white rounded-2xl px-6 py-4 mb-4 shadow-sm min-h-[8rem]">
    <div v-if="phase === 'names'">
      <p class="text-sm text-gray-600 mb-2">{{ people.length ? '自分の名前を押してください' : '携帯で点呼' }}</p>
      <div v-if="people.length" class="grid grid-cols-2 gap-2">
        <button
          v-for="p in people"
          :key="p.employee_id"
          data-testid="phone-tenko-person"
          class="px-4 py-3 rounded-xl bg-blue-600 text-white text-lg font-medium hover:bg-blue-700 transition-colors truncate"
          :class="{ 'col-span-2': people.length === 1 }"
          @click="choose(p)"
        >
          {{ p.name }}
        </button>
      </div>
      <p v-else-if="!notice" data-testid="phone-tenko-hint" class="text-sm text-gray-500">{{ hint }}</p>
      <p v-if="notice" data-testid="phone-tenko-notice" class="mt-2 text-sm text-amber-700">{{ notice }}</p>
    </div>

    <div v-else-if="phase === 'confirm'" data-testid="phone-tenko-confirm">
      <p class="text-lg text-gray-800 mb-2">{{ chosen?.name }}さんで始めますか</p>
      <div class="grid grid-cols-2 gap-2">
        <button data-testid="phone-tenko-back" class="px-4 py-3 border border-gray-300 rounded-xl text-gray-700" @click="cancel">選び直す</button>
        <button data-testid="phone-tenko-start" class="px-4 py-3 bg-blue-600 text-white rounded-xl font-medium" @click="start">始める</button>
      </div>
    </div>

    <p v-else data-testid="phone-tenko-checking" class="text-lg text-gray-800">{{ chosen?.name }}さんの携帯を確かめています...</p>
  </div>
</template>
