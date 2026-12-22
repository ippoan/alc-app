<script setup lang="ts">
/** 「スマホでログイン」のタブの「机の上に限る」(基準を合わせる・手で直す。仕組みは `useBtDeskFit` と `useBtLogin`) */
import { BT_DESK_RANGE, BT_FIT_ROUNDS, validateBtDeskMin } from '~/utils/bt-login'

const props = defineProps<{ address: string, deskMin: number | null }>()
/** null は「机の上に限る」をやめる */
const emit = defineEmits<{ save: [deskMin: number | null] }>()

const saved = ref('')
const { running, rounds, error, start, stop } = useBtDeskFit(() => props.address, (deskMin) => {
  emit('save', deskMin)
  saved.value = `合わせました (基準 ${deskMin} dBm)`
})
function onStart() {
  saved.value = ''
  start()
}

const value = ref<number | null>(null)
watch(() => props.deskMin, (deskMin) => { value.value = deskMin }, { immediate: true })
const valueError = ref<string | null>(null)
function onSave() {
  saved.value = ''
  valueError.value = validateBtDeskMin(value.value)
  if (valueError.value) return
  emit('save', value.value!)
  saved.value = '保存しました'
}

function onOff() {
  stop()
  saved.value = ''
  valueError.value = null
  emit('save', null)
}
</script>

<template>
  <section data-testid="bt-desk" class="bg-white rounded-lg shadow p-4 space-y-3">
    <h3 class="font-semibold">
      机の上に限る
    </h3>
    <p data-testid="bt-desk-state" class="text-sm text-gray-600">
      <template v-if="deskMin === null">
        まだ合わせていません。いまは携帯が応答すれば入れます。合わせると、携帯が机の上にあるときだけ入れるようになります
      </template>
      <template v-else>
        携帯が机の上にあるときだけ入れます。机から離したまま PC を 5 分操作しないとログアウトし、机に戻すと自動で入ります
      </template>
    </p>
    <div class="flex items-center gap-3">
      <button v-if="!running" data-testid="bt-desk-fit" class="px-3 py-1 rounded bg-blue-600 text-white" @click="onStart">
        机の上に置いて合わせる
      </button>
      <template v-else>
        <span data-testid="bt-desk-progress" class="text-blue-700">
          測っています ({{ rounds }}/{{ BT_FIT_ROUNDS }})。携帯を机の上に置いたまま、1 分ほどお待ちください
        </span>
        <button data-testid="bt-desk-cancel" class="px-3 py-1 rounded border border-gray-300 hover:bg-gray-50" @click="stop">
          やめる
        </button>
      </template>
    </div>
    <p v-if="error" data-testid="bt-desk-error" class="text-sm text-red-600">
      {{ error }}
    </p>
    <form v-if="deskMin !== null" data-testid="bt-desk-form" class="text-sm space-y-2" novalidate @submit.prevent="onSave">
      <label class="block">基準 (dBm。0 に近いほど近く。{{ BT_DESK_RANGE.min }}〜{{ BT_DESK_RANGE.max }})
        <input v-model.number="value" data-testid="bt-desk-value" type="number" class="block border rounded px-2 py-1 w-32">
      </label>
      <button type="submit" class="px-3 py-1 rounded bg-blue-600 text-white">
        保存
      </button>
      <button type="button" data-testid="bt-desk-off" class="ml-2 px-3 py-1 rounded border border-gray-300 hover:bg-gray-50" @click="onOff">
        机の上に限るのをやめる
      </button>
      <p v-if="valueError" data-testid="bt-desk-value-error" class="text-red-600">
        {{ valueError }}
      </p>
    </form>
    <p v-if="saved" data-testid="bt-desk-saved" class="text-sm text-green-700">
      {{ saved }}
    </p>
  </section>
</template>
