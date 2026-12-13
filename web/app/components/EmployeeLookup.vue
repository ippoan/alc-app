<script setup lang="ts">
import type { RequestTokenScope } from '~/utils/api'
import { getEmployeeByCode, getEmployeeByNfcId } from '~/utils/api'
import { employeeNotFoundByCode, employeeNotFoundByNfc, employeeLookupFailureMessage } from '~/utils/employee-lookup-messages'

/**
 * 登録の前の「人を決める」段: カードをかざす (NFC) か、画面のキーパッドで社員番号を打つ。
 * 決まったら `found` で `{ id, name }` を返す。乗務員の一覧は引かない (測定台・キオスクの端末は一覧を引けない)。
 *
 * 指静脈の登録 (`VeinRegistration`) と顔の登録 (`FaceRegistration`) が使う。
 * 見出しは `title` の slot で NFC の状態と同じ行に置く (縦の短い画面でもキーパッドの「決定」まで収める)。
 * 打った番号・エラーはこの部品の中だけで持つ — 親は人を選び直すとき、この部品を出し直せば (v-if) 消える。
 */

const props = withDefaults(defineProps<{
  /** 送信に使う鍵。省略は測定台の鍵 (`'bp-station'`)。運行管理者の画面からは `'manager-device'` */
  scope?: RequestTokenScope
}>(), { scope: 'bp-station' })
const emit = defineEmits<{ found: [employee: { id: string; name: string }] }>()

const lookupError = ref<string | null>(null)
// 社員番号のキーパッド (`EmployeeCodeKeypad`) が打った番号
const code = ref('')

async function lookup(find: () => Promise<{ id: string; name: string }>, notFound: string) {
  lookupError.value = null
  try {
    const emp = await find()
    emit('found', { id: emp.id, name: emp.name })
  } catch (e) {
    lookupError.value = employeeLookupFailureMessage(e, notFound)
  }
}

function onNfcRead(nfcId: string) {
  return lookup(() => getEmployeeByNfcId(nfcId, props.scope), employeeNotFoundByNfc(nfcId))
}

function submitCode() {
  const c = code.value
  return lookup(() => getEmployeeByCode(c, props.scope), employeeNotFoundByCode(c))
}
</script>

<template>
  <div data-testid="employee-lookup">
    <!-- 縦の短い画面でもキーパッドの「決定」まで 1 画面に収まるよう、カードの枠は小さい方で出す -->
    <NfcStatus license-only compact @read="onNfcRead">
      <template #title>
        <slot name="title" />
      </template>
    </NfcStatus>
    <div class="mt-2">
      <p class="text-sm text-gray-500 mb-1">カードが無いときは社員番号を入力</p>
      <EmployeeCodeKeypad v-model="code" @submit="submitCode" />
    </div>
    <p v-if="lookupError" class="mt-3 text-sm text-red-600">{{ lookupError }}</p>
  </div>
</template>
