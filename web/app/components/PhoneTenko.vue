<script setup lang="ts">
/**
 * 通常点呼の「携帯で点呼」のボタン・見つかった人のリスト・机に置くのを待つ画面 (Refs ippoan/alc-app#1237)。
 * 有効にして基準を合わせた端末だけが置く (`NormalMeasurement.vue`)。**置いている間はビーコンを出し続ける** ので、
 * ボタンを出さない段 (`ready` が false) でも置いたままにする
 */
import type { PhoneTenkoPerson } from '~/utils/api'

const props = defineProps<{ deskMin: number, ready: boolean }>()
const emit = defineEmits<{ pick: [person: PhoneTenkoPerson] }>()

const { phase, people, chosen, secondsLeft, offline, beaconMessage, open, close, choose, wait, back }
  = usePhoneTenko(props.deskMin, () => props.ready, person => emit('pick', person))
// カードの照会・手入力が始まったら、置いた側が閉じる
defineExpose({ close })

// 拡張やサーバーの詳しい理由は、管理者の設定の画面にだけ出す
const UNAVAILABLE = '今は使えません。免許証・社員証・手入力をお使いください'
</script>

<template>
  <div v-if="ready" data-testid="phone-tenko" class="bg-white rounded-2xl p-6 mb-4 shadow-sm">
    <template v-if="phase === 'closed'">
      <button
        data-testid="phone-tenko-open"
        class="w-full px-6 py-3 bg-blue-600 text-white rounded-xl font-medium hover:bg-blue-700 transition-colors disabled:opacity-50"
        :disabled="!!beaconMessage"
        @click="open"
      >
        携帯で点呼
      </button>
      <p v-if="beaconMessage" data-testid="phone-tenko-unavailable" class="mt-2 text-sm text-amber-700">
        {{ UNAVAILABLE }}
      </p>
    </template>

    <template v-else>
      <div class="flex items-center justify-between mb-3">
        <h2 class="text-lg font-semibold text-gray-700">携帯で点呼</h2>
        <button data-testid="phone-tenko-close" class="text-sm text-gray-500 hover:text-gray-700 underline" @click="close">やめる</button>
      </div>

      <div v-if="phase === 'list'">
        <p class="text-sm text-gray-600 mb-3">携帯を机に置いて、自分の名前を押してください</p>
        <div class="flex flex-col gap-2 max-h-80 overflow-y-auto">
          <button
            v-for="p in people"
            :key="p.employee_id"
            data-testid="phone-tenko-person"
            class="w-full px-4 py-3 rounded-xl border text-left text-lg"
            :class="p.onDesk ? 'border-blue-500 bg-blue-50 text-gray-800 font-medium' : 'border-gray-200 bg-white text-gray-400'"
            @click="choose(p)"
          >
            {{ p.name }}
            <span v-if="!p.onDesk" class="block text-xs">机の上にありません</span>
          </button>
        </div>
        <p v-if="!people.length" data-testid="phone-tenko-empty" class="text-sm text-gray-600">
          まだ見つかりません。携帯の画面をつけると早く見つかります
        </p>
      </div>

      <div v-else-if="phase === 'confirm'" data-testid="phone-tenko-confirm" class="space-y-3">
        <p class="text-lg text-gray-800">{{ chosen?.name }}さんで始めますか</p>
        <button data-testid="phone-tenko-confirm-yes" class="w-full px-6 py-3 bg-blue-600 text-white rounded-xl font-medium" @click="wait">始める</button>
        <button data-testid="phone-tenko-back" class="w-full px-6 py-3 border border-gray-300 rounded-xl text-gray-700" @click="back">選び直す</button>
      </div>

      <div v-else data-testid="phone-tenko-wait" class="space-y-3">
        <template v-if="phase === 'waiting'">
          <p class="text-lg text-gray-800">{{ chosen?.name }}さんの携帯を確かめています (あと {{ secondsLeft }} 秒)</p>
          <p class="text-sm text-gray-600">携帯を机に置いてください。画面をつけると早く見つかります</p>
        </template>
        <template v-else>
          <p data-testid="phone-tenko-failed" class="text-lg text-red-700">{{ chosen?.name }}さんの携帯を、机の上で確かめられませんでした</p>
          <p class="text-sm text-gray-600">携帯を机に置いて、画面をつけてから「もう一度」を押してください。免許証・社員証・手入力でも始められます</p>
          <button data-testid="phone-tenko-retry" class="w-full px-6 py-3 bg-blue-600 text-white rounded-xl font-medium" @click="wait">もう一度</button>
        </template>
        <button data-testid="phone-tenko-back" class="w-full px-6 py-3 border border-gray-300 rounded-xl text-gray-700" @click="back">選び直す</button>
      </div>

      <p v-if="beaconMessage || offline" data-testid="phone-tenko-trouble" class="mt-3 text-sm text-amber-700">
        {{ beaconMessage ? UNAVAILABLE : '通信できないため、携帯を確かめられません' }}
      </p>
    </template>
  </div>
</template>
