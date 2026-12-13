<script setup lang="ts">
import type { AlertMailKind, AlertMailScope, ApiAlertMailRecipient } from '~/utils/api'
import { addAlertMailRecipient, getAlertMailRecipients, sendAlertMailTest, setAlertMailMember } from '~/utils/api'
import { failureStatus } from '~/utils/employee-lookup-messages'
import { canEditDevAlertMail } from '~/utils/alert-mail-developers'

/**
 * アルコール検知メールの宛先 (通知のグループ「アルコール検知」)。測定でアルコールを検知すると、
 * ここで選んだ宛先へ 1 人 1 通のメールが届く (送るのは alc-measurements-worker)。
 * メールの宛先の追加・チェックでの出し入れ・テスト送信ができる。変更はその場で保存する。
 *
 * システム管理者の画面は管理者の鍵、運行管理者の画面は席の鍵で開く (`scope`)。
 * 見えるのはメールのある宛先の名前とメールだけ (LINE の ID・電話番号は出ない口)。
 *
 * 「本番 / 開発用」で宛先の組を切り替える。開発用の端末 (開発用の鍵) で検知したメールは開発用の組
 * (グループ「アルコール検知 (開発用)」、件名に【開発用】) にだけ届き、本番の組には届かない。
 * 切り替えは開発に関わる人のログインのときだけ出す ([`canEditDevAlertMail`])。それ以外は本番の組だけ
 *
 * `kind="tenko-anomaly"` は通知のグループ「点呼の異常」(予定超過・日常点検の異常・安全判定の中断の
 * メール。送るのは tenko-worker)。開発用の組もテスト送信も無いので、切り替えとテスト送信は出さない
 */
const props = withDefaults(defineProps<{ scope: AlertMailScope, kind?: AlertMailKind }>(), { kind: 'alcohol' })

/** 「点呼の異常」の組を扱っているか */
const isTenkoAnomaly = computed(() => props.kind === 'tenko-anomaly')
/** 本番の組の説明 (kind ごと) */
const description = computed(() => isTenkoAnomaly.value
  ? '予定の時刻を過ぎても点呼が終わらないとき・日常点検で異常があったとき・安全の判定で中断したときに、ここに入っている宛先へメールが届きます。'
  : '測定でアルコールを検知すると、チェックを入れた宛先にメールが届きます (吹き込みの写真付き)。')

const { user } = useAuth()
/** 「本番 / 開発用」の切り替えを出すか (アルコール検知で、開発に関わる人のログインのときだけ) */
const showDevToggle = computed(() => !isTenkoAnomaly.value && canEditDevAlertMail(user.value?.email))
/** 開発用の宛先の組を扱っているか */
const dev = ref(false)
// ログインが外れて切り替えが消えたら本番の組へ戻す
watch(showDevToggle, (show) => { if (!show) selectDev(false) })
const recipients = ref<ApiAlertMailRecipient[]>([])
const loaded = ref(false)
const listError = ref('')
const saveError = ref('')
const busy = ref<Set<string>>(new Set())

const newName = ref('')
const newEmail = ref('')
const adding = ref(false)

const testing = ref(false)
const testResult = ref<{ ok: boolean, message: string } | null>(null)

const memberCount = computed(() => recipients.value.filter(r => r.member && r.enabled).length)

/** メールの形 (保存前の目安。最終の判定はサーバー) */
function looksLikeEmail(v: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim())
}
const canAdd = computed(() => !adding.value && newName.value.trim() !== '' && looksLikeEmail(newEmail.value))

function reasonOf(e: unknown, fallback: string): string {
  const status = failureStatus(e)
  if (status === 403) return 'この画面からは変更できません (権限がありません)'
  if (status === 400) return 'メールアドレスの形が正しくありません'
  return fallback
}

async function load() {
  try {
    recipients.value = (await getAlertMailRecipients(props.scope, dev.value, props.kind)).recipients
    listError.value = ''
  }
  catch (e) {
    listError.value = reasonOf(e, '宛先を取得できませんでした')
  }
  finally {
    loaded.value = true
  }
}

onMounted(load)

/** 本番 / 開発用を切り替える (結果の表示と入力中の値は残さない) */
function selectDev(next: boolean) {
  if (dev.value === next) return
  dev.value = next
  recipients.value = []
  loaded.value = false
  saveError.value = ''
  testResult.value = null
  void load()
}

async function toggle(r: ApiAlertMailRecipient, ev: Event) {
  const el = ev.target as HTMLInputElement
  const member = el.checked
  busy.value = new Set(busy.value).add(r.id)
  saveError.value = ''
  try {
    await setAlertMailMember(props.scope, r.id, member, dev.value, props.kind)
    r.member = member
  }
  catch (e) {
    el.checked = r.member
    saveError.value = reasonOf(e, '保存できませんでした')
  }
  finally {
    const next = new Set(busy.value)
    next.delete(r.id)
    busy.value = next
  }
}

async function add() {
  if (!canAdd.value) return
  adding.value = true
  saveError.value = ''
  try {
    await addAlertMailRecipient(props.scope, { name: newName.value.trim(), email: newEmail.value.trim() }, dev.value, props.kind)
    newName.value = ''
    newEmail.value = ''
    await load()
  }
  catch (e) {
    saveError.value = reasonOf(e, '宛先を追加できませんでした')
  }
  finally {
    adding.value = false
  }
}

