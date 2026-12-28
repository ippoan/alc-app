<script setup lang="ts">
/**
 * 点呼受付の「遠隔点呼の指示事項」(Refs ippoan/alc-app#1317)。遠隔点呼は予定と結び付けないので、業務前の指示事項を
 * ここで登録しておき、運転者が運行管理者との通話の前 (指示確認の段) に確かめる。全員に共通の文 (会社に 1 つ。点呼の設定と
 * 同じ置き場) と、乗務員ごとの文 (`EmployeeInstructionList`) の両方が出る。どちらも無ければサーバーが既定の文を使う。
 * サーバーは点呼の開始で文を写すので、変更は次に始まる点呼から効く。
 * 運行管理者の画面の「指示事項」タブでは、下に登録の履歴 (`InstructionHistory`) も出す (`history`)。
 */
import { getTenkoSettings, updateTenkoSettings, apiErrorMessage } from '~/utils/api'
import { REMOTE_INSTRUCTION_DEFAULT } from '~/utils/remote-instruction'

defineProps<{ history?: boolean }>()
const historyRef = ref<{ reload: () => unknown } | null>(null)

/** 登録した文。`null` = 未登録、`undefined` = まだ読めていない・サーバーが未対応 (枠を出さない) */
const registered = ref<string | null | undefined>(undefined)
const draft = ref<string | null>(null)
const saving = ref(false)
const error = ref<string | null>(null)

function fail(e: unknown, fallback: string) {
  error.value = apiErrorMessage(e) ?? (e instanceof Error ? e.message : fallback)
}

async function load() {
  try {
    registered.value = (await getTenkoSettings()).remote_instruction
    error.value = null
  } catch (e) {
    fail(e, '指示事項の取得エラー')
  }
}

async function save(text: string) {
  saving.value = true
  error.value = null
  try {
    // 分数は PUT に必須なので、直前に読んだ値をそのまま送る (ほかの設定は送らない = 今の値のまま)
    const { overdue_minutes } = await getTenkoSettings()
    registered.value = (await updateTenkoSettings({ overdue_minutes, remote_instruction: text.trim() })).remote_instruction
    draft.value = null
    historyRef.value?.reload()
  } catch (e) {
    fail(e, '指示事項の保存エラー')
  } finally {
    saving.value = false
  }
}

onMounted(load)
// 入力の途中で、新しい版への載せ替えに画面を読み直させない (打った文が消える)
useKioskScreen().declareReloadBlocked(() => draft.value !== null)
// 席の鍵が取れるようになったら読み直す
watch(useManagerDeviceToken().managerJwtRecoveredCount, load)
</script>

<template>
  <div v-if="registered !== undefined || error" class="mt-4 mx-auto max-w-4xl rounded-xl border border-gray-200 bg-white p-4 text-sm" data-testid="remote-instruction">
    <h3 class="font-medium text-gray-700">遠隔点呼の指示事項 (業務前)</h3>
    <p class="mt-1 text-xs text-gray-500">運転者が、運行管理者との通話の前に確認します。変更は次に始まる遠隔点呼から使います。</p>
    <div v-if="registered !== undefined" class="mt-3 flex items-center gap-2">
      <h4 class="flex-1 text-gray-600">全員に共通</h4>
      <template v-if="draft === null">
        <button type="button" class="px-3 py-1 rounded border text-gray-600 hover:bg-gray-100" data-testid="remote-instruction-edit" @click="draft = registered ?? ''">{{ registered ? '変更' : '登録' }}</button>
        <button v-if="registered" type="button" class="px-3 py-1 rounded border text-red-600 hover:bg-red-50 disabled:opacity-50" :disabled="saving" data-testid="remote-instruction-delete" @click="save('')">削除</button>
      </template>
    </div>
    <template v-if="draft !== null">
      <textarea
        v-model="draft"
        rows="3"
        maxlength="500"
        aria-label="遠隔点呼の指示事項"
        :placeholder="REMOTE_INSTRUCTION_DEFAULT"
        class="mt-2 w-full px-2 py-1.5 border border-gray-300 rounded-lg"
        data-testid="remote-instruction-input"
      />
      <div class="mt-2 flex justify-end gap-2">
        <button type="button" class="px-3 py-1 rounded border text-gray-600 hover:bg-gray-100" :disabled="saving" data-testid="remote-instruction-cancel" @click="draft = null">やめる</button>
        <button type="button" class="px-3 py-1 rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50" :disabled="saving || !draft.trim()" data-testid="remote-instruction-save" @click="save(draft)">{{ saving ? '保存中...' : '保存' }}</button>
      </div>
    </template>
    <p v-else-if="registered !== undefined" class="mt-2 whitespace-pre-wrap break-words text-gray-800" data-testid="remote-instruction-text">{{ registered || REMOTE_INSTRUCTION_DEFAULT }}<span v-if="!registered" class="ml-2 text-xs text-gray-500">(未登録。乗務員ごとの登録も無ければ、この既定の文を使います)</span></p>
    <p v-if="error" class="mt-2 text-xs text-red-600" data-testid="remote-instruction-error">{{ error }}</p>
    <template v-if="registered !== undefined">
      <EmployeeInstructionList @changed="historyRef?.reload()" />
      <InstructionHistory v-if="history" ref="historyRef" />
    </template>
  </div>
</template>
