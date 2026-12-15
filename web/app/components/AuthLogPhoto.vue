<script setup lang="ts">
/**
 * 認証の履歴の 1 行の写真 (Refs yhonda-ohishi-alc/alc-app#676)。置き場は非公開なので、行が見えたときだけ
 * 鍵付きで取り ({@link fetchAuthLogPhoto})、小さく出す。押すと `open` で object URL を渡す (大きく出すのは呼ぶ側)。
 * 外れたら object URL を revoke する。見えたかを測れないブラウザはすぐ取る
 */
import { fetchAuthLogPhoto, type RequestTokenScope } from '~/utils/api'

const props = defineProps<{
  method: 'vein' | 'face'
  id: string
  scope: RequestTokenScope
}>()
const emit = defineEmits<{ open: [string] }>()

const root = ref<HTMLElement | null>(null)
const url = ref<string | null>(null)
let unmounted = false
let observer: IntersectionObserver | null = null

async function load(): Promise<void> {
  const got = await fetchAuthLogPhoto(props.method, props.id, props.scope)
  if (unmounted) {
    if (got) URL.revokeObjectURL(got)
    return
  }
  url.value = got
}

onMounted(() => {
  if (typeof IntersectionObserver === 'undefined') {
    void load()
    return
  }
  observer = new IntersectionObserver((entries) => {
    if (!entries.some(e => e.isIntersecting)) return
    observer?.disconnect()
    observer = null
    void load()
  })
  observer.observe(root.value!)
})

onUnmounted(() => {
  unmounted = true
  observer?.disconnect()
  if (url.value) URL.revokeObjectURL(url.value)
})
</script>

<template>
  <span ref="root" class="mt-1 block">
    <button
      v-if="url"
      type="button"
      data-testid="val-photo"
      class="block"
      @click="emit('open', url)"
    >
      <img :src="url" alt="照合のときの写真" class="h-12 w-auto rounded border">
    </button>
  </span>
</template>
