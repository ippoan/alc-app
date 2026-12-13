<script setup lang="ts">
/**
 * ハンバーガーの「顔の登録」(Refs #975)。キオスク・運行管理者の席から、ログインなしで顔を登録する。
 *
 * **カードをかざす (または社員番号を打つ) → 同意 → 顔を撮って登録** の順。人の決め方は指静脈の登録
 * (`VeinRegistration`) と同じ部品 (`EmployeeLookup`。運行管理者の画面からは席の鍵 `scope`)。
 * 同意の画面 (`BiometricConsent`) は登録のたびに出す。同意しなければ登録せず人の特定に戻る。
 * 撮った後の保存 (写真・特徴量) は顔登録のページ (`pages/register.vue`) と同じ `useFaceRegisterSave`。
 */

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
const { uploading, uploadError, save, retry, reset: resetSave } = useFaceRegisterSave()

function onFound(emp: { id: string; name: string }) {
  employeeId.value = emp.id
  employeeName.value = emp.name
}

async function onRegistered(snapshot: Blob | null) {
  await save(employeeId.value, snapshot, { screen: props.scope === 'manager-device' ? 'manager' : 'kiosk', scope: props.scope })
  registered.value = true
}

function next() {
  employeeId.value = ''
  employeeName.value = ''
  consented.value = false
  registered.value = false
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
      <!-- 「× 中止」は人を選ぶところへ戻す (同意はやり直し) -->
      <FaceAuth :employee-id="employeeId" mode="register" @registered="onRegistered" @cancel="next" />
      <p v-if="uploading" data-testid="face-uploading" class="mt-3 text-sm text-blue-600 text-center">
        写真アップロード中...
      </p>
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
