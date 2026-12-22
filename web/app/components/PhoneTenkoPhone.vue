<script setup lang="ts">
/**
 * 「携帯で点呼」の、この携帯の登録の状態と解除 (Refs ippoan/alc-app#1237)。橋のあるアプリでだけ出す。
 * 登録は管理者の QR をアプリで読む (`pages/index.vue`)。解除の通信と鍵の消去はアプリがする
 */
import { phoneTenkoBridge, readPhoneTenkoState, type PhoneTenkoResult, type PhoneTenkoState } from '~/utils/phone-tenko'

const bridge = phoneTenkoBridge()
const state = ref<PhoneTenkoState | null>(null)
const confirming = ref(false)
const removing = ref(false)
const result = ref<{ ok: boolean, message: string } | null>(null)

function refresh() {
  state.value = bridge && readPhoneTenkoState(bridge)
}
function remove() {
  confirming.value = false
  removing.value = true
  result.value = null
  bridge!.unregisterPhoneTenko()
}
function onResult(e: Event) {
  const { action, ok, message } = (e as CustomEvent<PhoneTenkoResult>).detail
  if (action === 'unregister') {
    removing.value = false
    result.value = { ok, message: message || (ok ? 'この携帯の登録を消しました' : '登録を消せませんでした。あとでもう一度お試しください') }
  }
  refresh()
}
/** 許可や Bluetooth をスマホの設定で直して戻ったとき */
function onVisible() {
  if (!document.hidden) refresh()
}
onMounted(() => {
  refresh()
  window.addEventListener('phone-tenko-result', onResult)
  document.addEventListener('visibilitychange', onVisible)
})
onUnmounted(() => {
  window.removeEventListener('phone-tenko-result', onResult)
  document.removeEventListener('visibilitychange', onVisible)
})
</script>

<template>
  <div v-if="state" data-testid="phone-tenko-phone" class="bg-white rounded-xl shadow-sm overflow-hidden">
    <div class="px-4 py-3 bg-gray-50 border-b">
      <h3 class="text-sm font-medium text-gray-800">携帯で点呼 (この携帯)</h3>
      <p class="text-xs text-gray-500">登録した携帯を点呼の机に置くと、免許証の代わりに使えます</p>
    </div>
    <div class="p-4 space-y-3 text-sm">
      <p data-testid="phone-tenko-phone-state">
        <template v-if="!state.registered">まだ登録していません。管理者に QR を出してもらい、☰ →「QR を読む」で読んでください</template>
        <span v-else-if="state.listening" class="text-green-700 font-medium">登録済み・使えます</span>
        <span v-else class="text-amber-700 font-medium">登録済み・いまは使えません</span>
      </p>
      <p v-if="state.message" data-testid="phone-tenko-phone-message" class="text-amber-700">{{ state.message }}</p>
      <template v-if="state.registered">
        <p v-if="removing" class="text-gray-600">登録を消しています...</p>
        <div v-else-if="confirming" class="space-y-2">
          <p>この携帯の登録を消しますか？ もう一度使うには、管理者の QR が要ります</p>
          <button data-testid="phone-tenko-phone-remove-yes" class="px-3 py-1.5 rounded-lg bg-red-600 text-white" @click="remove">消す</button>
          <button data-testid="phone-tenko-phone-remove-no" class="ml-2 px-3 py-1.5 rounded-lg border border-gray-300" @click="confirming = false">やめる</button>
        </div>
        <button v-else data-testid="phone-tenko-phone-remove" class="px-3 py-1.5 rounded-lg border border-red-300 text-red-600 hover:bg-red-50" @click="confirming = true">この携帯の登録を消す</button>
      </template>
      <p v-if="result" data-testid="phone-tenko-phone-result" :class="result.ok ? 'text-green-700' : 'text-red-600'">{{ result.message }}</p>
    </div>
  </div>
</template>
