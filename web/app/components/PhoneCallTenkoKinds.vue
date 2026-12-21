<script setup lang="ts">
/**
 * 着信か検知器の測定 1 件の「始業・中間・終業」と「点呼簿に登録しない」の印 (「始」「中」「終」「×」のボタン)。押したらその場で保存し、残ったら `saved` を出す (呼ぶ側が一覧を読み直す)。
 * 測定の行では、保存のしかたを `save` で渡す。
 * 押すと印は 1 件に 1 つ: 付いていない印を押すとそれだけに入れ替わり、付いている印を押すと外れる。
 * 前から 2 つ以上付いている着信はそのまま見せ、どれかを押したときに、押した印だけにする (外さない)。
 * 右クリックは、ほかの印を残したまま、その印だけを足す・外す (終業の測定を、そのまま次の運行の始業にも使うため)。
 * 「×」はほかの印と並ばない: 右クリックで「×」を足すと「×」だけ、ほかの印を足すと「×」は外れる。
 * 失敗したら元に戻して理由を出す。印を持たない古いサーバーの応答では何も出さない。
 */
import type { PhoneCall, PhoneCallTenkoKind } from '~/types'
import { savePhoneCall } from '~/utils/api'
import { isMeasure, type MeasureRow } from '~/utils/measure-rows'

const props = defineProps<{ call: PhoneCall | MeasureRow, save?: (row: MeasureRow, kinds: PhoneCallTenkoKind[]) => Promise<void> }>()
const emit = defineEmits<{ saved: [] }>()

const KINDS: { key: PhoneCallTenkoKind, label: string, mark: string }[] = [
  { key: 'pre', label: '始業', mark: '始' }, { key: 'mid', label: '中間', mark: '中' }, { key: 'post', label: '終業', mark: '終' },
  { key: 'skip', label: '点呼簿に登録しない', mark: '×' },
]

/** 押した後の印。保存の後も、読み直した着信が届くまではこれを出す */
const pressed = ref<PhoneCallTenkoKind[] | null>(null)
const kinds = computed(() => pressed.value ?? props.call.tenko_kinds)
const saving = ref(false)
const error = ref<string | null>(null)

watch(() => props.call, () => {
  if (!saving.value) pressed.value = null
})

/** 右クリックの後の印 (並びは KINDS の順) */
function added(before: PhoneCallTenkoKind[], kind: PhoneCallTenkoKind): PhoneCallTenkoKind[] {
  if (before.includes(kind)) return before.filter(k => k !== kind)
  if (kind === 'skip') return ['skip']
  return KINDS.map(k => k.key).filter(k => k === kind || (k !== 'skip' && before.includes(k)))
}

async function toggle(before: PhoneCallTenkoKind[], kind: PhoneCallTenkoKind, keep = false) {
  const tenko_kinds = keep ? added(before, kind) : before.length === 1 && before[0] === kind ? [] : [kind]
  pressed.value = tenko_kinds
  saving.value = true
  error.value = null
  try {
    if (isMeasure(props.call)) {
      await props.save!(props.call, tenko_kinds)
    }
    else {
      const { id, started_at, phone_mac, caller_number, caller_name, memo, answered_at, ended_at } = props.call
      await savePhoneCall({ started_at, phone_mac, caller_number, caller_name, memo, answered_at, ended_at, tenko_kinds }, id)
    }
    emit('saved')
  }
  catch (e) {
    pressed.value = null
    error.value = `印を保存できませんでした: ${(e as Error).message}`
  }
  saving.value = false
}

/** ボタンを押したのと同じ (着信履歴のキー操作から呼ぶ)。押せないとき (保存の途中・印を持たない応答) は何もせず false */
function press(kind: PhoneCallTenkoKind): boolean {
  if (saving.value || !kinds.value) return false
  void toggle(kinds.value, kind)
  return true
}
defineExpose({ press })
</script>

<template>
  <div v-if="kinds" class="text-xs text-gray-600">
    <div class="flex gap-1">
      <button
        v-for="k in KINDS"
        :key="k.key"
        type="button"
        class="shrink-0 rounded border px-2 py-1 disabled:opacity-50"
        :class="kinds.includes(k.key) ? 'border-blue-600 bg-blue-600 text-white' : 'border-gray-300 bg-white hover:bg-gray-100'"
        :aria-pressed="kinds.includes(k.key)"
        :aria-label="k.label"
        :title="`${k.label} (右クリックで、ほかの印を残したまま足す・外す)`"
        :disabled="saving"
        :data-testid="`phone-kind-${k.key}`"
        @click="toggle(kinds, k.key)"
        @contextmenu.prevent="toggle(kinds, k.key, true)"
      >{{ k.mark }}</button>
    </div>
    <p v-if="error" class="text-red-700" data-testid="phone-kind-error">{{ error }}</p>
  </div>
</template>
