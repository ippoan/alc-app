<script setup lang="ts">
import { flushDiagOutbox } from '~/composables/useDiagUpload'
import { KIOSK_REMOTE_LOG_REASON } from '~/utils/kiosk-remote'

/**
 * 右下の版の表示 (`VersionBadge` の slot) の「ログ送信」。診断の送り待ち (1 分ごとに送るもの) に、
 * 端末の中の診断ログの履歴を前に足して今すぐ送り (`flushDiagOutbox` の `withHistory`)、
 * 送った時刻と名乗った端末を出す。Vein Station がつながっていれば、溜めた指静脈の行も R2 へ今すぐ上げる (`useVeinLogUpload().upload`) (Cloudflare のログをその時刻と端末で探す手がかり)
 */
const veinSerial = useVeinSerial()
const veinLog = useVeinLogUpload()
const sending = ref(false)
const result = ref('')

function hhmm(): string {
  return new Date().toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

async function send() {
  sending.value = true
  const r = await flushDiagOutbox(String(useRuntimeConfig().public.signalingUrl), { withHistory: true })
  result.value = !r
    ? `${hhmm()} 送るログなし`
    : r.failed
      ? `${hhmm()} 送れませんでした (${r.sent} 行は送信済み)`
      : `${hhmm()} ${r.sent} 行 送信 (${r.deviceId})`
  // 指静脈の行 (Vein Station の行と PC VEIN の行) も R2 の device-log へ今すぐ上げる。Vein Station がつながっていなければ飛ばす
  if (veinSerial.isConnected.value) {
    result.value += await veinLog.upload(KIOSK_REMOTE_LOG_REASON) ? ' / R2 にも送りました' : ' / R2 へは送れませんでした'
  }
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
