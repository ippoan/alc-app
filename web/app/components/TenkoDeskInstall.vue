<script setup lang="ts">
/**
 * 点呼受付のインストールの案内 (`index.vue` の点呼受付の画面の上)。
 *
 * - アプリの窓で開いていて、まだ名前を確かめていない端末: 旧名「IT点呼」のままなら入れ直す手順を出す
 *   (ページからはアンインストールできないので、⋮ から外してもらう)。名前が直っていれば閉じる。
 * - ブラウザのタブで、Chrome が入れられると言っているとき: 「点呼受付をアプリとして入れる」ボタン。
 *
 * 仕組みは `useInstallPrompt`。
 */
const { canInstall, standalone, nameConfirmed, confirmName, install } = useInstallPrompt()

/** 入れ直すときに Chrome で開くアドレス (どの環境でも今のホスト) */
const deskUrl = ref('')
onMounted(() => {
  deskUrl.value = `${window.location.origin}/?role=tenko_desk`
})

const copyState = ref<'idle' | 'copied' | 'failed'>('idle')
async function copyUrl() {
  try {
    await navigator.clipboard.writeText(deskUrl.value)
    copyState.value = 'copied'
  }
  catch {
    copyState.value = 'failed'
  }
}
</script>

<template>
  <div
    v-if="standalone && !nameConfirmed"
    class="mb-4 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900"
    data-testid="tenko-desk-reinstall"
  >
    <p class="font-medium">
      このアプリの名前が「IT点呼」のままのときは、入れ直すと「点呼受付」になります
    </p>
    <ol class="mt-2 list-decimal space-y-1 pl-5">
      <li>このウィンドウ右上の「⋮」から「IT点呼 をアンインストール」を選ぶ (「Chrome のデータも削除」は選ばない)</li>
      <li>
        Chrome で次のアドレスを開く:
        <span class="font-mono break-all">{{ deskUrl }}</span>
        <button
          class="ml-2 rounded border border-amber-400 bg-white px-2 py-0.5 text-xs hover:bg-amber-100"
          data-testid="tenko-desk-reinstall-copy"
          @click="copyUrl"
        >
          アドレスをコピー
        </button>
        <span v-if="copyState === 'copied'" class="ml-1 text-xs text-green-700">コピーしました</span>
        <span v-else-if="copyState === 'failed'" class="ml-1 text-xs text-red-700">コピーできませんでした。手で入力してください</span>
      </li>
      <li>開いた画面の「点呼受付をアプリとして入れる」を押す</li>
    </ol>
    <button
      class="mt-3 text-xs text-amber-800 underline hover:text-amber-950"
      data-testid="tenko-desk-reinstall-dismiss"
      @click="confirmName"
    >
      名前はもう「点呼受付」になっている (この案内を閉じる)
    </button>
  </div>
  <div v-else-if="!standalone && canInstall" class="mb-4 flex justify-end">
    <button
      class="rounded-lg bg-violet-700 px-4 py-2 text-sm font-medium text-white hover:bg-violet-800"
      data-testid="tenko-desk-install"
      @click="install"
    >
      点呼受付をアプリとして入れる
    </button>
  </div>
</template>
