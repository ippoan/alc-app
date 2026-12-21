<script setup lang="ts">
/**
 * 携帯の橋渡しを使う PC にだけ、着信を受けられない状態を 1 行で出す (受けられるときは何も出さない)。
 * ファームに新しい版があれば、更新のボタンも出す (配布中の版は開いたときと 1 時間ごとに取る)
 */
import { PHONE_FIRMWARE_CHECK_MS } from '~/composables/usePhoneBridgeSerial'

const { enabled, bridges, checkFirmware } = usePhoneBridgeSerial()
const { audioBlocked, error } = usePhoneBridgeStatus()

watch(enabled, (on) => { if (on) void checkFirmware() }, { immediate: true })
let timer: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  timer = setInterval(() => { if (enabled.value) void checkFirmware() }, PHONE_FIRMWARE_CHECK_MS)
})
onUnmounted(() => clearInterval(timer))

const text = computed(() => {
  if (!enabled.value) return null
  if (bridges.value.length === 0) return '携帯の橋渡し (ESP32) がつながっていません。USB を確かめてください'
  if (bridges.value.some(b => b.isOutdated)) return '携帯の橋渡し (ESP32) のファームが古いため使えません。デバイス設定から更新してください'
  if (error.value) return error.value
  if (audioBlocked.value) return '携帯の電話の音が止まっています。画面を 1 度押してください'
  if (bridges.value.some(b => b.isPairing)) return '携帯の登録を待っています。携帯の Bluetooth の設定で HFP-Bridge を選んでください'
  if (bridges.value.some(b => b.phones.length === 0)) return '携帯が登録されていません。デバイス設定の「携帯の橋渡し」で追加してください'
  if (bridges.value.some(b => b.liveMac && !b.isPhoneConnected)) return '着信をすぐ受ける携帯が Bluetooth でつながっていません'
  return null
})
</script>

<template>
  <p v-if="text" class="w-full max-w-lg mx-auto px-4 pt-1 text-xs text-amber-700" data-testid="phone-bridge-status">{{ text }}</p>
  <div v-if="enabled" class="w-full max-w-lg mx-auto px-4">
    <PhoneBridgeFirmwareUpdate v-for="b in bridges" :key="b.key" :bridge="b" class="pt-1" />
  </div>
</template>
