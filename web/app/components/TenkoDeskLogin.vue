<script setup lang="ts">
/**
 * 点呼受付の Google ログインの枠 (`index.vue` の点呼受付の画面の上)。
 *
 * 機体 (警告デバイス・Vein Station) を挿していない PC で使うためのもの。機体のある席はログイン無しで
 * 使えるので出さない。翌朝 4 時まで保ち、毎朝 1 回ログインする (仕組みは `useDeskLogin`)
 */
const { keptUntil, login, end } = useDeskLoginControls()
const { user } = useAuth()
const alarm = useAlarmDevice()
const vein = useVeinSerial()
const hasDevice = computed(() => alarm.isConnected.value || vein.isConnected.value)
/** 開いた直後は機体がまだつながっていないので、少し待ってから案内を出す */
const waited = ref(false)
let timer: ReturnType<typeof setTimeout> | undefined
onMounted(() => { timer = setTimeout(() => { waited.value = true }, 5000) })
onBeforeUnmount(() => clearTimeout(timer))
const until = computed(() => keptUntil.value === null
  ? null
  : new Date(keptUntil.value).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' }))
</script>

<template>
  <div
    v-if="until"
    class="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-gray-200 bg-white px-4 py-3 text-sm text-gray-700"
    data-testid="tenko-desk-login-kept"
  >
    <span>{{ user?.name || user?.email }}さんのログインを {{ until }} まで保っています</span>
    <button
      class="rounded-lg border border-gray-300 px-3 py-1.5 hover:bg-gray-50"
      data-testid="tenko-desk-login-end"
      @click="end"
    >
      保つのをやめる
    </button>
  </div>
  <div
    v-else-if="waited && !hasDevice"
    class="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-900"
    data-testid="tenko-desk-login"
  >
    <span>自分専用のパソコンなら、点呼受付のログインを翌朝4時まで保てます。共用のパソコンでは使わないでください</span>
    <button
      class="rounded-lg bg-blue-600 px-4 py-2 font-medium text-white hover:bg-blue-700"
      data-testid="tenko-desk-login-start"
      @click="login"
    >
      Google でログインして保つ
    </button>
  </div>
</template>
