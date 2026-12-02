<script setup lang="ts">
/**
 * 点呼の画面 (キオスク) の ≡「この拠点のカメラ」。この PC のカメラ配信の拡張 (alc-cam) が受け持つカメラを、
 * 管理者ログインなしで映す。入るのは拠点 PC の鍵 (cam-host。`getCamHostToken`) で、signaling はその PC の
 * 担当カメラの部屋にだけ見る側として入れる (他の拠点のカメラは見られない)。
 *
 * 担当カメラは拡張の状態 (`useCamExtension` の `assigned`) から取る。メニューに出すのも担当があるときだけ
 * (pages/index.vue)。拡張が担当を手放した (取り直し中など) ときは案内だけを出す。
 */
import { useCamExtension } from '~/composables/useCamExtension'
import { getCamHostToken } from '~/composables/useCamHostToken'
import { CAM_HOST_TOKEN_MISSING_MESSAGE } from '~/utils/alc-cam-extension'

const { status } = useCamExtension()
const assigned = computed(() => status.value?.assigned ?? null)

async function getToken(): Promise<string> {
  const token = getCamHostToken()
  if (!token) throw new Error(CAM_HOST_TOKEN_MISSING_MESSAGE)
  return token
}
</script>

<template>
  <div class="w-full max-w-2xl mx-auto px-4 py-4 space-y-3" data-testid="kiosk-cam-view">
    <CamLiveTile
      v-if="assigned"
      :key="assigned.id"
      :room-id="assigned.id"
      :label="assigned.name"
      auto-connect
      :get-token="getToken"
    />
    <p v-else class="text-sm text-gray-500" data-testid="kiosk-cam-none">
      この PC が配信するカメラが見つかりません。少し待ってから開き直してください。
    </p>
  </div>
</template>
