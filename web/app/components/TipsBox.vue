<script setup lang="ts">
/**
 * 画面の部品のそばに置く、使い方の説明 (Tips)。ふだんは見出しだけを出し、押すと中身 (slot) が開く。
 * 中身の `<ol>`・`<ul>` には番号・点が付く。
 *
 * `since` (公開日 YYYY-MM-DD、日本時間) を渡すと「新機能」の印を出す。印は公開日から 7 日で自動で消え、
 * その前でも「×」で消せる (見出しと公開日ごとに、この PC のブラウザが覚える)。説明は印が消えても残る
 */
import { jstTodayDate, shiftJstDate } from '~/utils/jst'

const NEW_DAYS = 7
const props = defineProps<{ title: string, since?: string }>()

const isNew = ref(false)
const storageKey = () => `tips-new-hidden:${props.since}:${props.title}`
onMounted(() => {
  isNew.value = !!props.since && jstTodayDate() < shiftJstDate(props.since, NEW_DAYS) && localStorage.getItem(storageKey()) !== '1'
})
function hideNew() {
  isNew.value = false
  localStorage.setItem(storageKey(), '1')
}
</script>

<template>
  <details class="text-xs text-gray-600" data-testid="tips">
    <summary class="w-fit cursor-pointer rounded text-blue-700">
      <span class="mr-1 rounded bg-blue-50 px-1.5 py-0.5 font-medium">Tips</span>{{ title }}
      <!-- 見出しの中のボタンなので、押しても説明を開け閉めしない -->
      <span v-if="isNew" class="ml-1 inline-flex items-center rounded bg-red-600 pl-1.5 font-medium text-white" data-testid="tips-new">新機能<button type="button" class="px-1.5 py-0.5 hover:bg-red-700" aria-label="新機能の表示を消す" title="新機能の表示を消す" data-testid="tips-new-hide" @click.prevent="hideNew">×</button></span>
    </summary>
    <div class="mt-1 space-y-1 rounded bg-blue-50/50 p-2 [&_ol]:list-decimal [&_ol]:space-y-0.5 [&_ol]:pl-5 [&_ul]:list-disc [&_ul]:space-y-0.5 [&_ul]:pl-5">
      <slot />
    </div>
  </details>
</template>
