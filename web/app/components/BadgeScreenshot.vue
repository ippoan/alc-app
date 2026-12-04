<script setup lang="ts">
import { canSendScreenshot, captureViewport, screenshotUploadToken, uploadScreenshot } from '~/utils/device-screenshot'
import { DEV_DEVICE_MARK_EVENT } from '~/utils/token-selection'

/**
 * 右下の版の表示 (`VersionBadge` の slot) の「画面送信」。いま見えている画面を画像にして recorder へ上げる
 * (`utils/device-screenshot`)。開発の側が R2 から読み、遠隔操作でつながずに画面を見て指示するため。
 * **開発用の端末にだけ出す** (印が付いた・外れたら出し入れする)
 */
const shown = ref(false)
const sending = ref(false)
const result = ref('')

function refresh() {
  shown.value = canSendScreenshot()
}
onMounted(() => {
  refresh()
  window.addEventListener(DEV_DEVICE_MARK_EVENT, refresh)
})
onUnmounted(() => window.removeEventListener(DEV_DEVICE_MARK_EVENT, refresh))

function hhmm(): string {
  return new Date().toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

async function send() {
  sending.value = true
  result.value = ''
  try {
    const token = await screenshotUploadToken()
    if (!token) {
      result.value = `${hhmm()} 端末の鍵が取れません`
      return
    }
    const image = await captureViewport()
    const r = await uploadScreenshot(
      String(useRuntimeConfig().public.recorderUrl),
      token,
      image,
      `${location.pathname}${location.search}`,
    )
    result.value = r.ok ? `${hhmm()} 画面を送信` : `${hhmm()} 送れませんでした (${r.reason})`
  }
  catch (e) {
    result.value = `${hhmm()} 送れませんでした (${e instanceof Error ? e.message : String(e)})`
  }
  finally {
    sending.value = false
  }
}
</script>

<template>
  <span v-if="shown" data-testid="badge-screenshot">
    / <button type="button" class="underline disabled:opacity-50" :disabled="sending" data-testid="badge-screenshot-button" @click="send">
      {{ sending ? '送信中...' : '画面送信' }}
    </button>
    <span v-if="result" data-testid="badge-screenshot-result">{{ result }}</span>
  </span>
</template>
