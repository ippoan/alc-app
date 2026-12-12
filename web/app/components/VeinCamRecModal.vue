<script setup lang="ts">
/**
 * 指静脈の履歴の列「カメラ」のボタンで開く窓 (Refs ippoan/alc-app#953)。
 * そのカメラを `CamLiveTile` 1 枚で繋ぎ、録画 (IDIS の録画機・カメラの SD) が使えるようになったら、
 * `recAt` (記録の 10 秒前。録画機の時計の `YYYY-MM-DDTHH:MM:SS`) の日を開いてその時刻から再生する。
 * 録画の口が無いカメラはライブの映像だけで、その旨を 1 行出す。
 * 閉じるのは閉じるボタン・背景クリック・Esc (`close` を出す)。呼ぶ側が外すと、タイルが外れて接続が切れる。
 * トークンはカメラ一覧 (`CamLiveGrid`) の管理者の画面と同じく、管理者ログインの JWT (`getToken` を渡さない)。
 */
import type { CamClipsCameraSummary } from '~/utils/cam-clips'

const props = defineProps<{
  camera: Pick<CamClipsCameraSummary, 'id' | 'name'>
  /** 録画を開く時刻。無ければライブだけ */
  recAt?: string
}>()
const emit = defineEmits<{ close: [] }>()

const noRec = ref(false)
const when = computed(() => props.recAt?.replace('T', ' ') ?? '')

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') emit('close')
}

onMounted(() => {
  document.addEventListener('keydown', onKeydown)
})

onUnmounted(() => {
  document.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <div
    class="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
    data-testid="vein-cam-modal"
    @click.self="emit('close')"
  >
    <div class="bg-white rounded-2xl shadow-xl w-full max-w-3xl mx-4 p-4 space-y-3 max-h-[95vh] overflow-y-auto">
      <div class="flex items-center justify-between gap-2">
        <h4 class="font-bold text-sm" data-testid="vein-cam-modal-title">{{ camera.name }} {{ when }}</h4>
        <button
          type="button"
          class="px-3 py-1 rounded border text-sm"
          data-testid="vein-cam-modal-close"
          @click="emit('close')"
        >
          閉じる
        </button>
      </div>
      <p v-if="noRec" class="text-sm text-gray-600" data-testid="vein-cam-modal-no-rec">このカメラは録画を見られません (ライブだけ)</p>
      <CamLiveTile
        :room-id="camera.id"
        :label="camera.name"
        auto-connect
        :rec-at="recAt"
        rec-auto-play
        @update:no-rec="noRec = $event"
      />
    </div>
  </div>
</template>
