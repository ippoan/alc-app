<script setup lang="ts">
import { flushDiagOutbox, sendDiagHistory } from '~/composables/useDiagUpload'

/**
 * 右下の版の表示 (`VersionBadge` の slot) の「ログ送信」。診断の送り待ち (1 分ごとに送るもの) を今すぐ送り
 * (`flushDiagOutbox`)、続けて端末の中の診断ログの履歴 (最大 200 行) も送る (`sendDiagHistory`、tag `pwa-diag-history`)。
 * 送った時刻・行数と名乗った端末を出す (Cloudflare のログをその時刻と端末で探す手がかり)
 */
const sending = ref(false)
const result = ref('')

function hhmm(): string {
  return new Date().toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

async function send() {
  sending.value = true
  const signalingUrl = String(useRuntimeConfig().public.signalingUrl)
  const outbox = await flushDiagOutbox(signalingUrl)
  const history = await sendDiagHistory(signalingUrl)
  const counts = `${outbox?.sent ?? 0} 行 + 履歴 ${history?.sent ?? 0} 行`
  const deviceId = (outbox ?? history)?.deviceId
  result.value = !deviceId
    ? `${hhmm()} 送るログなし`
    : outbox?.failed || history?.failed
      ? `${hhmm()} 送れませんでした (${counts}は送信済み)`
      : `${hhmm()} ${counts} 送信 (${deviceId})`
  sending.value = false
}
</script>

<template>
  <span data-testid="badge-diag-upload">
    / <button type="button" class="underline disabled:opacity-50" :disabled="sending" data-testid="badge-diag-upload-button" @click="send">
      {{ sending ? '送信中...' : 'ログ送信' }}
    </button>
    <span v-if="result" data-testid="badge-diag-upload-result">{{ result }}</span>
  </span>
</template>
