<script setup lang="ts">
/**
 * 着信か検知器の測定 1 件の「始業・中間・終業」と「点呼簿に登録しない」の印 (「始」「中」「終」「×」のボタン)。押したらその場で保存し、残ったら `saved` を出す (呼ぶ側が一覧を読み直す)。
 * 測定の行では、保存のしかたを `save` で渡す。
 * 押すと印は 1 件に 1 つ: 付いていない印を押すとそれだけに入れ替わり、付いている印を押すと外れる。
 * 前から 2 つ以上付いている着信はそのまま見せ、どれかを押したときに、押した印だけにする (外さない)。
 * 「終業＋次の始業」(始業と終業の両方) の印は黄色。点呼簿の始業・終業の欄 (`shownAs`) では、その欄のボタンだけを光らせる。
 * ボタンを右クリックすると選択肢 (`CHOICES`) を出し、選んだ印にする。ボタンに無い「終業＋次の始業」(終業の測定を、そのまま次の運行の始業にも使う) はここで選ぶ。
 * 失敗したら元に戻して理由を出す。印を持たない古いサーバーの応答では何も出さない。
 */
import type { PhoneCall, PhoneCallTenkoKind } from '~/types'
import { savePhoneCall } from '~/utils/api'
import { isMeasure, type MeasureRow } from '~/utils/measure-rows'

const props = defineProps<{
  call: PhoneCall | MeasureRow, save?: (row: MeasureRow, kinds: PhoneCallTenkoKind[]) => Promise<void>
  /** 出している点呼簿の欄 (始業・中間・終業)。無ければ一覧 */
  shownAs?: PhoneCallTenkoKind
}>()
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

/** 終業＋次の始業か */
const both = computed(() => !!kinds.value?.includes('pre') && kinds.value.includes('post'))
/** ボタンの色。終業＋次の始業は黄色で、欄の中ではその欄のボタンだけ */
function colorOf(kind: PhoneCallTenkoKind) {
  const off = 'border-gray-300 bg-white hover:bg-gray-100'
  if (both.value && (kind === 'pre' || kind === 'post')) {
    return props.shownAs && props.shownAs !== kind ? off : 'border-yellow-500 bg-yellow-300 text-gray-900'
  }
  return kinds.value!.includes(kind) ? 'border-blue-600 bg-blue-600 text-white' : off
}

/** 右クリックの選択肢 */
const CHOICES: { kinds: PhoneCallTenkoKind[], label: string }[] = [
  { kinds: ['pre'], label: '始業' }, { kinds: ['mid'], label: '中間' }, { kinds: ['post'], label: '終業' },
  { kinds: ['pre', 'post'], label: '終業＋次の始業' }, { kinds: ['skip'], label: '点呼簿に登録しない' }, { kinds: [], label: '印を外す' },
]
const sameKinds = (a: PhoneCallTenkoKind[], b: PhoneCallTenkoKind[]) => a.length === b.length && a.every(k => b.includes(k))
/** 右クリックの選択肢を出しているか */
const menu = ref(false)

/** 選んだ印にする */
function choose(tenko_kinds: PhoneCallTenkoKind[]) {
  menu.value = false
  void save(tenko_kinds)
}

const toggle = (before: PhoneCallTenkoKind[], kind: PhoneCallTenkoKind) => save(before.length === 1 && before[0] === kind ? [] : [kind])

async function save(tenko_kinds: PhoneCallTenkoKind[]) {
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
  <div v-if="kinds" class="relative text-xs text-gray-600">
    <div class="flex gap-1">
      <button
        v-for="k in KINDS"
        :key="k.key"
        type="button"
        class="shrink-0 rounded border px-2 py-1 disabled:opacity-50"
        :class="colorOf(k.key)"
        :aria-pressed="kinds.includes(k.key)"
        :aria-label="k.label"
        :title="`${k.label} (右クリックで選択肢)`"
        :disabled="saving"
        :data-testid="`phone-kind-${k.key}`"
        @click="toggle(kinds, k.key)"
        @contextmenu.prevent="menu = true"
      >{{ k.mark }}</button>
    </div>
    <template v-if="menu">
      <!-- 外を押したら閉じる -->
      <div class="fixed inset-0 z-40" data-testid="phone-kind-menu-close" @click="menu = false" @contextmenu.prevent="menu = false" />
      <ul class="absolute left-0 top-full z-50 mt-1 min-w-max rounded border border-gray-300 bg-white py-1 shadow-lg" role="menu" data-testid="phone-kind-menu">
        <li v-for="c in CHOICES" :key="c.label">
          <button
            type="button"
            role="menuitemradio"
            class="block w-full px-3 py-1 text-left hover:bg-gray-100"
            :class="sameKinds(kinds, c.kinds) ? 'font-bold text-blue-700' : 'text-gray-700'"
            :aria-checked="sameKinds(kinds, c.kinds)"
            data-testid="phone-kind-choice"
            @click="choose(c.kinds)"
          >{{ c.label }}</button>
        </li>
      </ul>
    </template>
    <p v-if="error" class="text-red-700" data-testid="phone-kind-error">{{ error }}</p>
  </div>
</template>
