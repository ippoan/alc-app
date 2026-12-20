<script setup lang="ts">
/**
 * 着信の番号の持ち主 (LINE WORKS の人) と社員を結び付ける窓。着信履歴 (`PhoneCallHistory`) の「社員と結び付ける」で開く。
 *
 * - 持ち主はサーバーが着信の番号から引く。ここに来るのは名前だけ
 * - 結び付けは血圧の結果の宛先にもなるので、そのことを窓に書く。名前が違うときは赤で出し、もう一度押させる
 * - 同じ名前 (空白を除く) の社員が 1 人なら、初めから選んでおく
 * - だれを結び付けてよいかはサーバーが決める (席の鍵では、席の運行管理者の登録が要り、運行管理者の社員は選べない)
 */
import type { ApiEmployee, PhoneCall } from '~/types'
import { getEmployees, getPhoneCallOwner, linkPhoneCallOwner } from '~/utils/api'

const props = defineProps<{ call: PhoneCall }>()
const emit = defineEmits<{ close: [], linked: [] }>()

/** サーバーが断る理由の語 → 文 */
const REASONS: Record<string, string> = {
  no_seat_manager: 'この PC の運行管理者を登録してから使ってください',
  needs_admin: '運行管理者の社員は、システム管理者の画面の「血圧の通知」で結び付けてください',
  lineworks_user_taken: 'この LINE WORKS の人は、もう社員と結び付いています',
  employee_linked: 'この社員は、もう別の LINE WORKS の人と結び付いています',
  employee_not_found: 'この社員は見つかりません。一覧を開き直してください',
  lineworks_unavailable: 'LINE WORKS に接続できません。時間をおいてやり直してください',
  not_found: 'この番号の人を、LINE WORKS で 1 人に決められませんでした',
  forbidden: 'この PC では結び付けられません',
}
function reason(e: unknown): string {
  const { message } = e as Error
  const word = Object.keys(REASONS).find(w => message.includes(`"${w}"`))
  return word ? REASONS[word]! : message
}

const squash = (s: string) => s.replace(/\s/g, '')

const owner = ref<{ name: string | null, linked: boolean } | null>(null)
const employees = ref<ApiEmployee[]>([])
const employeeId = ref('')
const error = ref<string | null>(null)
const saving = ref(false)
/** 名前が違うまま 1 回押したか (次に押すと結び付ける) */
const confirming = ref(false)

const employee = computed(() => employees.value.find(e => e.id === employeeId.value))
const differs = computed(() => !!employee.value && squash(employee.value.name) !== squash(owner.value?.name ?? ''))
watch(employeeId, () => {
  confirming.value = false
  error.value = null
})

async function load() {
  try {
    const [found, list] = await Promise.all([getPhoneCallOwner(props.call.id), getEmployees('manager-device')])
    owner.value = found
    employees.value = list
    const same = list.filter(e => squash(e.name) === squash(found.name ?? ''))
    if (same.length === 1) employeeId.value = same[0]!.id
  }
  catch (e) {
    error.value = reason(e)
  }
}

async function submit() {
  if (differs.value && !confirming.value) {
    confirming.value = true
    return
  }
  saving.value = true
  error.value = null
  try {
    await linkPhoneCallOwner(props.call.id, employeeId.value)
    emit('linked')
  }
  catch (e) {
    error.value = `結び付けられませんでした: ${reason(e)}`
  }
  saving.value = false
}

function onKeydown(e: KeyboardEvent) {
  // 日本語の変換を取り消す Esc では閉じない
  if (e.key === 'Escape' && !e.isComposing) emit('close')
}
onMounted(() => {
  void load()
  document.addEventListener('keydown', onKeydown)
})
onUnmounted(() => {
  document.removeEventListener('keydown', onKeydown)
})

// 選んでいる途中で新しい版への読み込み直しをさせない
useKioskScreen().declareReloadBlocked(() => employeeId.value !== '')
</script>

<template>
  <!-- 点呼受付では着信履歴が拡大表示 (zoom) の中に居るので、外に出す -->
  <Teleport to="body">
    <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/50" data-testid="phone-link-modal" @click.self="emit('close')">
      <div class="bg-white rounded-2xl shadow-xl w-full max-w-xl mx-4 p-4 space-y-3 max-h-[95vh] overflow-y-auto text-sm">
        <div class="flex items-center justify-between gap-2">
          <h4 class="font-bold">LINE WORKS の人と社員を結び付ける</h4>
          <button type="button" class="px-3 py-1 rounded border" data-testid="phone-link-close" @click="emit('close')">閉じる</button>
        </div>
        <p v-if="error" class="px-3 py-2 rounded text-red-700 bg-red-50" data-testid="phone-link-error">{{ error }}</p>
        <p v-if="!owner" class="py-4 text-center text-gray-400" data-testid="phone-link-loading">{{ error ? '' : '読み込み中…' }}</p>
        <p v-else-if="owner.linked" data-testid="phone-link-done">{{ owner.name ?? 'この番号の人' }} さんは、もう社員と結び付いています。着信履歴の「名前を取り直す」を押すと、名前が付きます</p>
        <!-- 社員の候補は欄の下に重ねて出る。窓の中で切れないように高さを取る -->
        <form v-else class="space-y-3 min-h-80" data-testid="phone-link-form" @submit.prevent="submit">
          <p data-testid="phone-link-owner">{{ owner.name ? `この番号は LINE WORKS の ${owner.name} さんです` : 'この番号の人は LINE WORKS に在りますが、名前が分かりません' }}</p>
          <!-- 候補を閉じる Esc で、窓まで閉じない -->
          <div @keydown.esc.stop>
            <p class="mb-1">結び付ける社員</p>
            <EmployeeSearchSelect v-model="employeeId" :employees="employees" placeholder="名前・社員番号で検索" />
          </div>
          <dl v-if="employee" class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-lg bg-gray-50 p-3" data-testid="phone-link-names">
            <dt class="text-gray-500">LINE WORKS の名前</dt><dd class="font-medium">{{ owner.name ?? '不明' }}</dd>
            <dt class="text-gray-500">選んだ社員</dt><dd class="font-medium">{{ employee.name }}</dd>
          </dl>
          <p v-if="differs" class="text-red-700 font-medium" data-testid="phone-link-differs">氏名が違います{{ confirming ? '。同じ人で間違いなければ、もう一度押してください' : '' }}</p>
          <p class="text-xs text-gray-600" data-testid="phone-link-note">結び付けると、この社員が血圧を測った結果が、この LINE WORKS に届くようになります。取り消しはシステム管理者の画面の「血圧の通知」でできます</p>
          <button type="submit" :disabled="!employee || saving" class="px-4 py-1.5 rounded text-white disabled:opacity-50" :class="confirming ? 'bg-red-600 hover:bg-red-700' : 'bg-blue-600 hover:bg-blue-700'" data-testid="phone-link-submit">{{ saving ? '結び付けています…' : confirming ? '氏名が違うまま結び付ける' : '結び付ける' }}</button>
        </form>
      </div>
    </div>
  </Teleport>
</template>
