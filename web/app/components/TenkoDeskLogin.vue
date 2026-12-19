<script setup lang="ts">
/**
 * 点呼受付のログイン (Google / LINE WORKS) を保つ操作 (`index.vue` の役割タブの右の小さなアイコン)。
 *
 * 自分専用の PC でだけ使う、ふつうはしない操作なので目立たせない (2026-12-19 ユーザー指示)。押すと説明とボタンを出す。
 * 機体 (警告デバイス・Vein Station) のある席はログイン無しで使えるので、保っていなければアイコンも出さない。
 * 翌朝 4 時まで保ち、毎朝 1 回ログインする (仕組みは `useDeskLogin`)
 */
import { loadLineworksAddress } from '~/utils/lineworks-login'

const { keptUntil, login, loginWithLineworks, end } = useDeskLoginControls()
const { user } = useAuth()
const alarm = useAlarmDevice()
const vein = useVeinSerial()
const hasDevice = computed(() => alarm.isConnected.value || vein.isConnected.value)
const open = ref(false)
const until = computed(() => keptUntil.value === null
  ? null
  : new Date(keptUntil.value).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' }))

/** LINE WORKS の会社 (前回の値を出す) */
const lwAddress = ref('')
onMounted(() => { lwAddress.value = loadLineworksAddress() })
function onLineworks() {
  const address = lwAddress.value.trim()
  if (address) loginWithLineworks(address)
}

function onEnd() {
  open.value = false
  end()
}
</script>

<template>
  <div v-if="until || !hasDevice" class="relative">
    <button
      class="block p-2 rounded-md transition-colors hover:bg-gray-200"
      :class="until ? 'text-blue-600' : 'text-gray-300 hover:text-gray-700'"
      :title="until ? `ログインを ${until} まで保っています` : 'この PC のログインを保つ'"
      :aria-expanded="open"
      data-testid="tenko-desk-login-icon"
      @click="open = !open"
    >
      <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
        <path stroke-linecap="round" stroke-linejoin="round" d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.74 5.74L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.59a1 1 0 01.29-.7l5.97-5.97A6 6 0 1121 9z" />
      </svg>
    </button>
    <div
      v-if="open"
      class="absolute right-0 top-full z-30 mt-1 w-72 space-y-3 rounded-xl border border-gray-200 bg-white p-4 text-sm text-gray-700 shadow-lg"
      data-testid="tenko-desk-login-panel"
    >
      <template v-if="until">
        <p>{{ user?.name || user?.email }}さんのログインを {{ until }} まで保っています</p>
        <button
          class="w-full rounded-lg border border-gray-300 px-3 py-2 hover:bg-gray-50"
          data-testid="tenko-desk-login-end"
          @click="onEnd"
        >
          保つのをやめる
        </button>
      </template>
      <template v-else>
        <p>自分専用のパソコンなら、点呼受付のログインを翌朝4時まで保てます。共用のパソコンでは使わないでください</p>
        <button
          class="w-full rounded-lg bg-blue-600 px-3 py-2 font-medium text-white hover:bg-blue-700"
          data-testid="tenko-desk-login-start"
          @click="login"
        >
          Google でログインして保つ
        </button>
        <form class="space-y-2 border-t border-gray-100 pt-3" @submit.prevent="onLineworks">
          <input
            v-model="lwAddress"
            class="w-full rounded-lg border border-gray-300 px-3 py-2"
            placeholder="LINE WORKS の会社 (ドメインかメール)"
            aria-label="LINE WORKS の会社 (ドメインかメール)"
            data-testid="tenko-desk-login-lw-address"
          >
          <button
            type="submit"
            class="w-full rounded-lg bg-green-600 px-3 py-2 font-medium text-white hover:bg-green-700 disabled:opacity-50"
            :disabled="!lwAddress.trim()"
            data-testid="tenko-desk-login-lw"
          >
            LINE WORKS でログインして保つ
          </button>
        </form>
      </template>
    </div>
  </div>
</template>
