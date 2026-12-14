<script setup lang="ts">
import type { RequestTokenScope } from '~/utils/api'
import { fetchEmployeeFacePhoto } from '~/utils/api'

/**
 * 顔の登録のとき撮った社員の顔写真 (Refs ippoan/alc-app#975)。乗務員一覧の顔の承認と、点呼の乗務員情報で使う。
 *
 * `auto` なら出たときに読む。そうでなければ「写真」を押したときに読む (一覧の全員ぶんを一度に読まない)。
 * 写真が無い (`hasPhoto` が偽) ときは読まずに「写真なし」。読めなかったときは「写真を読めません」
 * 端末の「未承認の顔」では端末の鍵 (`scope`) で読む (Refs ippoan/alc-app#1033)。
 */
const props = withDefaults(defineProps<{
  employeeId: string
  /** 社員の `face_photo_url` があるか */
  hasPhoto: boolean
  /** 出たときに読む (偽なら「写真」を押したときに読む) */
  auto?: boolean
  /** 送る鍵 (端末の画面では端末の鍵) */
  scope?: RequestTokenScope
}>(), { auto: true, scope: 'default' })

const url = ref<string | null>(null)
const state = ref<'idle' | 'loading' | 'shown' | 'failed'>('idle')
let unmounted = false

async function load(): Promise<void> {
  if (!props.hasPhoto || state.value === 'loading') return
  state.value = 'loading'
  const got = await fetchEmployeeFacePhoto(props.employeeId, props.scope)
  if (unmounted) {
    if (got) URL.revokeObjectURL(got)
    return
  }
  url.value = got
  state.value = got ? 'shown' : 'failed'
}

onMounted(() => {
  if (props.auto) void load()
})

onUnmounted(() => {
  unmounted = true
  if (url.value) URL.revokeObjectURL(url.value)
})
</script>

<template>
  <span class="inline-flex flex-col items-center gap-1" data-testid="employee-face-photo">
    <span v-if="!hasPhoto" class="text-xs text-gray-400" data-testid="employee-face-photo-none">写真なし</span>
    <span v-else-if="state === 'loading'" class="w-16 h-16 rounded-lg bg-gray-200 animate-pulse" data-testid="employee-face-photo-loading" />
    <img
      v-else-if="state === 'shown' && url"
      :src="url"
      alt="顔の登録の写真"
      class="w-16 h-16 rounded-lg object-cover shadow-sm"
      data-testid="employee-face-photo-img"
    >
    <span v-else-if="state === 'failed'" class="text-xs text-gray-400" data-testid="employee-face-photo-failed">写真を読めません</span>
    <button
      v-else
      type="button"
      class="px-2 py-0.5 text-xs text-blue-600 hover:underline"
      data-testid="employee-face-photo-load"
      @click="load"
    >
      写真
    </button>
  </span>
</template>
