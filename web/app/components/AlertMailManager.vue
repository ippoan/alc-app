<script setup lang="ts">
import type { AlertMailKind, AlertMailScope, ApiAlertMailRecipient } from '~/utils/api'
import { addAlertMailRecipient, getAlertMailRecipients, sendAlertMailTest, setAlertMailMember } from '~/utils/api'
import { failureStatus } from '~/utils/employee-lookup-messages'
import { canEditDevAlertMail } from '~/utils/alert-mail-developers'

/**
 * 通知メールの宛先。メールのある宛先 1 行に、通知のグループ 5 つの印を並べる:
 * - 「アルコール検知」: 測定でアルコールを検知したとき (送るのは alc-measurements-worker)
 * - 「点呼の異常」: 予定超過・日常点検の異常・安全判定の中断・遠隔点呼への切り替え・点呼の取消・安全運転判定の不合格 (送るのは tenko-worker)
 * - 「IT点呼通知」: IT点呼・遠隔点呼の着信と運行管理者の判定、毎朝の判定待ちのまとめ (送るのは tenko-worker の NOTICE_KINDS と毎朝のまとめ)
 * - 「通常点呼通知」: 点呼が完了したとき (全区分。送るのは tenko-worker の tenko_completed)
 * - 「機器故障」: 機器の故障を記録したとき (送るのは tenko-worker の equipment_failure)
 * 5 つの組を並行で取り、宛先 id で束ねる。印の出し入れはその組の口へその場で保存する。
 *
 * システム管理者の画面は管理者の鍵、運行管理者の画面は席の鍵で開く (`scope`)。
 * 見えるのはメールのある宛先の名前とメールだけ (LINE の ID・電話番号は出ない口)。
 *
 * 「本番 / 開発用」の切り替えとテスト送信は**アルコール検知の列だけ**に効く。開発用に切り替えると
 * アルコール検知の列はグループ「アルコール検知 (開発用)」(開発用の端末の検知だけが届く。件名に【開発用】) を
 * 読み書きし、他の列は本番の組のまま。切り替えは開発に関わる人のログインのときだけ出す ([`canEditDevAlertMail`])
 */
const props = defineProps<{ scope: AlertMailScope }>()

/** 列の並び (組の種類・見出し・説明) */
const KINDS: readonly { kind: AlertMailKind, label: string, note: string }[] = [
  { kind: 'alcohol', label: 'アルコール検知', note: '測定でアルコールを検知したとき (吹き込みの写真付き)' },
  { kind: 'tenko-anomaly', label: '点呼の異常', note: '予定の時刻を過ぎても点呼が終わらない・日常点検の異常・安全の判定で中断・遠隔点呼への切り替え・点呼の取消・安全運転判定の不合格' },
  { kind: 'tenko-notice', label: 'IT点呼通知', note: 'IT点呼・遠隔点呼の着信と判定の結果、毎朝の判定待ちのまとめ' },
  { kind: 'tenko-normal', label: '通常点呼通知', note: '点呼が完了したとき (自動・遠隔・IT・通常の全区分)' },
  { kind: 'equipment-failure', label: '機器故障', note: '機器の故障を記録したとき (端末からの自動の記録と、故障記録タブからの記録)' },
]

/** 組ごとの印 (`alcohol` だけ指定の値、他は外す) */
function kindFlags(alcohol: boolean): Record<AlertMailKind, boolean> {
  return Object.fromEntries(KINDS.map(k => [k.kind, k.kind === 'alcohol' && alcohol])) as Record<AlertMailKind, boolean>
}

/** 束ねた宛先 1 行 (`member` は組ごとの印) */
interface Row {
  id: string
  name: string
  email: string
  enabled: boolean
  member: Record<AlertMailKind, boolean>
}

const { user } = useAuth()
/** 「本番 / 開発用」の切り替えを出すか (開発に関わる人のログインのときだけ) */
const showDevToggle = computed(() => canEditDevAlertMail(user.value?.email))
/** アルコール検知の列が開発用の組を扱っているか */
const dev = ref(false)
// ログインが外れて切り替えが消えたら本番の組へ戻す
watch(showDevToggle, (show) => { if (!show) selectDev(false) })

