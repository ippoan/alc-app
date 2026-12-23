<script setup lang="ts" generic="K extends string">
import type { MenuEntry } from '~/utils/menu-items'

/**
 * 画面右上のハンバーガーメニュー (運行者の画面の縦・横と、運行管理者・点呼受付の席の画面で共通)。
 *
 * 出す項目は呼び手が `items` で選ぶ (共通の項目は `~/utils/menu-items` の表から取る)。
 * 項目の組 (`MenuGroup`) は1 回押すとその場で開く。開くのは 1 つだけで、メニューを開いたときはいつも全部閉じている。
 * 項目の前後に置く物 (役割の切り替え・QR 登録・ページ更新など、その画面だけの物) は `before` / `after` の slot。
 * 開閉は `v-model:open` (開いた瞬間に何か読み直したい呼び手のため)。外側をクリックすると閉じる
 */
const props = withDefaults(defineProps<{
  items: readonly MenuEntry<K>[]
  /** いま開いている項目 (一覧の中で強調する) */
  activeKey?: K | null
  /** アイコンを点灯する (いまメニュー側の画面に居る) */
  highlighted?: boolean
  /** 小さめのアイコン (横画面のタブバー) */
  compact?: boolean
  /** 一覧の箱に足す class (幅・高さ) */
  panelClass?: string
  /** data-testid の頭 (`<頭>-button`・`<頭>-<key の _ を - にしたもの>`)。無ければ付けない */
  testidPrefix?: string
}>(), { activeKey: null, highlighted: false, compact: false, panelClass: 'w-48', testidPrefix: undefined })

const emit = defineEmits<{ select: [key: K] }>()
const open = defineModel<boolean>('open', { default: false })

const root = ref<HTMLElement | null>(null)
function onDocumentClick(e: Event) {
  if (open.value && root.value && !root.value.contains(e.target as Node)) open.value = false
}
onMounted(() => document.addEventListener('click', onDocumentClick))
onUnmounted(() => document.removeEventListener('click', onDocumentClick))

function testid(suffix: string): string | undefined {
  return props.testidPrefix ? `${props.testidPrefix}-${suffix.replaceAll('_', '-')}` : undefined
}

/** 開いている組の名前 */
const openGroup = ref<string | null>(null)
watch(open, () => { openGroup.value = null })

function select(key: K) {
  open.value = false
  emit('select', key)
}
</script>

<template>
  <div ref="root" class="relative">
    <button
      class="rounded-md transition-colors"
      :class="[compact ? 'p-1.5' : 'p-2', highlighted ? 'bg-blue-600 text-white' : 'text-gray-600 hover:text-gray-800 hover:bg-gray-200']"
      :data-testid="testid('button')"
      @click.stop="open = !open"
    >
      <svg :class="compact ? 'w-5 h-5' : 'w-6 h-6'" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 6h16M4 12h16M4 18h16" />
      </svg>
    </button>
    <div
      v-if="open"
      class="absolute right-0 top-full mt-1 bg-white rounded-lg shadow-lg border py-1 z-50"
      :class="panelClass"
    >
      <slot name="before" />
      <template v-for="entry in items" :key="entry.label">
        <button
          v-if="'children' in entry"
          class="w-full flex items-center justify-between px-4 py-2 text-sm text-gray-700 transition-colors hover:bg-gray-100"
          :aria-expanded="openGroup === entry.label"
          data-menu-group
          @click="openGroup = openGroup === entry.label ? null : entry.label"
        >
          <span>{{ entry.label }}</span>
          <svg class="w-4 h-4 text-gray-400 transition-transform" :class="{ 'rotate-90': openGroup === entry.label }" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7" />
          </svg>
        </button>
        <template v-if="!('children' in entry) || openGroup === entry.label">
          <button
            v-for="item in 'children' in entry ? entry.children : [entry]"
            :key="item.key"
            class="w-full text-left py-2 pr-4 text-sm transition-colors"
            :class="['children' in entry ? 'pl-8 bg-gray-50' : 'pl-4', activeKey === item.key ? 'bg-blue-50 text-blue-800 font-medium' : 'text-gray-700 hover:bg-gray-100']"
            :data-testid="testid(item.key)"
            @click="select(item.key)"
          >
            {{ item.label }}
          </button>
        </template>
      </template>
      <slot name="after" />
    </div>
  </div>
</template>
