<script setup lang="ts">
/**
 * ハンバーガーの「顔の登録」(Refs #975)。キオスク・運行管理者の席から、ログインなしで顔を登録する。
 *
 * **カードをかざす (または社員番号を打つ) → 同意 → 顔を撮って登録** の順。人の決め方は指静脈の登録
 * (`VeinRegistration`) と同じ部品 (`EmployeeLookup`。運行管理者の画面からは席の鍵 `scope`)。
 * 同意の画面 (`BiometricConsent`) は登録のたびに出す。同意しなければ登録せず人の特定に戻る。
 * 撮った後の保存 (写真・特徴量) は顔登録のページ (`pages/register.vue`) と同じ `useFaceRegisterSave`。
 *
 * 同意の後に「マスクなしで登録」「マスクありで登録」を選ぶ (Refs ippoan/alc-app#1015。試し)。
 * マスクありは **この端末の中だけ** に持つ (`face-masked-db`。サーバーへは送らない・enroll の記録も送らない)。
 * 撮る前に、マスクを外した顔でこの端末のマスクなしの顔と照合して本人を確かめる (飛ばす経路は無い)。
 * 端末にマスクなしの顔が無ければ照合できないので、先にマスクなしで登録してもらう。
 */
import type { FaceAuthResult } from '~/types'
import { getFaceDescriptor } from '~/utils/face-db'
import { FACE_MODEL_VERSION } from '~/composables/useFaceDetection'

const props = withDefaults(defineProps<{
  /** 運行管理者の画面から開いたとき `'manager-device'` (人の特定を席の鍵で通す)。省略は今までどおり */
  scope?: 'manager-device'
  /** 閉じるボタンの文言 (開いた画面に戻る) */
  closeLabel?: string
}>(), { scope: undefined, closeLabel: '通常点呼に戻る' })
const emit = defineEmits<{ close: [] }>()

const employeeId = ref('')
const employeeName = ref('')
const consented = ref(false)
const registered = ref(false)
/** 同意の後に選んだ登録の種類 (選ぶまで null) */
const kind = ref<'plain' | 'masked' | null>(null)
/** マスクありの段: マスクを外して本人確認 → マスクをつける案内 → 撮る */
const maskStep = ref<'verify' | 'guide' | 'capture'>('verify')
/** マスクありを選んだが、この端末にマスクなしの顔が無い (照合できない) */
const noUnmasked = ref(false)
const maskedRegistered = ref(false)
const { uploading, uploadError, save, retry, reset: resetSave } = useFaceRegisterSave()

function onFound(emp: { id: string; name: string }) {
  employeeId.value = emp.id
  employeeName.value = emp.name
}

async function onRegistered(snapshot: Blob | null) {
  await save(employeeId.value, snapshot, { screen: props.scope === 'manager-device' ? 'manager' : 'kiosk', scope: props.scope })
  registered.value = true
}

async function chooseMasked() {
  noUnmasked.value = !(await getFaceDescriptor(employeeId.value, FACE_MODEL_VERSION))
  maskStep.value = 'verify'
  kind.value = 'masked'
}

/** マスクを外した顔がこの端末のマスクなしの顔に合ったら、マスクをつける案内へ (合わなければ FaceAuth が「やり直す」を出す) */
function onMaskOffVerified(result: FaceAuthResult) {
  if (result.verified) maskStep.value = 'guide'
}

function next() {
  employeeId.value = ''
  employeeName.value = ''
  consented.value = false
  registered.value = false
  kind.value = null
  maskStep.value = 'verify'
  noUnmasked.value = false
  maskedRegistered.value = false
  resetSave()
}
</script>

