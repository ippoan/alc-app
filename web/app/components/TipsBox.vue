<script setup lang="ts">
/**
 * ボタンなど (既定の slot) にマウスを乗せると出る説明 (slot `tips`)。キーで移ったときも出る。
 * 説明の `<ol>`・`<ul>` には番号・点が付く。中の部品が押せない (disabled) ときも出る。
 *
 * `since` (公開日 YYYY-MM-DD、日本時間) を渡すと、角に「NEW」の印を付ける。印は公開日から 7 日で自動で消え、
 * その前でも説明の中のボタンで消せる (見出しと公開日ごとに、この PC のブラウザが覚える)。説明は印が消えても出る
 */
import { jstTodayDate, shiftJstDate } from '~/utils/jst'

const NEW_DAYS = 7
const props = defineProps<{
  title: string
  since?: string
  /** 説明をどちらの端に揃えるか。画面の右の方に置くボタンは right (既定は左) */
  align?: 'left' | 'right'
}>()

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
  <div class="group/tips relative inline-flex" data-testid="tips">
    <slot />
    <span v-if="isNew" class="pointer-events-none absolute -right-2 -top-2 rounded-full bg-red-600 px-1.5 text-[10px] font-bold leading-4 text-white" data-testid="tips-new">NEW</span>
    <!-- すき間を空けると、説明へマウスを移す間に閉じるので、余白 (pt) で離す -->
    <div class="absolute top-full z-30 hidden w-96 max-w-[90vw] pt-1 group-hover/tips:block group-has-[:focus-visible]/tips:block" :class="align === 'right' ? 'right-0' : 'left-0'" data-testid="tips-body">
      <div class="space-y-1 rounded-lg border bg-white p-3 text-xs text-gray-700 shadow-lg [&_ol]:list-decimal [&_ol]:space-y-0.5 [&_ol]:pl-5 [&_ul]:list-disc [&_ul]:space-y-0.5 [&_ul]:pl-5">
        <p class="font-medium text-gray-800">{{ title }}</p>
        <slot name="tips" />
        <button v-if="isNew" type="button" class="rounded border px-2 py-0.5 text-gray-600 hover:bg-gray-50" data-testid="tips-new-hide" @click="hideNew">NEW の印を消す</button>
      </div>
    </div>
  </div>
</template>
