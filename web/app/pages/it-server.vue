<script setup lang="ts">
/** IT点呼 (`IT_Server`) の PC で開く画面。ほかの画面からのリンクは無く、その PC で URL を開いて使う */
useHead({ title: 'IT点呼の PC' })
</script>

<template>
  <main class="min-h-screen bg-gray-50 p-4">
    <div class="max-w-2xl mx-auto">
      <ItServerConfig />
    </div>
  </main>
</template>
