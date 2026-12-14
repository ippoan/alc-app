<script setup lang="ts">
/**
 * 点呼受付の席の運行管理者を社員番号で登録する入口 (キーパッド)。端末のキーボードを出さない。
 *
 * - 「登録」(`submitLabel`): 社員番号だけで登録する (今までどおり。登録は親が `submit` を受けてやる)
 * - 「顔認証で登録」: 番号で運行管理者を引き (`findItTenkoManagerByCode`。席には覚えさせない)、権限があれば
 *   そのまま顔認証 (`FaceIdentityOption` の auto) を出す。一致したら `verified` で引いた社員を渡す
 *   (親が `registerByEmployee(emp, 'face')` で席に覚えさせる)。顔が未登録・審査中なら理由を出して止める
 *
 * 顔認証を出している間は `active` を true で出す (親は指静脈の自動の照合と画面の読み込み直しを止める)。
 */
import type { ApiEmployee } from '~/types'
import { findItTenkoManagerByCode } from '~/composables/useItTenkoManager'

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
/** 番号で引いている途中 */
const lookingUp = ref(false)
/** 番号で引けなかった理由 */
const lookupError = ref<string | null>(null)

watch(faceEmployee, e => emit('active', e !== null))

/** 「顔認証で登録」(番号が空の間は押せない) */
async function startFace() {
  lookupError.value = null
  lookingUp.value = true
  const found = await findItTenkoManagerByCode(code.value.trim()).finally(() => { lookingUp.value = false })
  if (!found.ok) {
    lookupError.value = found.message
    return
  }
  faceEmployee.value = found.employee
}

function onVerified() {
  const emp = faceEmployee.value!
  faceEmployee.value = null
  code.value = ''
  emit('verified', emp)
}

onBeforeUnmount(() => {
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
      <p v-if="lookupError" class="mt-2 text-sm text-red-700" data-testid="it-manager-face-lookup-error">{{ lookupError }}</p>
      <div class="mt-2 grid grid-cols-2 gap-2">
        <button
          data-testid="it-manager-code-submit"
          :disabled="disabled || lookingUp || !code.trim()"
          class="px-4 py-3 bg-white border border-blue-600 text-blue-700 rounded-xl font-medium disabled:opacity-50 hover:bg-blue-50 transition-colors"
          @click="emit('submit', code)"
        >
          {{ submitLabel }}
        </button>
        <button
          data-testid="it-manager-face-start"
          :disabled="disabled || lookingUp || !code.trim()"
          class="px-4 py-3 bg-blue-600 text-white rounded-xl font-medium disabled:opacity-50 hover:bg-blue-700 transition-colors"
          @click="startFace"
        >
          {{ lookingUp ? '確認中…' : '顔認証で登録' }}
        </button>
      </div>
    </template>
  </div>
</template>
