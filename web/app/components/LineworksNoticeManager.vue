<script setup lang="ts">
import type { AlertMailScope, ApiLineworksNoticeCandidate, ApiLineworksNoticeRecipient, LineworksNoticeGroup } from '~/utils/api'
import { getLineworksNotice, getLineworksNoticeCandidates, setLineworksNoticeMember } from '~/utils/api'
import { failureStatus } from '~/utils/employee-lookup-messages'

/**
 * LINE WORKS の知らせの宛先 (`group`)。
 * - `phone-unnamed` (既定): 名前の無い着信 (送るのは alc-tenko-worker の `phone_calls.rs`。グループ「着信の名前なし」)
 * - `tenko-sheet`: 点呼簿の振り分け (13 時。送るのは alc-tenko-worker の `sheet_runs.rs`。誰も居なければ「着信の名前なし」へ送る)
 * - `bug-report`: 不具合報告 (画面の「報告 システム管理者」。宛先の人と報告者のグループ「alc報告 ○○」に届く。システム管理者の画面だけ)
 * 印の出し入れはその場で保存する。一覧に居ない人は「人を足す」で LINE WORKS のメンバーから選ぶ。
 *
 * システム管理者の画面は管理者の鍵、運行管理者の画面は席の鍵で開く (`scope`)。見えるのは名前と LINE WORKS の user_id だけ。
 * グループは、使える bot が在れば一覧を開いたときにサーバーが作る。
 */
const props = withDefaults(defineProps<{ scope: AlertMailScope, group?: LineworksNoticeGroup }>(), { group: 'phone-unnamed' })

const TEXT: Record<LineworksNoticeGroup, { title: string, description: string }> = {
  'phone-unnamed': { title: '名前の無い着信', description: '着信のたびに届きます。電話帳に登録した番号は届きません。' },
  'tenko-sheet': { title: '点呼簿の振り分け', description: '点呼簿に、まだ振り分けていない日か「要確認」が残っていると、13 時に届きます (日曜・祝日は届きません)。' },
  'bug-report': { title: '不具合報告', description: 'alc の画面の「報告 システム管理者」の報告が、ここに入れた人と報告者のグループ「alc報告 ○○」に LINE WORKS で届きます。' },
}
const text = computed(() => TEXT[props.group])
/** 届く人が居ないときの文 */
const nobody = computed(() => props.group === 'tenko-sheet' ? '誰も選んでいない間は、「名前の無い着信」の宛先に届きます' : '誰にも届きません')

const bot = ref(false)
const recipients = ref<ApiLineworksNoticeRecipient[]>([])
const loaded = ref(false)
const listError = ref('')
const saveError = ref('')
/** 保存中の人 (LINE WORKS の user_id) */
const busy = ref<Set<string>>(new Set())

const picking = ref(false)
const candidates = ref<ApiLineworksNoticeCandidate[] | null>(null)
const candidatesError = ref('')
const filter = ref('')

/** 知らせが届く人が居るか (無効な宛先には届かない) */
const reachable = computed(() => recipients.value.some(r => r.member && r.enabled))

/** 名前で絞り込んだ候補 (すでに入っている人は除く。空白と大文字小文字は無視) */
const shownCandidates = computed(() => {
  const squeeze = (s: string) => s.replace(/\s/g, '').toLowerCase()
  const members = new Set(recipients.value.filter(r => r.member).map(r => r.lineworks_user_id))
  const needle = squeeze(filter.value)
  return (candidates.value ?? []).filter(c => !members.has(c.user_id) && squeeze(c.user_name).includes(needle))
})

function reasonOf(e: unknown, fallback: string): string {
  return failureStatus(e) === 403 ? 'この画面からは変更できません (権限がありません)' : fallback
}

async function load() {
  try {
    const got = await getLineworksNotice(props.scope, props.group)
    bot.value = got.bot
    recipients.value = got.recipients
    listError.value = ''
    loaded.value = true
  }
  catch (e) {
    listError.value = reasonOf(e, '宛先を取得できませんでした')
  }
}

onMounted(load)

/** 1 人を入れる / 外す。保存できたら true */
async function save(userId: string, name: string, member: boolean): Promise<boolean> {
  busy.value = new Set(busy.value).add(userId)
  saveError.value = ''
  try {
    await setLineworksNoticeMember(props.scope, { lineworks_user_id: userId, name, member }, props.group)
    return true
  }
  catch (e) {
    saveError.value = reasonOf(e, '保存できませんでした')
    return false
  }
  finally {
    const next = new Set(busy.value)
    next.delete(userId)
    busy.value = next
  }
}

