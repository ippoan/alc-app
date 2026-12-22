<script setup lang="ts">
/**
 * 画面の部品のそばに置く、使い方の説明 (Tips)。ふだんは見出しだけを出し、押すと中身 (slot) が開く。
 * 中身の `<ol>`・`<ul>` には番号・点が付く
 */
defineProps<{ title: string }>()
</script>

<template>
  <details class="text-xs text-gray-600" data-testid="tips">
    <summary class="w-fit cursor-pointer rounded text-blue-700 hover:underline">
      <span class="mr-1 rounded bg-blue-50 px-1.5 py-0.5 font-medium">Tips</span>{{ title }}
    </summary>
    <div class="mt-1 space-y-1 rounded bg-blue-50/50 p-2 [&_ol]:list-decimal [&_ol]:space-y-0.5 [&_ol]:pl-5 [&_ul]:list-disc [&_ul]:space-y-0.5 [&_ul]:pl-5">
      <slot />
    </div>
  </details>
</template>
