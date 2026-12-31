<script setup lang="ts">
/**
 * デバイス設定: この PC に環境センサー端末を USB でつなぐか。つなぐと、管理画面「環境センサー」で入れた
 * Wi-Fi をこの PC が端末へ渡す (`useEnvSensorSerial`)。測定値は端末が Wi-Fi で送る
 */
const { enabled, mac, error, setEnabled, requestPort } = useEnvSensorSerial()
</script>

<template>
  <div class="bg-white rounded-xl shadow-sm overflow-hidden" data-testid="env-sensor-settings">
    <div class="px-4 py-3 bg-gray-50 border-b flex items-center justify-between">
      <div>
        <h3 class="text-sm font-medium text-gray-800">環境センサー (USB)</h3>
        <p class="text-xs text-gray-500">管理画面で入れた Wi-Fi を、この PC から端末へ渡します</p>
      </div>
      <button
        v-if="enabled"
        class="shrink-0 px-3 py-1.5 bg-blue-600 text-white rounded-lg text-xs hover:bg-blue-700 transition-colors"
        data-testid="env-sensor-add"
        @click="requestPort()"
      >
        デバイスを追加
      </button>
    </div>
    <div class="p-4 space-y-2">
      <label class="flex items-center gap-2 text-sm text-gray-800">
        <input
          type="checkbox"
          :checked="enabled"
          data-testid="env-sensor-enabled"
          @change="setEnabled(($event.target as HTMLInputElement).checked)"
        >
        この PC に環境センサーをつなぐ
      </label>
      <p v-if="enabled" class="text-xs text-gray-600" data-testid="env-sensor-state">
        {{ mac ? `つながっています (${mac})` : '端末がつながっていません' }}
      </p>
      <p v-if="enabled && error" class="text-xs text-red-700" data-testid="env-sensor-error">{{ error }}</p>
    </div>
  </div>
</template>