/** 組ごとの口に渡す「開発用か」(アルコール検知の列だけ切り替えに従う) */
function devFor(kind: AlertMailKind): boolean {
  return kind === 'alcohol' && dev.value
}

/** 列の見出し (開発用のときのアルコール検知は「(開発用)」を付ける) */
function labelOf(k: { kind: AlertMailKind, label: string }): string {
  return devFor(k.kind) ? `${k.label} (開発用)` : k.label
}

const rows = ref<Row[]>([])
const loaded = ref(false)
const listError = ref('')
const saveError = ref('')
const busy = ref<Set<string>>(new Set())

const newName = ref('')
const newEmail = ref('')
/** 追加する宛先を入れる組 (既定はアルコール検知だけ) */
const newKinds = ref<Record<AlertMailKind, boolean>>(kindFlags(true))
const adding = ref(false)

const testing = ref(false)
const testResult = ref<{ ok: boolean, message: string } | null>(null)

/** 組ごとの人数 (有効な宛先で印が入っているもの) */
function countOf(kind: AlertMailKind): number {
  return rows.value.filter(r => r.member[kind] && r.enabled).length
}

/** メールの形 (保存前の目安。最終の判定はサーバー) */
function looksLikeEmail(v: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim())
}
const selectedNewKinds = computed(() => KINDS.map(k => k.kind).filter(k => newKinds.value[k]))
const canAdd = computed(() => !adding.value && newName.value.trim() !== '' && looksLikeEmail(newEmail.value) && selectedNewKinds.value.length > 0)

function reasonOf(e: unknown, fallback: string): string {
  const status = failureStatus(e)
  if (status === 403) return 'この画面からは変更できません (権限がありません)'
  if (status === 400) return 'メールアドレスの形が正しくありません'
  return fallback
}

/** 組ごとの一覧を宛先 id で 1 行に束ねる (並びは最初に現れた順) */
function merge(lists: { kind: AlertMailKind, recipients: ApiAlertMailRecipient[] }[]): Row[] {
  const byId = new Map<string, Row>()
  for (const { kind, recipients } of lists) {
    for (const r of recipients) {
      let row = byId.get(r.id)
      if (!row) {
        row = { id: r.id, name: r.name, email: r.email, enabled: r.enabled, member: kindFlags(false) }
        byId.set(r.id, row)
      }
      row.member[kind] = r.member
    }
  }
  return [...byId.values()]
}

