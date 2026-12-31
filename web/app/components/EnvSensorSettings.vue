<script setup lang="ts">
/**
 * 環境センサー端末を USB でこの PC につなぐ (`useEnvSensorSerial`)。管理画面「環境センサー」の中と、
 * 管理画面を開かない拠点の PC 用にデバイス設定にも置く
 */
const { enabled, mac, error, connect, disconnect } = useEnvSensorSerial()
</script>

<template>
  <div class="bg-white rounded-xl shadow-sm p-4 space-y-1" data-testid="env-sensor-settings">
    <div class="flex items-center gap-3">
      <p class="flex-1 text-sm text-gray-800" data-testid="env-sensor-state">
        {{ mac ? `環境センサーがこの PC につながっています (${mac})` : enabled ? '環境センサーを探しています…' : '環境センサーを USB でこの PC につなげます' }}
      </p>
      <button v-if="!mac" class="shrink-0 px-3 py-1.5 bg-blue-600 text-white rounded-lg text-sm hover:bg-blue-700" data-testid="env-sensor-connect" @click="connect()">
        端末をつなぐ
      </button>
      <button v-if="enabled" class="shrink-0 text-sm text-gray-600 underline" data-testid="env-sensor-disconnect" @click="disconnect()">
        この PC では使わない
      </button>
    </div>
    <p v-if="enabled && error" class="text-xs text-red-700" data-testid="env-sensor-error">{{ error }}</p>
  </div>
</template>