async function sendTest() {
  testing.value = true
  testResult.value = null
  try {
    const r = await sendAlertMailTest(props.scope, dev.value)
    testResult.value = r.failed > 0
      ? { ok: false, message: `${r.sent} 通送りました (${r.failed} 通は送れませんでした)` }
      : { ok: true, message: `${r.sent} 通送りました` }
  }
  catch (e) {
    const status = failureStatus(e)
    testResult.value = {
      ok: false,
      message: status === 409 ? '宛先がいません' : status === 503 ? 'メールを送れない状態です' : reasonOf(e, 'テスト送信に失敗しました'),
    }
  }
  finally {
    testing.value = false
  }
}
</script>

<template>
  <div class="space-y-4" data-testid="alert-mail">
    <div v-if="showDevToggle" class="flex gap-1 bg-blue-100 rounded-lg p-1 w-fit" data-testid="alert-mail-env">
      <button
        v-for="opt in [{ dev: false, label: '本番' }, { dev: true, label: '開発用' }]"
        :key="opt.label"
        :data-testid="opt.dev ? 'alert-mail-dev' : 'alert-mail-prod'"
        class="px-4 py-1.5 rounded-md text-sm font-medium"
        :class="dev === opt.dev ? 'bg-white text-blue-800 shadow-sm' : 'text-blue-700 hover:text-blue-900'"
        @click="selectDev(opt.dev)"
      >
        {{ opt.label }}
      </button>
    </div>

    <div class="bg-white rounded-xl p-4 shadow-sm space-y-2">
      <p v-if="!dev" class="text-sm text-gray-600" data-testid="alert-mail-note">
        {{ description }}
      </p>
      <p v-else class="text-sm text-gray-600" data-testid="alert-mail-dev-note">
        開発用の端末で検知したときだけ、チェックを入れた宛先にメールが届きます (件名に【開発用】)。本番の宛先には届きません。
      </p>
      <div v-if="!isTenkoAnomaly" class="flex items-center gap-3 flex-wrap">
        <button
          data-testid="alert-mail-test"
          :disabled="testing || memberCount === 0"
          class="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm disabled:opacity-50 hover:bg-blue-700"
          @click="sendTest"
        >
          {{ testing ? '送信中...' : `テスト送信 (${memberCount} 人)` }}
        </button>
        <span
          v-if="testResult"
          data-testid="alert-mail-test-result"
          class="text-sm"
          :class="testResult.ok ? 'text-green-700' : 'text-red-600'"
        >{{ testResult.message }}</span>
      </div>
    </div>

    <p v-if="listError" data-testid="alert-mail-list-error" class="text-sm text-red-600">{{ listError }}</p>
    <p v-if="saveError" data-testid="alert-mail-save-error" class="text-sm text-red-600">{{ saveError }}</p>

    <div class="bg-white rounded-xl shadow-sm overflow-hidden">
      <table class="w-full text-sm">
        <thead class="bg-gray-50 text-gray-600">
          <tr>
            <th class="px-4 py-2 text-center w-16">送る</th>
            <th class="px-4 py-2 text-left">名前</th>
            <th class="px-4 py-2 text-left">メール</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in recipients" :key="r.id" class="border-t" data-testid="alert-mail-row">
            <td class="px-4 py-2 text-center">
              <input
                type="checkbox"
                :checked="r.member"
                :disabled="busy.has(r.id)"
                :data-testid="`alert-mail-member-${r.id}`"
                @change="toggle(r, $event)"
              >
            </td>
            <td class="px-4 py-2">
              {{ r.name }}
              <span v-if="!r.enabled" class="ml-1 text-xs text-gray-400">(無効)</span>
            </td>
            <td class="px-4 py-2 text-gray-700">{{ r.email }}</td>
          </tr>
          <tr v-if="loaded && !listError && recipients.length === 0" class="border-t">
            <td colspan="3" class="px-4 py-4 text-center text-gray-400" data-testid="alert-mail-empty">宛先がありません</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="bg-white rounded-xl p-4 shadow-sm space-y-2">
      <h3 class="text-sm font-semibold text-gray-700">宛先を追加</h3>
      <div class="flex flex-wrap gap-2">
        <input
          v-model="newName"
          data-testid="alert-mail-new-name"
          placeholder="名前"
          class="flex-1 min-w-32 px-3 py-2 border border-gray-300 rounded-lg text-sm"
        >
        <input
          v-model="newEmail"
          data-testid="alert-mail-new-email"
          type="email"
          placeholder="メールアドレス"
          class="flex-[2] min-w-48 px-3 py-2 border border-gray-300 rounded-lg text-sm"
          @keyup.enter="add"
        >
        <button
          data-testid="alert-mail-add"
          :disabled="!canAdd"
          class="px-4 py-2 bg-green-600 text-white rounded-lg text-sm disabled:opacity-50 hover:bg-green-700"
          @click="add"
        >
          {{ adding ? '追加中...' : '追加' }}
        </button>
      </div>
      <p class="text-xs text-gray-500">追加した宛先にはすぐにチェックが入ります。</p>
    </div>
  </div>
</template>