async function load() {
  try {
    const lists = await Promise.all(KINDS.map(async ({ kind }) => ({
      kind,
      recipients: (await getAlertMailRecipients(props.scope, devFor(kind), kind)).recipients,
    })))
    rows.value = merge(lists)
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

/** 本番 / 開発用を切り替える (結果の表示は残さない) */
function selectDev(next: boolean) {
  if (dev.value === next) return
  dev.value = next
  rows.value = []
  loaded.value = false
  saveError.value = ''
  testResult.value = null
  void load()
}

async function toggle(r: Row, kind: AlertMailKind, ev: Event) {
  const el = ev.target as HTMLInputElement
  const member = el.checked
  const key = `${r.id}:${kind}`
  busy.value = new Set(busy.value).add(key)
  saveError.value = ''
  try {
    await setAlertMailMember(props.scope, r.id, member, devFor(kind), kind)
    r.member[kind] = member
  }
  catch (e) {
    el.checked = r.member[kind]
    saveError.value = reasonOf(e, '保存できませんでした')
  }
  finally {
    const next = new Set(busy.value)
    next.delete(key)
    busy.value = next
  }
}

/** 最初にチェックした組へ宛先を足し、残りの組には後から入れる */
async function add() {
  if (!canAdd.value) return
  adding.value = true
  saveError.value = ''
  const [first, ...rest] = selectedNewKinds.value as [AlertMailKind, ...AlertMailKind[]]
  try {
    const added = await addAlertMailRecipient(props.scope, { name: newName.value.trim(), email: newEmail.value.trim() }, devFor(first), first)
    for (const kind of rest) await setAlertMailMember(props.scope, added.id, true, devFor(kind), kind)
    newName.value = ''
    newEmail.value = ''
    newKinds.value = kindFlags(true)
  }
  catch (e) {
    saveError.value = reasonOf(e, '宛先を追加できませんでした')
  }
  finally {
    adding.value = false
  }
  // 途中で失敗しても、保存できたところまでを表に出す
  await load()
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
    <div v-if="showDevToggle" class="flex items-center gap-2 flex-wrap">
      <div class="flex gap-1 bg-blue-100 rounded-lg p-1 w-fit" data-testid="alert-mail-env">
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
      <span class="text-xs text-gray-500">アルコール検知の列だけが切り替わります</span>
    </div>

    <div class="bg-white rounded-xl p-4 shadow-sm space-y-2">
      <p class="text-sm text-gray-600">印を入れた宛先に、それぞれのときメールが届きます。</p>
      <ul class="text-sm text-gray-600 space-y-1">
        <li v-for="k in KINDS" :key="k.kind" :data-testid="`alert-mail-note-${k.kind}`">
          <span class="font-medium text-gray-800">{{ labelOf(k) }}</span>
          <span class="ml-1 text-xs text-gray-500">({{ countOf(k.kind) }} 人)</span>:
          <template v-if="devFor(k.kind)">
            開発用の端末で検知したときだけ (件名に【開発用】)。本番の宛先には届きません。
          </template>
          <template v-else>
            {{ k.note }}
          </template>
        </li>
      </ul>
      <div class="flex items-center gap-3 flex-wrap">
        <button
          data-testid="alert-mail-test"
          :disabled="testing || countOf('alcohol') === 0"
          class="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm disabled:opacity-50 hover:bg-blue-700"
          @click="sendTest"
        >
          {{ testing ? '送信中...' : `アルコール検知のテスト送信 (${countOf('alcohol')} 人)` }}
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

    <div class="bg-white rounded-xl shadow-sm overflow-x-auto">
      <table class="w-full text-sm">
        <thead class="bg-gray-50 text-gray-600">
          <tr>
            <th class="px-4 py-2 text-left">名前</th>
            <th class="px-4 py-2 text-left">メール</th>
            <th v-for="k in KINDS" :key="k.kind" class="px-2 py-2 text-center whitespace-nowrap">{{ labelOf(k) }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in rows" :key="r.id" class="border-t" data-testid="alert-mail-row">
            <td class="px-4 py-2">
              {{ r.name }}
              <span v-if="!r.enabled" class="ml-1 text-xs text-gray-400">(無効)</span>
            </td>
            <td class="px-4 py-2 text-gray-700">{{ r.email }}</td>
            <td v-for="k in KINDS" :key="k.kind" class="px-2 py-2 text-center">
              <input
                type="checkbox"
                :checked="r.member[k.kind]"
                :disabled="busy.has(`${r.id}:${k.kind}`)"
                :aria-label="`${r.name} ${labelOf(k)}`"
                :data-testid="`alert-mail-member-${k.kind}-${r.id}`"
                @change="toggle(r, k.kind, $event)"
              >
            </td>
          </tr>
          <tr v-if="loaded && !listError && rows.length === 0" class="border-t">
            <td colspan="5" class="px-4 py-4 text-center text-gray-400" data-testid="alert-mail-empty">宛先がありません</td>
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
      <div class="flex flex-wrap gap-4 text-sm text-gray-700">
        <label v-for="k in KINDS" :key="k.kind" class="flex items-center gap-1">
          <input v-model="newKinds[k.kind]" type="checkbox" :data-testid="`alert-mail-new-${k.kind}`">
          {{ labelOf(k) }}
        </label>
      </div>
      <p class="text-xs text-gray-500">追加した宛先には、選んだ通知の印が入ります。1 つ以上選んでください。</p>
    </div>
  </div>
</template>
