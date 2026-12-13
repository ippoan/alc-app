<script setup lang="ts">
/** 旧パス: 認証の履歴 (`/admin/auth-log`) へ query ごと送る (Refs ippoan/alc-app#975) */
definePageMeta({
  redirect: to => ({ path: '/admin/auth-log', query: to.query }),
})
</script>

<template>
  <div />
</template>
