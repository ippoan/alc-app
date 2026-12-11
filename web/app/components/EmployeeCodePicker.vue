<script setup lang="ts">
import type { ApiEmployee } from '~/types'
import { getEmployees } from '~/utils/api'

/**
 * 社員番号の手入力: 左に静脈登録と同じキーパッド (`EmployeeCodeKeypad`)、右に打った番号で始まる人の氏名。
 * 氏名を押すとその人で `pick`、キーパッドの「決定」は打った番号そのままで `submit` (一覧が読めないときの道)。
 * 打った番号は親が `v-model` で持つ (親が「最初からやり直す」で消す)。
 * 通常点呼・IT点呼 の乗務員ID の段 (`NormalMeasurement`) が使う。
 */
const code = defineModel<string>({ default: '' })
const emit = defineEmits<{ pick: [employee: ApiEmployee]; submit: [code: string] }>()

/** 候補に出す最大の人数 (多いときは枠の中だけ流れる) */
const MAX_CANDIDATES = 50

const employees = ref<ApiEmployee[] | null>(null)
const loadError = ref(false)

onMounted(async () => {
  try {
    employees.value = await getEmployees()
  } catch {
    loadError.value = true
  }
})

/** 退職日を過ぎた人は出さない (今日が退職日なら出す) */
function inService(e: ApiEmployee, today: string): boolean {
  return !e.retire_date || e.retire_date >= today
}

const candidates = computed(() => {
  const typed = code.value
  if (!typed || !employees.value) return []
  const today = new Date().toLocaleDateString('sv-SE')
  return employees.value
    .filter(e => !!e.code && e.code.startsWith(typed) && inService(e, today))
    .sort((a, b) => a.code!.localeCompare(b.code!, 'ja', { numeric: true }))
    .slice(0, MAX_CANDIDATES)
})
</script>

<template>
  <div class="grid grid-cols-2 gap-3 items-start" data-testid="employee-code-picker">
    <EmployeeCodeKeypad v-model="code" @submit="emit('submit', $event)" />
    <div class="self-stretch relative">
      <div
        data-testid="employee-candidates"
        class="absolute inset-0 flex flex-col gap-2 overflow-y-auto rounded-xl border border-dashed border-gray-200 p-2"
      >
        <p v-if="loadError" data-testid="employee-candidates-error" class="text-sm text-red-600">
          氏名の一覧を読み込めませんでした。社員番号を打って「決定」を押してください
        </p>
        <p v-else-if="!code" class="text-sm text-gray-500">社員番号を打つと氏名が出ます</p>
        <p v-else-if="employees && !candidates.length" data-testid="employee-candidates-empty" class="text-sm text-gray-500">
          該当する人がいません
        </p>
        <button
          v-for="e in candidates"
          :key="e.id"
          data-testid="employee-candidate"
          class="shrink-0 w-full px-3 py-2 rounded-xl border border-gray-300 bg-white text-left hover:bg-gray-50"
          @click="emit('pick', e)"
        >
          <span class="block text-lg font-medium text-gray-800">{{ e.name }}</span>
          <span class="block text-xs text-gray-500 font-mono">{{ e.code }}</span>
        </button>
      </div>
    </div>
  </div>
</template>
