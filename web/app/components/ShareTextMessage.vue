<script setup lang="ts">
/** 画面共有で管理者から届いた文字 1 件 (本文と「コピー」)。並び順・時刻・画像は置く側が出す */
const props = defineProps<{ text: string }>()

const COPIED_MS = 3000
const body = ref<HTMLElement | null>(null)
const result = ref<'copied' | 'refused' | null>(null)
let timer: ReturnType<typeof setTimeout> | undefined
onBeforeUnmount(() => clearTimeout(timer))

async function copy() {
  clearTimeout(timer)
  try {
    await navigator.clipboard.writeText(props.text)
    result.value = 'copied'
    timer = setTimeout(() => { result.value = null }, COPIED_MS)
  }
  catch {
    // ブラウザに断られた。選んだ状態にして、手でコピーしてもらう
    window.getSelection()?.selectAllChildren(body.value!)
    result.value = 'refused'
  }
}
</script>

<template>
  <div>
    <div ref="body" class="whitespace-pre-wrap break-words select-text" data-testid="share-text-body">{{ text }}</div>
    <div class="mt-1 flex flex-wrap items-center gap-2 text-xs">
      <button
        type="button"
        class="px-2 py-1 rounded border border-gray-300 bg-white hover:bg-gray-50 text-gray-700"
        data-testid="share-text-copy"
        @click="copy"
      >
        コピー
      </button>
      <span v-if="result" class="text-gray-600" data-testid="share-text-copy-result">{{ result === 'copied' ? 'コピーしました' : 'Ctrl+C でコピーしてください' }}</span>
    </div>
  </div>
</template>
