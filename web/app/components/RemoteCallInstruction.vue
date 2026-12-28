<script setup lang="ts">
/**
 * 遠隔点呼の着信の確認に出す指示事項 (運行管理者が通話の前に確かめる。Refs ippoan/alc-app#1317)。
 * 点呼に写した文を出す。文を持たない点呼 (自動点呼から切り替わったもの) では何も出さない
 */
import { getTenkoSession } from '~/utils/api'
import { isSeatTestRoom, sampleTenkoSession } from '~/utils/test-call-stream'

const props = defineProps<{ sessionId: string }>()
const text = ref<string | null>(null)
const failed = ref(false)

watch(() => props.sessionId, async (id) => {
  text.value = null
  failed.value = false
  try {
    // テスト着信には点呼の記録が無いので、通話の画面と同じ見本を出す
    const session = isSeatTestRoom(id) ? sampleTenkoSession(id, null) : await getTenkoSession(id, 'manager-device')
    if (id === props.sessionId) text.value = session.instruction ?? null
  } catch {
    if (id === props.sessionId) failed.value = true
  }
}, { immediate: true })
</script>

<template>
  <p v-if="failed" class="my-2 text-xs text-red-600" data-testid="remote-call-instruction-error">指示事項を取得できませんでした</p>
  <div v-else-if="text" class="my-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm" data-testid="remote-call-instruction-preview">
    <p class="text-xs text-blue-600">運転者に伝えた指示事項</p>
    <p class="whitespace-pre-wrap break-words text-gray-800">{{ text }}</p>
  </div>
</template>
