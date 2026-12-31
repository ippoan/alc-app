<script setup lang="ts">
/**
 * 環境センサー端末を USB でこの PC につなぐ (`useEnvSensorSerial`)。管理画面「環境センサー」の中と、
 * 管理画面を開かない拠点の PC 用にデバイス設定にも置く。新しい端末へのファームの書き込みもここ
 */
const { enabled, mac, error, flashing, connect, disconnect, flash } = useEnvSensorSerial()

function confirmFlash(target: string, running: string | null): boolean {
  const now = running === null
    ? 'いまのファームは分かりません (新品か、書き込みモードです)。'
    : running === 'env' ? '環境センサーのファームを書き直します。' : `いまは「${running}」として動いています。書くと、その機能は使えなくなります。`
  return confirm(`端末 ${target} に環境センサーのファームを書き込みます。\n${now}\nよろしいですか？`)
}
</script>

<template>
  <div class="bg-white rounded-xl shadow-sm p-4 space-y-1" data-testid="env-sensor-settings">
    <div class="flex items-center gap-3">
      <p class="flex-1 text-sm text-gray-800" data-testid="env-sensor-state">
        {{ flashing !== null ? `ファームを書き込んでいます… ${flashing}% (ケーブルを抜かないでください)` : mac ? `環境センサーがこの PC につながっています (${mac})` : enabled ? '環境センサーを探しています…' : '環境センサーを USB でこの PC につなげます' }}
      </p>
      <button v-if="!mac && flashing === null" class="shrink-0 px-3 py-1.5 bg-blue-600 text-white rounded-lg text-sm hover:bg-blue-700" data-testid="env-sensor-connect" @click="connect()">
        端末をつなぐ
      </button>
      <button v-if="flashing === null" class="shrink-0 px-3 py-1.5 border border-gray-300 rounded-lg text-sm hover:bg-gray-50" data-testid="env-sensor-flash" @click="flash(confirmFlash)">
        ファームを書き込む
      </button>
      <button v-if="enabled && flashing === null" class="shrink-0 text-sm text-gray-600 underline" data-testid="env-sensor-disconnect" @click="disconnect()">
        この PC では使わない
      </button>
    </div>
    <p v-if="!mac && flashing === null" class="text-xs text-gray-500">
      新品は、本体のボタンを押しながら USB を挿してから書き込みます。書き終わったらボタンを離して挿し直してください
    </p>
    <p v-if="error" class="text-xs text-red-700" data-testid="env-sensor-error">{{ error }}</p>
  </div>
</template>