<template>
  <div class="bg-white rounded-2xl p-4 shadow-sm">
    <!-- 1 の段は見出しを NFC の状態と同じ行に置く (VeinRegistration と同じ) -->
    <h2 v-if="employeeId" class="text-lg font-semibold text-gray-700 mb-2">顔の登録</h2>

    <!-- 1: カードをかざす / 社員番号を打つ -->
    <EmployeeLookup v-if="!employeeId" :scope="props.scope" @found="onFound">
      <template #title>
        <h2 class="text-lg font-semibold text-gray-700 mr-auto">顔の登録</h2>
      </template>
    </EmployeeLookup>

    <!-- 4: 登録できた -->
    <div v-else-if="registered" data-testid="face-registered" class="text-center">
      <p class="text-lg font-bold text-gray-900 mb-2">{{ employeeName }}さん</p>
      <p class="text-green-700 font-medium">顔を登録しました</p>
      <p v-if="uploading" data-testid="face-uploading" class="mt-1 text-sm text-blue-600">
        送信中...
      </p>
      <div v-else-if="uploadError" data-testid="face-upload-error" class="mt-2 text-sm text-amber-700">
        <p>顔をサーバーへ送れませんでした。この端末では顔認証できますが、ほかの端末ではまだ使えません</p>
        <p class="mt-1 text-xs text-gray-500">{{ uploadError }}</p>
        <button
          data-testid="face-retry"
          class="w-full mt-2 px-4 py-3 bg-amber-500 text-white rounded-xl font-medium hover:bg-amber-600 transition-colors"
          @click="retry"
        >
          再送信
        </button>
      </div>
      <button
        :disabled="uploading"
        data-testid="face-next"
        class="w-full mt-6 px-4 py-3 bg-blue-600 text-white rounded-xl font-medium hover:bg-blue-700 transition-colors"
        @click="next"
      >
        次の人へ
      </button>
    </div>

    <!-- 4': マスクありを登録できた (この端末の中だけ) -->
    <div v-else-if="maskedRegistered" data-testid="face-masked-registered" class="text-center">
      <p class="text-lg font-bold text-gray-900 mb-2">{{ employeeName }}さん</p>
      <p class="text-green-700 font-medium">この端末にマスクありの顔を登録しました (この端末の顔認証でだけ使います)</p>
      <button
        data-testid="face-next"
        class="w-full mt-6 px-4 py-3 bg-blue-600 text-white rounded-xl font-medium hover:bg-blue-700 transition-colors"
        @click="next"
      >
        次の人へ
      </button>
    </div>

    <!-- 2: 同意の画面 (登録のたびに) -->
    <BiometricConsent
      v-else-if="!consented"
      :name="employeeName"
      @agree="consented = true"
      @decline="next"
    />

    <!-- 3: 顔を撮る -->
    <template v-else>
      <p class="text-lg font-bold text-gray-900 mb-2">{{ employeeName }}さん</p>
      <!-- 登録の種類を選ぶ -->
      <div v-if="!kind" class="flex flex-col gap-3">
        <button
          data-testid="face-kind-plain"
          class="w-full px-4 py-4 bg-blue-600 text-white rounded-xl text-lg font-medium hover:bg-blue-700 transition-colors"
          @click="kind = 'plain'"
        >
          マスクなしで登録
        </button>
        <button
          data-testid="face-kind-masked"
          class="w-full px-4 py-4 bg-white border border-blue-600 text-blue-700 rounded-xl text-lg font-medium hover:bg-blue-50 transition-colors"
          @click="chooseMasked"
        >
          マスクありで登録
        </button>
      </div>
      <!-- マスクなし: 「× 中止」は人を選ぶところへ戻す (同意はやり直し) -->
      <template v-else-if="kind === 'plain'">
        <FaceAuth :employee-id="employeeId" mode="register" @registered="onRegistered" @cancel="next" />
        <p v-if="uploading" data-testid="face-uploading" class="mt-3 text-sm text-blue-600 text-center">
          写真アップロード中...
        </p>
      </template>
      <!-- マスクあり: 端末にマスクなしの顔が無ければ照合できない -->
      <div v-else-if="noUnmasked" data-testid="face-masked-need-plain" class="text-center">
        <p class="text-amber-700 font-medium">この端末にマスクなしの顔がありません。先にマスクなしで登録してください</p>
        <button
          data-testid="face-masked-to-plain"
          class="w-full mt-3 px-4 py-3 bg-blue-600 text-white rounded-xl font-medium hover:bg-blue-700 transition-colors"
          @click="kind = 'plain'"
        >
          マスクなしで登録
        </button>
      </div>
      <!-- マスクあり 1: マスクを外して本人確認 (マスクなしの顔とだけ照合する) -->
      <template v-else-if="maskStep === 'verify'">
        <p data-testid="face-masked-verify" class="text-gray-700 mb-2">マスクを外して、顔で本人確認をします</p>
        <FaceAuth :employee-id="employeeId" mode="verify" @result="onMaskOffVerified" @cancel="next" />
      </template>
      <!-- マスクあり 2: マスクをつける案内 -->
      <div v-else-if="maskStep === 'guide'" data-testid="face-masked-guide" class="text-center">
        <p class="text-green-700 font-medium">本人確認ができました</p>
        <p class="text-2xl font-bold text-gray-900 mt-2">マスクをつけてください</p>
        <button
          data-testid="face-masked-capture"
          class="w-full mt-4 px-4 py-4 bg-blue-600 text-white rounded-xl text-lg font-medium hover:bg-blue-700 transition-colors"
          @click="maskStep = 'capture'"
        >
          撮る
        </button>
      </div>
      <!-- マスクあり 3: マスクをつけた顔を撮る (この端末にだけ保存。サーバーへは送らない) -->
      <FaceAuth v-else :employee-id="employeeId" mode="register" masked @registered="maskedRegistered = true" @cancel="next" />
      <button
        v-if="!uploading"
        data-testid="face-other"
        class="w-full mt-3 px-4 py-2 text-sm text-gray-600 hover:underline"
        @click="next"
      >
        別の人にする
      </button>
    </template>

    <button
      v-if="!uploading"
      data-testid="face-close"
      class="w-full mt-4 px-4 py-2 bg-gray-200 text-gray-700 rounded-xl text-sm font-medium hover:bg-gray-300 transition-colors"
      @click="emit('close')"
    >
      {{ closeLabel }}
    </button>
  </div>
</template>
