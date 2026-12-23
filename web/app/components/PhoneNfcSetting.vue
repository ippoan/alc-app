<script setup lang="ts">
/**
 * 点呼端末の「携帯をかざして点呼」(Refs ippoan/alc-app#1250)。既定はオフ。Bluetooth の「携帯で点呼」
 * (`PhoneTenkoSetting`) とは別の設定で、拡張 alc-cam も「机の上」の基準も要らない
 */
import { hasHceCap } from '~/utils/device-line'

const { enabled, setEnabled } = usePhoneNfcSetting()
const { isConnected, deviceInfo } = useVeinSerial()

const state = computed(() => {
  if (!isConnected.value) return { ok: false, text: '読み取り機 (Vein Station) がつながっていません' }
  return hasHceCap(deviceInfo.value)
    ? { ok: true, text: '使えます。通常点呼の最初の画面で、登録した携帯を読み取り機にかざしてください' }
    : { ok: false, text: 'つながっている読み取り機が対応していません。読み取り機の更新が要ります' }
})
</script>

<template>
  <div data-testid="phone-nfc-setting" class="bg-white rounded-xl shadow-sm overflow-hidden">
    <div class="px-4 py-3 bg-gray-50 border-b">
      <h3 class="text-sm font-medium text-gray-800">携帯をかざして点呼</h3>
      <p class="text-xs text-gray-500">通常点呼で、本人の携帯を読み取り機にかざすと、名前を選ばずに始まります。携帯は、システム管理者の乗務員の一覧で登録します</p>
    </div>
    <div class="p-4 space-y-3 text-sm text-gray-700">
      <label class="flex items-center gap-2 cursor-pointer">
        <input type="checkbox" data-testid="phone-nfc-enabled" :checked="enabled" @change="setEnabled(($event.target as HTMLInputElement).checked)">
        携帯をかざして点呼をこの端末で使う
      </label>
      <template v-if="enabled">
        <p data-testid="phone-nfc-state" :class="state.ok ? 'text-green-700' : 'text-amber-700'">{{ state.text }}</p>
        <p class="text-xs text-gray-500">携帯は画面をつけてかざしてください (Android 12 以上は消えたままでも使えます)。携帯を再起動した直後だけは、一度ロックを解除してからかざしてください</p>
      </template>
    </div>
  </div>
</template>
