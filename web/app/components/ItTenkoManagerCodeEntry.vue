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
 * - 「顔認証で選ぶ」: キーパッドの横に、`employees` のうち判定ができて顔が登録・承認済みの在籍者を社員番号順に並べる。
 *   押すと番号を打たず・引かずにその人で顔認証を出す (Refs ippoan/alc-app#1015)
 *
 * `biometricOnly` (点呼受付の遠隔点呼の確認) では社員番号だけのボタンを出さず、顔認証の文言を「確かめる」にする
 * (遠隔点呼の判定者は生体で確かめた人に限る)。
 *
 * 顔認証を出している間は `active` を true で出す (親は指静脈の自動の照合と画面の読み込み直しを止める)。
 */
import type { ApiEmployee } from '~/types'
import type { FaceLogContext } from '~/utils/face-event'
import { canJudge, findItTenkoManagerByCode, type ItTenkoManagerLookupResult } from '~/composables/useItTenkoManager'
import { checkFaceApproval } from '~/utils/face-approval'
import { inService } from '~/utils/employee-in-service'

/** 番号を打ち終えてから引きに行くまで (打っている途中の番号で引かない) */
const LOOKUP_DELAY_MS = 300

const code = defineModel<string>({ default: '' })
const props = withDefaults(defineProps<{
  /** 社員番号だけで登録するボタンの文言 */
  submitLabel?: string
  /** ボタンを押せない (親が登録の照会中など) */
  disabled?: boolean
  /** 席の鍵で読んだ社員一覧 (読み込み中は undefined、取れなかったら null) */
  employees?: ApiEmployee[] | null
  /** 社員番号だけでは通さない (顔認証だけ)。文言も「登録」でなく「確かめる」 */
  biometricOnly?: boolean
  /** 顔認証の結果を送る先の画面と鍵 (遠隔点呼の確認は remote / tenko-monitor) */
  logContext?: FaceLogContext
}>(), { submitLabel: '登録', disabled: false, employees: undefined, biometricOnly: false, logContext: () => ({ screen: 'it-tenko', scope: 'manager-device' }) })
/** 顔認証のボタンの動詞 (席に登録する / 確かめるだけ) */
const faceVerb = computed(() => props.biometricOnly ? '確かめる' : '登録')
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

/** 顔認証で選べる運行管理者 (判定ができる・顔が登録・承認済み・在籍)。社員番号順、番号の無い人は後ろ */
const faceManagers = computed(() => {
  if (!props.employees) return []
  const today = new Date().toLocaleDateString('sv-SE')
  return props.employees
    .filter(e => canJudge(e) && checkFaceApproval(e).kind === 'require_face' && inService(e, today))
    .sort((a, b) => {
      if (!a.code || !b.code) return (a.code ? 0 : 1) - (b.code ? 0 : 1)
      return a.code.localeCompare(b.code, 'ja', { numeric: true })
    })
})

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

// sync: 一致すると親は `verified` ですぐこの部品を外す。後回しにすると active=false が届かず、親が顔認証中のまま残る
watch(faceEmployee, e => emit('active', e !== null), { flush: 'sync' })

/** 「顔認証で登録」(引いておいた行で始める。引き直さない) */
function startFace() {
  faceEmployee.value = faceReady.value
}

/** 一覧から選んだ人で顔認証を始める (番号は引かない) */
function pickFace(e: ApiEmployee) {
  faceEmployee.value = e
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
        :log-context="logContext"
        :label="`${faceEmployee.name}さんとして顔認証で${faceVerb}`"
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
    <div v-else class="grid gap-3 sm:grid-cols-2 items-start">
      <div>
        <EmployeeCodeKeypad v-model="code" :show-submit="false" />
        <div class="mt-2 grid gap-2" :class="biometricOnly ? 'grid-cols-1' : 'grid-cols-2'">
          <button
            v-if="!biometricOnly"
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
            {{ lookingUp ? '確認中…' : `顔認証で${faceVerb}` }}
          </button>
        </div>
        <p v-if="faceBlockedReason" class="mt-2 text-sm text-red-700" data-testid="it-manager-face-lookup-error">{{ faceBlockedReason }}</p>
      </div>
      <div data-testid="it-manager-face-list" class="rounded-xl border border-dashed border-gray-200 p-2">
        <p class="mb-2 text-sm font-semibold text-gray-700">顔認証で選ぶ</p>
        <p v-if="employees === undefined" class="text-sm text-gray-500">読み込み中…</p>
        <p v-else-if="employees === null" data-testid="it-manager-face-list-error" class="text-sm text-red-600">
          運行管理者の一覧を取れませんでした
        </p>
        <p v-else-if="!faceManagers.length" data-testid="it-manager-face-list-empty" class="text-sm text-gray-500">
          顔認証が登録済みの運行管理者はいません
        </p>
        <div v-else class="flex flex-col gap-2 max-h-80 overflow-y-auto">
          <button
            v-for="e in faceManagers"
            :key="e.id"
            data-testid="it-manager-face-pick"
            :disabled="disabled"
            class="flex items-baseline justify-between gap-2 px-3 py-2 rounded-lg border border-gray-200 bg-white text-left hover:bg-blue-50 disabled:opacity-50 transition-colors"
            @click="pickFace(e)"
          >
            <span class="font-medium text-gray-900">{{ e.name }}</span>
            <span class="text-sm text-gray-500 tabular-nums">{{ e.code }}</span>
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
