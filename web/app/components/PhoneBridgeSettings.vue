<script setup lang="ts">
/** デバイス設定: 携帯の橋渡し (ippoan/hfp-webrtc-bridge の ESP32) をこの端末で使うか。携帯の数だけ ESP32 を挿す */
import type { PhoneBridge } from '~/composables/usePhoneBridgeSerial'

const { enabled, bridges, setEnabled, requestPort, pair, cancelPair } = usePhoneBridgeSerial()

function statusText(b: Readonly<PhoneBridge>): string {
  if (b.isPairing) return '携帯の登録を待っています (携帯の Bluetooth の設定で HFP-Bridge を選ぶ)'
  return b.isPhoneConnected ? `携帯とつながっています (${b.phoneMac})` : '携帯とつながっていません'
}

function onPair(b: Readonly<PhoneBridge>) {
  if (b.phoneMac && !confirm('2 分間、新しい携帯の登録を受け付けます。新しい携帯を登録すると、今の携帯の登録は消えます。')) return
  void pair(b.key)
}
</script>

<template>
  <div class="bg-white rounded-xl shadow-sm overflow-hidden" data-testid="phone-bridge-settings">
    <div class="px-4 py-3 bg-gray-50 border-b flex items-center justify-between">
      <div>
        <h3 class="text-sm font-medium text-gray-800">携帯の橋渡し (ESP32)</h3>
        <p class="text-xs text-gray-500">携帯への着信を点呼受付に出し、着信履歴に残します。携帯 1 台に ESP32 を 1 台つなぎます</p>
      </div>
      <button
        v-if="enabled"
        class="shrink-0 px-3 py-1.5 bg-blue-600 text-white rounded-lg text-xs hover:bg-blue-700 transition-colors"
        data-testid="phone-bridge-add"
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
          data-testid="phone-bridge-enabled"
          @change="setEnabled(($event.target as HTMLInputElement).checked)"
        >
        この端末で使う
      </label>
      <template v-if="enabled">
        <p v-if="bridges.length === 0" class="text-xs text-gray-500" data-testid="phone-bridge-none">ESP32 がつながっていません</p>
        <div v-for="b in bridges" :key="b.key" class="flex items-center justify-between gap-2" data-testid="phone-bridge-row">
          <p class="text-xs text-gray-600">{{ statusText(b) }}</p>
          <button
            class="shrink-0 px-2 py-1 text-xs border border-gray-300 rounded hover:bg-gray-50 disabled:opacity-50"
            :disabled="b.callState !== 'idle'"
            @click="b.isPairing ? cancelPair(b.key) : onPair(b)"
          >
            {{ b.isPairing ? '登録をやめる' : '携帯を登録' }}
          </button>
        </div>
      </template>
    </div>
  </div>
</template>
