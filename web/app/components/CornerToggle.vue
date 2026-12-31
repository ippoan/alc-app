<script setup lang="ts">
/**
 * 右下に浮いているボタン (`app.vue` の並びと、運行者の「画面共有」) を畳む・出す。畳むと下の画面を隠さない。
 *
 * 畳んだかはこの PC に残す。隠すのは CSS (`app.vue` の `.corner-min`) で、部品は外さない — 開いている窓や
 * 共有の接続を切らないため。**画面を共有中の枠 (`corner-keep`) は畳んでも残る** (共有中と分かり、止められるように)
 */
const STORAGE_KEY = 'alc-corner-min'
const minimized = ref(false)
onMounted(() => {
  minimized.value = localStorage.getItem(STORAGE_KEY) === '1'
})

function toggle(): void {
  minimized.value = !minimized.value
  localStorage.setItem(STORAGE_KEY, minimized.value ? '1' : '0')
}

useHead({ htmlAttrs: { class: computed(() => minimized.value ? 'corner-min' : '') } })
const label = computed(() => minimized.value ? '報告・画面共有のボタンを出す' : 'ボタンを最小化')
</script>

<template>
  <button
    type="button"
    class="flex items-center justify-center gap-1 h-7 rounded-full shadow bg-white/90 border border-gray-200 hover:bg-gray-50 text-gray-600 text-xs font-medium"
    :class="minimized ? 'w-7' : 'px-3'"
    :aria-label="label"
    :aria-expanded="!minimized"
    :title="label"
    data-testid="corner-toggle"
    @click="toggle"
  >
    <span v-if="!minimized">最小化</span>
    <svg class="w-3.5 h-3.5" :class="minimized ? 'rotate-180' : ''" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7" />
    </svg>
  </button>
</template>
