<script setup lang="ts">
/**
 * 「携帯で点呼」の登録の QR (`/phone-tenko-register?c=…`) を、アプリでなくカメラなどで開いたときの案内 (Refs ippoan/alc-app#1237)。
 * 登録はアプリの QR 読み取り (`pages/index.vue` の `qr-scanned`) だけが始める。コードは 1 回しか使えないので、ここでは何も送らない
 */
useHead({ title: '携帯で点呼の登録' })
// まだ使えるコードを、アドレス欄・履歴・「報告 メール」の本文 (URL を載せる) に残さない
onMounted(() => window.history.replaceState(window.history.state, '', window.location.pathname))
</script>

<template>
  <main class="min-h-screen bg-gray-50 p-6">
    <p class="max-w-md mx-auto text-gray-700">alc のアプリ (AlcoholChecker) を開き、運行者 → ☰ →「QR を読む」で、この QR をもう一度読んでください</p>
  </main>
</template>
