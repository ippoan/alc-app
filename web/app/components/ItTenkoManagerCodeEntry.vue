<script setup lang="ts">
/**
 * 点呼受付の席の運行管理者を社員番号で登録する入口 (キーパッド)。端末のキーボードを出さない。
 *
 * - 「登録」(`submitLabel`): 社員番号だけで登録する (今までどおり。登録は親が `submit` を受けてやる)
 * - 「顔認証で登録」: 番号を打つと {@link LOOKUP_DELAY_MS} 後に運行管理者を引いておき (`findItTenkoManagerByCode`。
 *   席には覚えさせない)、権限があって顔が登録・承認済みのときだけ押せる。押せないときは理由をボタンの下に出す
 *   (Refs ippoan/alc-app#1015)。押すと引いておいた行で (引き直さず) 顔認証 (`FaceIdentityOption` の auto) を出す。
 *   一致したら `verified` で引いた社員を渡す (親が `registerByEmployee(emp, 'face')` で席に覚えさせる)
 *
 * 顔認証を出している間は `active` を true で出す (親は指静脈の自動の照合と画面の読み込み直しを止める)。
 */
import type { ApiEmployee } from '~/types'
import { findItTenkoManagerByCode, type ItTenkoManagerLookupResult } from '~/composables/useItTenkoManager'
import { checkFaceApproval } from '~/utils/face-approval'

/** 番号を打ち終えてから引きに行くまで (打っている途中の番号で引かない) */
const LOOKUP_DELAY_MS = 300

const code = defineModel<string>({ default: '' })
withDefaults(defineProps<{
  /** 社員番号だけで登録するボタンの文言 */
  submitLabel?: string
  /** ボタンを押せない (親が登録の照会中など) */
  disabled?: boolean
}>(), { submitLabel: '登録', disabled: false })
const emit = defineEmits<{
  /** 社員番号だけで登録する */
  submit: [code: string]
  /** 社員番号のあと顔認証で確かめられた */
  verified: [employee: ApiEmployee]
  /** 顔認証を出している間 true */
  active: [active: boolean]
}>()

/** 顔認証で確かめる人 (番号で引けた運行管理者) */
const faceEmployee = shallowRef<ApiEmployee | null>(null)
/** 今の番号で引いている途中 (打ってから引き終えるまで) */
const lookingUp = ref(false)
/** 今の番号で引いた結果 (番号が空・引いている途中は null) */
const lookup = shallowRef<ItTenkoManagerLookupResult | null>(null)

/** 「顔認証で登録」を押せない理由 (見つからない・権限が無い・顔が未登録 / 審査中 / 却下) */
const faceBlockedReason = computed(() => {
  const found = lookup.value
  if (!found) return null
  if (!found.ok) return found.message
  const approval = checkFaceApproval(found.employee)
  return approval.kind === 'require_face' ? null : approval.message
})
/** 顔認証で確かめられる運行管理者 (引けた・権限がある・顔が登録・承認済み) */
const faceReady = computed(() => lookup.value?.ok && !faceBlockedReason.value ? lookup.value.employee : null)

let lookupTimer: ReturnType<typeof setTimeout> | null = null
/** 番号が変わったら古い照会の結果を捨てる */
let lookupGeneration = 0

function cancelLookup() {
  if (lookupTimer) clearTimeout(lookupTimer)
  lookupTimer = null
  lookupGeneration += 1
}

watch(() => code.value.trim(), (c) => {
  cancelLookup()
  lookup.value = null
  lookingUp.value = c !== ''
  if (!c) return
  const gen = lookupGeneration
  lookupTimer = setTimeout(async () => {
    lookupTimer = null
    const found = await findItTenkoManagerByCode(c)
    if (gen !== lookupGeneration) return
    lookup.value = found
    lookingUp.value = false
  }, LOOKUP_DELAY_MS)
}, { immediate: true })

watch(faceEmployee, e => emit('active', e !== null))

/** 「顔認証で登録」(引いておいた行で始める。引き直さない) */
function startFace() {
  faceEmployee.value = faceReady.value
}

function onVerified() {
  const emp = faceEmployee.value!
  faceEmployee.value = null
  code.value = ''
  emit('verified', emp)
}

onBeforeUnmount(() => {
  cancelLookup()
  if (faceEmployee.value) emit('active', false)
})
</script>

<template>
  <div data-testid="it-manager-code-entry">
    <template v-if="faceEmployee">
      <p class="mb-2 text-sm text-gray-700" data-testid="it-manager-face-name">
        <span class="font-semibold text-gray-900">{{ faceEmployee.name }}</span>さんの顔を確かめます
      </p>
      <FaceIdentityOption
        :employee="faceEmployee"
        :log-context="{ screen: 'it-tenko', scope: 'manager-device' }"
        :label="`${faceEmployee.name}さんとして顔認証で登録`"
        back-label="キーパッドに戻る"
        auto
        @verified="onVerified"
        @back="faceEmployee = null"
      />
      <button
        data-testid="it-manager-face-cancel"
        class="w-full mt-2 text-sm text-gray-500 hover:text-gray-700 underline"
        @click="faceEmployee = null"
      >
        番号を打ち直す
      </button>
    </template>
    <template v-else>
      <EmployeeCodeKeypad v-model="code" :show-submit="false" />
      <div class="mt-2 grid grid-cols-2 gap-2">
        <button
          data-testid="it-manager-code-submit"
          :disabled="disabled || !code.trim()"
          class="px-4 py-3 bg-white border border-blue-600 text-blue-700 rounded-xl font-medium disabled:opacity-50 hover:bg-blue-50 transition-colors"
          @click="emit('submit', code)"
        >
          {{ submitLabel }}
        </button>
        <button
          data-testid="it-manager-face-start"
          :disabled="disabled || !faceReady"
          class="px-4 py-3 bg-blue-600 text-white rounded-xl font-medium disabled:opacity-50 hover:bg-blue-700 transition-colors"
          @click="startFace"
        >
          {{ lookingUp ? '確認中…' : '顔認証で登録' }}
        </button>
      </div>
      <p v-if="faceBlockedReason" class="mt-2 text-sm text-red-700" data-testid="it-manager-face-lookup-error">{{ faceBlockedReason }}</p>
    </template>
  </div>
</template>
