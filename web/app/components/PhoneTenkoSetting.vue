<script setup lang="ts">
/**
 * 点呼端末の「携帯で点呼をこの端末で使う」と「机の上に置いて合わせる」(Refs ippoan/alc-app#1237)。
 * 既定はオフ。オフの間は拡張に何も聞かない。基準を合わせるまでは、点呼の画面に出ない
 */
import { BT_FIT_ROUNDS } from '~/utils/bt-login'
import { fetchPhoneTenkoStatus, loadPhoneTenkoSettings, savePhoneTenkoSettings, type PhoneTenkoSettings } from '~/utils/phone-tenko'

const settings = ref(loadPhoneTenkoSettings())
function save(next: Partial<PhoneTenkoSettings>) {
  settings.value = { ...settings.value, ...next }
  savePhoneTenkoSettings(settings.value)
}

const checking = ref(false)
/** この PC で使えるか (確かめるまで null) */
const usable = ref<boolean | null>(null)
const reason = ref<string | null>(null)
async function check(): Promise<boolean> {
  checking.value = true
  const got = await fetchPhoneTenkoStatus()
  checking.value = false
  usable.value = got.usable
  reason.value = got.message
  return got.usable
}
onMounted(() => { if (settings.value.enabled) void check() })

const { running, rounds, error, usedName, message, start, stop } = usePhoneTenkoFit(deskMin => save({ deskMin }))

async function onToggle(event: Event) {
  const input = event.target as HTMLInputElement
  if (!input.checked) {
    stop()
    reason.value = null
    save({ enabled: false })
    return
  }
  if (await check()) save({ enabled: true })
  // 使えない PC ではオンにしない (`:checked` が変わらないと画面が戻らないので、直接戻す)
  else input.checked = false
}
</script>

<template>
  <div data-testid="phone-tenko-setting" class="bg-white rounded-xl shadow-sm overflow-hidden">
    <div class="px-4 py-3 bg-gray-50 border-b">
      <h3 class="text-sm font-medium text-gray-800">携帯で点呼</h3>
      <p class="text-xs text-gray-500">通常点呼で、机に置いた本人の携帯を免許証の代わりに使います。携帯は、システム管理者の乗務員の一覧で登録します</p>
    </div>
    <div class="p-4 space-y-3 text-sm text-gray-700">
      <label class="flex items-center gap-2 cursor-pointer">
        <input type="checkbox" data-testid="phone-tenko-enabled" :checked="settings.enabled" :disabled="checking" @change="onToggle">
        携帯で点呼をこの端末で使う
      </label>
      <p v-if="checking" class="text-gray-500">この PC で使えるか確かめています...</p>
      <p v-if="reason" data-testid="phone-tenko-reason" class="text-amber-700">{{ reason }}</p>
      <template v-if="settings.enabled && usable">
        <p data-testid="phone-tenko-state" :class="settings.deskMin === null || reason ? 'text-amber-700' : 'text-green-700'">
          {{ settings.deskMin === null
            ? 'まだ使えません。机の上に携帯を置いて合わせてください'
            : `${reason ? '合わせてありますが、いまは使えません' : '使えます。通常点呼の画面で、登録した携帯を机に置くと名前が出ます'} (基準 ${settings.deskMin} dBm)。端末や机の場所を変えたら、合わせ直してください` }}
        </p>
        <template v-if="running">
          <p data-testid="phone-tenko-progress" class="text-blue-700">
            測っています ({{ rounds }}/{{ BT_FIT_ROUNDS }})。登録済みの携帯を 1 台だけ、画面を消して机の上に置いたまま、1〜3 分お待ちください
          </p>
          <p v-if="message" data-testid="phone-tenko-fit-message" class="text-amber-700">{{ message }}</p>
          <button data-testid="phone-tenko-cancel" class="px-3 py-1.5 rounded-lg border border-gray-300 hover:bg-gray-50" @click="stop">やめる</button>
        </template>
        <button v-else data-testid="phone-tenko-fit" class="px-3 py-1.5 rounded-lg bg-blue-600 text-white" @click="start">机の上に置いて合わせる</button>
        <p v-if="error" data-testid="phone-tenko-fit-error" class="text-red-600">{{ error }}</p>
        <p v-if="usedName" data-testid="phone-tenko-fit-done" class="text-green-700">{{ usedName }} さんの携帯で合わせました</p>
      </template>
    </div>
  </div>
</template>
