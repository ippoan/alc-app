<script setup lang="ts">
/**
 * 通常点呼の「携帯で点呼」: 机に置いた携帯の持ち主の名前と、名前が出ないときの「探す」(Refs ippoan/alc-app#1237)。
 * 有効にして基準を合わせた端末だけが置く (`NormalMeasurement.vue`)。流れは `usePhoneTenko`、電波と答えは画面全体で
 * 1 つの `usePhoneTenkoRadio`
 */
import type { PhoneTenkoPerson } from '~/utils/api'
import { PHONE_OFFLINE_MESSAGE } from '~/composables/usePhoneTenko'

const props = defineProps<{ deskMin: number, ready: boolean }>()
const emit = defineEmits<{
  pick: [person: PhoneTenkoPerson]
  /** 名前を選んだ (本人かを確かめ始めた) */
  begin: []
}>()

const { phase, people, chosen, secondsLeft, notice, offline, beaconMessage, openList, choose, start, back, cancel }
  = usePhoneTenko(props.deskMin, () => props.ready, person => emit('pick', person))
// カードの照会・手入力が始まったら、置いた側がやめさせる
defineExpose({ cancel })
watch(phase, (now) => { if (now !== 'idle' && now !== 'list') emit('begin') }, { flush: 'sync' })

/** 使えない・通信できないときの 1 行。拡張やサーバーの詳しい理由は、管理者の設定の画面にだけ出す */
const trouble = computed(() => {
  if (beaconMessage.value) return '携帯は今は使えません。免許証・社員証・手入力をお使いください'
  return offline.value ? PHONE_OFFLINE_MESSAGE : null
})
</script>

<template>
  <!-- 高さを先に取っておく: 名前は勝手に出るので、下のキーパッドを押している途中でずれないように -->
  <div v-if="ready" data-testid="phone-tenko" class="bg-white rounded-2xl px-6 py-4 mb-4 shadow-sm min-h-[8rem]">
    <div v-if="phase === 'idle' || phase === 'list'">
      <div class="flex items-center justify-between mb-2 text-sm">
        <p class="text-gray-600">{{ people.length ? '自分の名前を押してください' : '携帯で点呼' }}</p>
        <button v-if="phase === 'idle'" data-testid="phone-tenko-find" class="px-3 py-1 rounded-lg border border-blue-600 text-blue-700 hover:bg-blue-50" @click="openList">探す</button>
        <button v-else data-testid="phone-tenko-close" class="px-3 py-1 text-gray-500 underline" @click="cancel">閉じる</button>
      </div>
      <p v-if="phase === 'list'" data-testid="phone-tenko-screen-on" class="mb-3 text-center text-2xl font-bold text-gray-800">携帯の画面をつけてください</p>
      <div v-if="people.length" class="grid grid-cols-2 gap-2 max-h-80 overflow-y-auto">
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
      <p v-else-if="trouble" data-testid="phone-tenko-trouble" class="text-sm text-amber-700">{{ trouble }}</p>
      <p v-else-if="phase === 'list'" data-testid="phone-tenko-empty" class="text-center text-sm text-gray-500">まだ見つかりません。見つかると、ここに名前が出ます</p>
      <p v-else-if="!notice" data-testid="phone-tenko-hint" class="text-sm text-gray-500">登録した携帯を机に置くと、名前が出ます。出ないときは「探す」を押してください</p>
      <p v-if="notice" data-testid="phone-tenko-notice" class="mt-2 text-sm text-amber-700">{{ notice }}</p>
    </div>

    <div v-else-if="phase === 'waiting'" data-testid="phone-tenko-wait" class="text-center">
      <p class="text-2xl font-bold text-gray-800">{{ chosen?.name }}さんの携帯を、画面をつけて机に置いてください</p>
      <p class="my-2 text-sm text-gray-600">{{ trouble ?? `あと ${secondsLeft} 秒` }}</p>
      <button data-testid="phone-tenko-back" class="px-4 py-2 border border-gray-300 rounded-xl text-gray-700" @click="back">選び直す</button>
    </div>

    <div v-else-if="phase === 'confirm'" data-testid="phone-tenko-confirm">
      <p class="text-lg text-gray-800 mb-2">{{ chosen?.name }}さんで始めますか</p>
      <div class="grid grid-cols-2 gap-2">
        <button data-testid="phone-tenko-back" class="px-4 py-3 border border-gray-300 rounded-xl text-gray-700" @click="back">選び直す</button>
        <button data-testid="phone-tenko-start" class="px-4 py-3 bg-blue-600 text-white rounded-xl font-medium" @click="start">始める</button>
      </div>
    </div>

    <p v-else data-testid="phone-tenko-checking" class="text-lg text-gray-800">{{ chosen?.name }}さんの携帯を確かめています...</p>
  </div>
</template>
