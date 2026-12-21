<script setup lang="ts">
/**
 * 「スマホでログイン」の QR (`/bt-pair?a=…&n=…`) を、アプリでなくカメラなどで開いたときの案内 (Refs ippoan/alc-app#1228)。
 * ペアリングはアプリの QR 読み取り (`pages/index.vue` の `qr-scanned`) だけが始める。ここでは何も始めない
 */
useHead({ title: 'スマホの登録' })
</script>

<template>
  <main class="min-h-screen bg-gray-50 p-6">
    <p class="max-w-md mx-auto text-gray-700">alc のアプリ (AlcoholChecker) の QR 読み取りで読んでください</p>
  </main>
</template>
