<script setup lang="ts">
/**
 * 携帯の橋渡し (ESP32) 1 台のファームの更新。配布中の版と違うときだけボタンを出し、押したらこの PC から USB で書き込む。
 * 点呼受付 (`PhoneBridgeStatus`) とデバイス設定 (`PhoneBridgeSettings`) の両方に置く
 */
import type { PhoneBridge } from '~/composables/usePhoneBridgeSerial'

const props = defineProps<{ bridge: Readonly<PhoneBridge> }>()
const { needsFirmwareUpdate, updateFirmware } = usePhoneBridgeSerial()

const update = computed(() => props.bridge.firmwareUpdate)
const busy = computed(() => update.value?.state === 'sending' || update.value?.state === 'confirming')
const needed = computed(() => needsFirmwareUpdate(props.bridge))

const progressText = computed(() => {
  switch (update.value?.state) {
    case 'sending': return `更新しています… ${update.value.percent}% (終わるまで USB を抜かないでください)`
    case 'confirming': return '新しい版で起動したか確かめています…'
    case 'done': return update.value.message
    case 'failed': return `更新できませんでした: ${update.value.message}`
    default: return null
  }
})

function onUpdate() {
  if (!confirm('携帯の橋渡し (ESP32) のファームを更新します。30 秒ほど着信を受けられません。よろしいですか')) return
  void updateFirmware(props.bridge.key)
}
</script>

<template>
  <div v-if="needed || progressText" class="space-y-1 text-xs" data-testid="phone-bridge-firmware">
    <template v-if="needed && !busy">
      <p class="text-amber-700">携帯の橋渡しのファームに新しい版があります。更新中 (30 秒ほど) は着信を受けられません</p>
      <button
        class="px-2 py-1 rounded border border-amber-600 text-amber-800 hover:bg-amber-50 disabled:opacity-50"
        :disabled="bridge.callState !== 'idle' || bridge.isReading"
        data-testid="phone-bridge-firmware-update"
        @click="onUpdate"
      >
        ESP32 のファームを更新
      </button>
    </template>
    <p v-if="progressText" :class="update?.state === 'failed' ? 'text-red-700' : 'text-gray-600'" data-testid="phone-bridge-firmware-progress">{{ progressText }}</p>
  </div>
</template>