async function toggle(r: ApiLineworksNoticeRecipient, ev: Event) {
  const el = ev.target as HTMLInputElement
  if (await save(r.lineworks_user_id, r.name, el.checked)) r.member = el.checked
  else el.checked = r.member
}

async function add(c: ApiLineworksNoticeCandidate) {
  if (await save(c.user_id, c.user_name, true)) await load()
}

/** 「人を足す」を開く / 閉じる。候補は開いたときだけ取る */
async function togglePicking() {
  picking.value = !picking.value
  if (!picking.value) return
  filter.value = ''
  candidates.value = null
  candidatesError.value = ''
  try {
    candidates.value = (await getLineworksNoticeCandidates(props.scope, props.group)).users
  }
  catch (e) {
    candidatesError.value = e instanceof Error && e.message.includes('missing_scope')
      ? 'LINE WORKS の bot にメンバーを読む権限 (scope) が無いため、候補を出せません。LINE WORKS Developer Console で権限を足してください'
      : reasonOf(e, 'LINE WORKS のメンバーを取得できませんでした')
  }
}
</script>

<template>
  <div class="space-y-4" data-testid="lineworks-notice" :data-group="group">
    <p v-if="listError" data-testid="lineworks-notice-list-error" class="text-sm text-red-600">{{ listError }}</p>
    <p v-if="loaded && !bot" data-testid="lineworks-notice-no-bot" class="bg-white rounded-xl p-4 shadow-sm text-sm text-gray-600">
      LINE WORKS の bot が設定されていません
    </p>

    <template v-else-if="loaded">
      <div class="bg-white rounded-xl p-4 shadow-sm space-y-2">
        <h3 class="text-sm font-semibold text-gray-700">{{ text.title }}</h3>
        <p class="text-sm text-gray-600">{{ text.description }}</p>
        <p v-if="!reachable" data-testid="lineworks-notice-nobody" class="text-sm font-medium text-red-600">{{ nobody }}</p>
      </div>

      <p v-if="saveError" data-testid="lineworks-notice-save-error" class="text-sm text-red-600">{{ saveError }}</p>

      <ul v-if="recipients.length > 0" class="bg-white rounded-xl shadow-sm divide-y">
        <li v-for="r in recipients" :key="r.lineworks_user_id" data-testid="lineworks-notice-row">
          <label class="flex items-center gap-3 px-4 py-2 text-sm">
            <input
              type="checkbox"
              :checked="r.member"
              :disabled="busy.has(r.lineworks_user_id)"
              :data-testid="`lineworks-notice-member-${r.lineworks_user_id}`"
              @change="toggle(r, $event)"
            >
            <span>{{ r.name }}</span>
            <span v-if="!r.enabled" class="text-xs text-gray-400">(無効)</span>
          </label>
        </li>
      </ul>

      <div class="bg-white rounded-xl p-4 shadow-sm space-y-2">
        <button
          data-testid="lineworks-notice-pick"
          class="px-4 py-2 bg-green-600 text-white rounded-lg text-sm hover:bg-green-700"
          @click="togglePicking"
        >
          {{ picking ? '閉じる' : '人を足す' }}
        </button>
        <template v-if="picking">
          <p v-if="candidatesError" data-testid="lineworks-notice-candidates-error" class="text-sm text-red-600">{{ candidatesError }}</p>
          <p v-else-if="!candidates" data-testid="lineworks-notice-candidates-loading" class="text-sm text-gray-500">LINE WORKS のメンバーを取得しています...</p>
          <template v-else>
            <input
              v-model="filter"
              data-testid="lineworks-notice-filter"
              placeholder="名前で絞り込む"
              class="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
            >
            <ul class="max-h-80 overflow-y-auto border border-gray-200 rounded-lg divide-y">
              <li v-for="c in shownCandidates" :key="c.user_id">
                <button
                  data-testid="lineworks-notice-candidate"
                  :disabled="busy.has(c.user_id)"
                  class="w-full px-3 py-2 text-left text-sm hover:bg-gray-50 disabled:opacity-50"
                  @click="add(c)"
                >
                  {{ c.user_name }}
                </button>
              </li>
              <li v-if="shownCandidates.length === 0" data-testid="lineworks-notice-candidates-empty" class="px-3 py-2 text-sm text-gray-400">該当する人がいません</li>
            </ul>
          </template>
        </template>
      </div>
    </template>
  </div>
</template>
