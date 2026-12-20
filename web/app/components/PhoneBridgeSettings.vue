<script setup lang="ts">
/** デバイス設定: 携帯の橋渡し (ippoan/hfp-webrtc-bridge の ESP32) をこの端末で使うか */
const bridge = usePhoneBridgeSerial()
const status = computed(() => {
  if (!bridge.isConnected.value) return '未接続'
  return bridge.isPhoneConnected.value ? '接続 (携帯もつながっています)' : '接続 (携帯は未接続)'
})
</script>

<template>
  <div class="bg-white rounded-xl shadow-sm overflow-hidden" data-testid="phone-bridge-settings">
    <div class="px-4 py-3 bg-gray-50 border-b flex items-center justify-between">
      <div>
        <h3 class="text-sm font-medium text-gray-800">携帯の橋渡し (ESP32)</h3>
        <p class="text-xs text-gray-500">携帯にかかってきた電話を点呼受付の画面で受けます</p>
      </div>
      <button
        v-if="bridge.enabled.value"
        class="px-3 py-1.5 bg-blue-600 text-white rounded-lg text-xs hover:bg-blue-700 transition-colors"
        data-testid="phone-bridge-add"
        @click="bridge.requestPort()"
      >
        デバイスを追加
      </button>
    </div>
    <div class="p-4 space-y-2">
      <label class="flex items-center gap-2 text-sm text-gray-800">
        <input
          type="checkbox"
          :checked="bridge.enabled.value"
          data-testid="phone-bridge-enabled"
          @change="bridge.setEnabled(($event.target as HTMLInputElement).checked)"
        >
        この端末で使う
      </label>
      <p v-if="bridge.enabled.value" class="text-xs text-gray-500" data-testid="phone-bridge-state">{{ status }}</p>
    </div>
  </div>
</template>
