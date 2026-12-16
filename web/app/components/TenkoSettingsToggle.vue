<script setup lang="ts">
// 点呼の企業設定 (TenkoSettingsPanel) を設定マーク (⚙) で開閉する。最初は閉じていて、開いたときだけ出す (= そのとき読む)。
// 運行管理者の画面の点呼タブと予定管理タブの両方の右上に置く (Refs yhonda-ohishi-alc/alc-app#676)
const open = ref(false)
</script>

<template>
  <div class="space-y-4">
    <div class="flex justify-end">
      <button
        type="button"
        title="点呼の設定"
        aria-label="点呼の設定"
        :aria-expanded="open"
        data-testid="tenko-settings-toggle"
        class="p-1.5 rounded-lg text-gray-500 hover:text-gray-800 hover:bg-gray-100"
        :class="open ? 'text-gray-800 bg-gray-100' : ''"
        @click="open = !open"
      >
        <svg class="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
          <circle cx="12" cy="12" r="3" />
        </svg>
      </button>
    </div>
    <TenkoSettingsPanel v-if="open" />
  </div>
</template>
