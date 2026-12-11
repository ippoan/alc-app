<script setup lang="ts">
import { actionCount, planText, type DevicePlan } from '~/utils/vein-trim-all'

/**
 * 「抜く」を全部の端末に効かせる前の確認 (画面内。Refs ippoan/alc-app#745)。端末ごとに抜く本 (その端末の記録の番号) を出す
 */
const props = defineProps<{
  people: { employeeId: string, name: string, plans: DevicePlan[] }[]
  busy?: boolean
}>()
const emit = defineEmits<{ ok: [], cancel: [] }>()

const devices = computed(() => props.people.reduce((n, p) => n + actionCount(p.plans), 0))
</script>

<template>
  <div data-testid="vtp-confirm" class="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm">
    <p data-testid="vtp-summary">{{ props.people.length }} 人・{{ devices }} 台の端末で抜きます (端末ごとの記録の判定で選んだ本です)</p>
    <ul class="text-xs">
      <li v-for="p in props.people" :key="p.employeeId" data-testid="vtp-person">
        {{ p.name }}
        <ul class="ml-4 list-disc">
          <li v-for="d in p.plans" :key="d.deviceId" data-testid="vtp-device" :class="d.skip ? 'text-gray-400' : ''">{{ planText(d) }}</li>
        </ul>
      </li>
    </ul>
    <div class="flex gap-2">
      <button data-testid="vtp-ok" :disabled="props.busy || devices === 0" class="rounded-lg bg-red-600 px-3 py-1 text-white disabled:opacity-50" @click="emit('ok')">抜く</button>
      <button data-testid="vtp-cancel" class="rounded-lg border border-gray-300 px-3 py-1" @click="emit('cancel')">やめる</button>
    </div>
  </div>
</template>
