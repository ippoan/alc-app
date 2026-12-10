<script setup lang="ts">
/**
 * IT点呼 の受け画面に出す点呼の項目 (乗務員・本人確認・開始時刻・アルコール・体温・血圧)。
 * `list` は枠の中に 1 列 (通話なしで確定するとき)、`grid` は通話の全画面の下の列に 2 列 (見出しの下に値)
 */
import type { TenkoSession } from '~/types'
import { alcoholResultLabel } from '~/utils/alcohol'

const props = defineProps<{
  session: TenkoSession
  driverName: string
  /** 本人確認の方法 (無ければ行を出さない) */
  identityLabel: string | null
  startedAt: string
  layout: 'list' | 'grid'
}>()

const rows = computed(() => [
  { key: 'driver', label: '乗務員', value: props.driverName, strong: true },
  ...(props.identityLabel ? [{ key: 'identity', label: '本人確認', value: props.identityLabel, strong: false }] : []),
  { key: 'started', label: '開始時刻', value: props.startedAt, strong: false },
  {
    key: 'alcohol',
    label: 'アルコール',
    value: `${props.session.alcohol_result ? alcoholResultLabel(props.session.alcohol_result, props.session.alcohol_value ?? 0) : '-'}${props.session.alcohol_value != null ? ` ${props.session.alcohol_value} mg/L` : ''}`,
    strong: false,
  },
  { key: 'temperature', label: '体温', value: props.session.temperature != null ? `${props.session.temperature}°C` : '-', strong: false },
  {
    key: 'bp',
    label: '血圧',
    value: props.session.systolic != null && props.session.diastolic != null ? `${props.session.systolic}/${props.session.diastolic} mmHg` : '-',
    strong: false,
  },
])
</script>

<template>
  <div
    :class="layout === 'grid' ? 'grid grid-cols-2 gap-px bg-gray-100' : 'divide-y divide-gray-100 text-sm'"
    :data-testid="layout === 'grid' ? 'it-facts-grid' : 'it-facts-list'"
  >
    <div
      v-for="row in rows"
      :key="row.key"
      :class="layout === 'grid' ? 'px-2 py-1 flex flex-col bg-white' : 'py-1 flex justify-between'"
      :data-testid="row.key === 'identity' ? 'it-identity-method' : undefined"
    >
      <span class="text-xs text-gray-500">{{ row.label }}</span>
      <span :class="[row.strong ? 'font-semibold text-gray-800' : 'text-gray-800', layout === 'grid' ? 'text-sm' : '']">{{ row.value }}</span>
    </div>
  </div>
</template>
