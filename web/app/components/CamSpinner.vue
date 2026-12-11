<script setup lang="ts">
/** 読み込み中のくるくる (録画の読み込み・一覧・取り出し)。大きさは `size` (Tailwind の w/h の数) */
withDefaults(defineProps<{ size?: 'sm' | 'lg' }>(), { size: 'sm' })
</script>

<template>
  <span
    class="inline-block shrink-0 rounded-full border-2 border-current border-t-transparent animate-spin align-[-2px]"
    :class="size === 'lg' ? 'w-8 h-8 border-[3px]' : 'w-3.5 h-3.5'"
    role="status"
    aria-label="読み込み中"
    data-testid="cam-spinner"
  />
</template>
