<script setup lang="ts">
/**
 * 指静脈の端末ごとの一時除外 (Refs ippoan/alc-app#745)。
 *
 * 指静脈の登録が端末のモジュールの重複検査で止まると、端末が一致した相手 (B) を照合で特定して管理者へメールを送る。
 * メールのリンク (`?employee_id=<B>&device_id=<端末>&from=<登録しようとした人>`) でこの画面を開き、B をその端末だけ
 * 一時除外する。端末は次の同期で B の記録をモジュールから消し、B がその端末で本人確認すると登録し直しを案内する。
 * 登録し直すと除外は外れる。ここでは除外中の一覧と取り消しもできる。
 *
 * 除外より先に「紛れている本を抜く」を出す (Refs ippoan/alc-app#745): B の記録の本ごとに、本人の他の本との点数と A の指との
 * 点数を並べ、A と合う本だけをその端末の分から抜く。B は抜いた残りで本人確認が通り、次の本人確認で登録し直しを案内される。
 * 元に戻せる。B がその端末で登録し直すと抜いた記録は外れる。口が無い古いサーバー (404) ではこの節を出さない。
 * その端末が混ぜない記録を使う設定なら、リンクの `pick=own` をそのまま渡す (この画面には切り替えを作らない)。
 *
 * 重複の相手 (`from`) が無くても開ける「相手なしモード」(管理画面の端末の枠一覧の「本を見る」から): 本ごとに本人の他の本との
 * 点数 (s0 / s1 / s2) と記号 (○ 端末の照合と同じ規則 A/B/C で本人の他の本と合う / × 合わない / − 点数 0 でまったく似ていない) を
 * 並べ、× と − を初めから選んでおく (「合わない本を選ぶ」で選び直せる)。日報の厳しい線は補助の列。古いサーバー (`verified` 無し) は日報の線で判定。
 * 一時除外の節は出さない (重複の相手がいないため)。
 *
 * ログインの守り方は `device-approve.vue` と同じ (未ログインはログインへ送り、戻り先にこのページを渡す)。
 */
import {
  initApi,
  createVeinDeviceExclusion,
  createVeinBaseTrim,
  createVeinRecordTrim,
  deleteVeinDeviceExclusion,
  getEmployeeById,
  getVeinBaseTrimCandidates,
  getVeinTrimCandidates,
  listVeinDeviceExclusions,
  listVeinRecordTrims,
  revertVeinBaseTrim,
  revertVeinRecordTrim,
  type ApiVeinBaseTrim,
  type ApiVeinDeviceExclusion,
  type ApiVeinRecordTrim,
  type ApiVeinTrimCandidates,
  type ApiVeinTrimScore,
  type ApiVeinTrimTemplate,
} from '~/utils/api'
import { removedSummary, MAX_TRIM, MIN_REMAIN, autoSelectBooks, baseTrimErrorText, bookLabel, maxRemovable, mismatchCountOf, mismatchedWorstFirst, needsReenroll, selfMark, selfScoreText, strictText } from '~/utils/vein-trim-view'

const config = useRuntimeConfig()
const route = useRoute()
const { isAuthenticated, loginWithGoogleRedirect, user, accessToken, deviceTenantId, refreshAccessToken } = useAuth()

initApi(
  config.public.apiBase as string,
  () => accessToken.value,
  () => deviceTenantId.value,
  () => refreshAccessToken(),
)

function queryText(key: string): string {
  const v = route.query[key]
  return typeof v === 'string' ? v : ''
}

/** メールのリンクで渡される、除外する人 (B)・端末・登録しようとした人 (A) */
const targetEmployeeId = queryText('employee_id')
const targetDeviceId = queryText('device_id')
const fromEmployeeId = queryText('from')
const hasTarget = targetEmployeeId !== '' && targetDeviceId !== ''
/** 重複の相手が無い (端末の枠一覧の「本を見る」から開いた) か */
const noPartner = fromEmployeeId === ''
/** その端末が混ぜない記録を使う設定なら `own` (候補と抜くの両方に渡す。無ければ混ぜた記録) */
const pick = queryText('pick') === 'own' ? 'own' as const : undefined

const isAdmin = computed(() => user.value?.role === 'admin')

const exclusions = ref<ApiVeinDeviceExclusion[]>([])
const loading = ref(false)
const loadError = ref<string | null>(null)
const busy = ref(false)
const actionError = ref<string | null>(null)
const excludedNow = ref(false)
/** 社員の氏名 (引けなければ null) */
const targetName = ref<string | null>(null)
const fromName = ref<string | null>(null)

/** 本を抜く候補 (null = 読み込み前・口が無い・B に承認済みの記録が無い → 節を出さない)。相手なしは基の記録の全本 */
const candidates = ref<Pick<ApiVeinTrimCandidates, 'templates' | 'partner_source' | 'active_trim'> | null>(null)
/** 相手なし: 基の記録から抜いている本 (抜いていなければ null)。`candidates.templates` は抜いている間も元の記録の全本 */
const baseTrim = ref<ApiVeinBaseTrim | null>(null)
const candidatesError = ref<string | null>(null)
/** 抜くと選んだ本 (`index`) */
const selected = ref<number[]>([])
const trimmedNow = ref(false)
/** 「外す前に戻す」の確認を出しているか (基の記録) */
const revertBaseConfirm = ref(false)
/** 効いている、本を抜いた記録の一覧 */
const trims = ref<ApiVeinRecordTrim[]>([])
const trimsError = ref<string | null>(null)

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/** 氏名を引く。引けなければ null (画面は「別の人」などに読み替える) */
async function nameOf(employeeId: string): Promise<string | null> {
  if (!employeeId) return null
  try {
    return (await getEmployeeById(employeeId, 'admin')).name || null
  }
  catch {
    return null
  }
}

/** リンクの組み合わせが既に除外中か */
const alreadyExcluded = computed(() => exclusions.value.some(x => x.employee_id === targetEmployeeId && x.device_id === targetDeviceId))

const targetLabel = computed(() => targetName.value ? `${targetName.value} さん` : 'この人')
const fromLabel = computed(() => fromName.value ? `${fromName.value} さん` : '別の人')

async function loadList(): Promise<void> {
  loading.value = true
  loadError.value = null
  try {
    exclusions.value = await listVeinDeviceExclusions()
  }
  catch (e) {
    loadError.value = `一時除外の一覧を読み込めませんでした: ${messageOf(e)}`
  }
  finally {
    loading.value = false
  }
}

async function loadTrims(): Promise<void> {
  trimsError.value = null
  try {
    trims.value = await listVeinRecordTrims()
  }
  catch (e) {
    trimsError.value = `枚を外している記録の一覧を読み込めませんでした: ${messageOf(e)}`
  }
}

/** 本ごとの見立てを取り、選んだ本を勧められた本に戻す */
async function loadCandidates(): Promise<void> {
  candidatesError.value = null
  try {
    if (noPartner) {
      // 相手なし: 端末ごとではなく基の記録で見る
      const base = await getVeinBaseTrimCandidates(targetEmployeeId)
      baseTrim.value = base?.base_trim ?? null
      candidates.value = base ? { templates: base.templates, partner_source: base.partner_source, active_trim: null } : null
    }
    else {
      baseTrim.value = null
      candidates.value = await getVeinTrimCandidates(targetEmployeeId, targetDeviceId, fromEmployeeId || undefined, pick)
    }
    selected.value = initialSelection(candidates.value?.templates ?? [])
  }
  catch (e) {
    candidatesError.value = `記録の枚を読み込めませんでした: ${noPartner ? baseTrimErrorText(e) : messageOf(e)}`
  }
}

async function load(): Promise<void> {
  const names = hasTarget
    ? Promise.all([nameOf(targetEmployeeId), nameOf(fromEmployeeId)])
    : Promise.resolve([null, null] as const)
  await Promise.all([loadList(), loadTrims(), hasTarget ? loadCandidates() : undefined])
  ;[targetName.value, fromName.value] = await names
}

/** 抜いている本 (相手なし。元の記録の位置) */
const removedNow = computed(() => baseTrim.value?.removed_indexes ?? [])
/** 抜いた本を除いた残りの本 (相手なしの判定・自動選択・合わない本の数はこれで見る) */
const remaining = computed(() => (candidates.value?.templates ?? []).filter(t => !removedNow.value.includes(t.index)))
/** 相手なしで抜ける本の数の上限 (元の本が 4 本以下なら 0 = 抜けない。5 本なら 1 本まで) */
const maxRemove = computed(() => maxRemovable(candidates.value?.templates.length ?? 0))

/** あと何本抜けるか (抜き済みを含めた合計で上限を見る) */
const roomLeft = computed(() => Math.max(0, maxRemove.value - removedNow.value.length))

/** 最初に選んでおく本: 相手ありは勧める本、相手なしは抜いていればその本、無ければ合わない本の悪い順に最大 2 本 (`verified` が返っているときだけ) */
function initialSelection(templates: ApiVeinTrimTemplate[]): number[] {
  if (!noPartner) return templates.filter(t => t.suggested).map(t => t.index)
  // 抜いている人は自動選択しない (抜き済みの本はチェックの対象にしない)
  if (removedNow.value.length > 0) return []
  return autoSelectBooks(templates).slice(0, maxRemovable(templates.length))
}

/** 「合わない本を選ぶ」: 合わない本の悪い順に最大 2 本を選び直す (手で外した後に戻せる) */
function selectMismatched(): void {
  selected.value = mismatchedWorstFirst(remaining.value).slice(0, roomLeft.value).map(t => t.index)
}

/** 合わない本の数 (3 本以上なら上限の案内を出す) */
const mismatchCount = computed(() => mismatchCountOf(remaining.value))
/** 合わない本が 3 本以上: 自動選択せず登録し直しを勧める */
const reenroll = computed(() => noPartner && needsReenroll(remaining.value))

/** 相手なしは上限まで: 上限に達したら選んでいない本のチェックを無効にする (元の本が少なければ全部無効) */
function checkDisabled(index: number): boolean {
  return busy.value || (noPartner && (maxRemove.value === 0 || (selected.value.length >= roomLeft.value && !selected.value.includes(index))))
}

/** 点数の見せ方: 一番高い点数と、一致したか。比べる相手が無ければ「-」 */
function scoreText(s: ApiVeinTrimScore | null): string {
  if (!s || s.scores.length === 0) return '-'
  return `${Math.max(...s.scores)} (${s.pass ? '一致' : '不一致'})`
}

/** 全部の本を選ぶと記録が空になるので抜けない */
const selectedAll = computed(() => candidates.value !== null && selected.value.length >= candidates.value.templates.length)
/** 相手なしで、元の本が少なくて (4 本以下) 画面では抜けない */
const tooFewBooks = computed(() => noPartner && candidates.value !== null && maxRemove.value === 0)

function toggle(index: number, on: boolean): void {
  selected.value = on ? [...selected.value, index] : selected.value.filter(i => i !== index)
}

async function trim(): Promise<void> {
  busy.value = true
  actionError.value = null
  try {
    // 相手なしは基の記録から抜く (全端末に効く。基の記録は退避した元から組み直すので、送るのは「抜き済み + 新しく選んだ本」の全部)
    const books = [...(noPartner ? removedNow.value : []), ...selected.value].sort((a, b) => a - b)
    if (noPartner) await createVeinBaseTrim(targetEmployeeId, books)
    else await createVeinRecordTrim(targetEmployeeId, targetDeviceId, books, pick)
    trimmedNow.value = true
    await Promise.all([loadCandidates(), loadTrims()])
  }
  catch (e) {
    actionError.value = `枚を外せませんでした: ${noPartner ? baseTrimErrorText(e) : messageOf(e)}`
  }
  finally {
    busy.value = false
  }
}

/** 元に戻す。`base` = 基の記録から抜いた本 (相手なし)、そうでなければ端末ごとの記録 (id) */
async function revertTrim(id: string | null): Promise<void> {
  revertBaseConfirm.value = false
  busy.value = true
  actionError.value = null
  try {
    if (id === null) await revertVeinBaseTrim(targetEmployeeId)
    else await revertVeinRecordTrim(id)
    trimmedNow.value = false
    await Promise.all([hasTarget ? loadCandidates() : undefined, loadTrims()])
  }
  catch (e) {
    actionError.value = `元に戻せませんでした: ${id === null ? baseTrimErrorText(e) : messageOf(e)}`
  }
  finally {
    busy.value = false
  }
}

async function exclude(): Promise<void> {
  busy.value = true
  actionError.value = null
  try {
    await createVeinDeviceExclusion(targetEmployeeId, targetDeviceId)
    excludedNow.value = true
    await loadList()
  }
  catch (e) {
    actionError.value = `一時除外できませんでした: ${messageOf(e)}`
  }
  finally {
    busy.value = false
  }
}

async function cancel(row: ApiVeinDeviceExclusion): Promise<void> {
  busy.value = true
  actionError.value = null
  try {
    await deleteVeinDeviceExclusion(row.id)
    await loadList()
  }
  catch (e) {
    actionError.value = `取り消せませんでした: ${messageOf(e)}`
  }
  finally {
    busy.value = false
  }
}

function formatAt(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('ja-JP')
}

// ログイン済みの管理者なら読み込む
watch(
  () => isAuthenticated.value && isAdmin.value,
  (ok) => {
    if (ok) void load()
  },
  { immediate: true },
)

onMounted(() => {
  if (!isAuthenticated.value) {
    // 未ログイン → ログインへ (戻り先にこのページをクエリごと渡す)
    loginWithGoogleRedirect(route.fullPath)
  }
})
</script>

<template>
  <div class="min-h-screen bg-gray-100 p-4">
    <div class="mx-auto w-full max-w-2xl space-y-4">
      <h1 class="text-lg font-bold text-gray-800">{{ noPartner ? '指静脈の記録の本の確認' : '指静脈の登録の重複の対応' }}</h1>

      <div v-if="!isAuthenticated" data-testid="vx-login" class="rounded-2xl bg-white p-6 text-sm text-gray-600 shadow-sm">
        ログイン確認中...
      </div>

      <div v-else-if="!isAdmin" data-testid="vx-not-admin" class="rounded-2xl bg-white p-6 text-sm text-red-600 shadow-sm">
        管理者でログインしてください
      </div>

      <template v-else>
        <section v-if="hasTarget && (candidates || candidatesError || noPartner)" data-testid="vt-trim" class="space-y-3 rounded-2xl bg-white p-6 shadow-sm">
          <h2 class="text-base font-semibold text-gray-700">紛れている枚を外す</h2>
          <p v-if="candidatesError" data-testid="vt-load-error" class="text-sm text-red-600">{{ candidatesError }}</p>
          <p v-if="noPartner && !candidates && !candidatesError" data-testid="vt-none" class="text-sm text-gray-600">
            承認済みの記録が無いか、サーバーがまだ対応していません
          </p>
          <template v-if="candidates">
            <template v-if="noPartner">
              <p data-testid="vt-explain" class="text-sm text-gray-800">
                {{ targetLabel }}の基の記録の枚ごとの点数です。○ は端末の照合と同じ規則で本人の他の枚と合う枚、× は合わない枚、− はまったく似ていない枚です。× と − を外す候補として選んであります
              </p>
              <button
                data-testid="vt-select-mismatch"
                :disabled="busy"
                class="rounded-lg border border-gray-300 px-3 py-1 text-xs text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                @click="selectMismatched"
              >
                合わない枚を選ぶ
              </button>
              <p v-if="reenroll" data-testid="vt-reenroll" class="text-sm font-semibold text-amber-700">
                合わない枚が {{ mismatchCount }} 枚あります。登録し直しをおすすめします (外すのは {{ MAX_TRIM }} 枚までで、自動では選びません)
              </p>
              <p v-else-if="mismatchCount > MAX_TRIM" data-testid="vt-limit" class="text-sm text-amber-700">
                合わない枚が {{ mismatchCount }} 枚あります。外すのは {{ MAX_TRIM }} 枚までです
              </p>
              <p v-if="tooFewBooks" data-testid="vt-too-few" class="text-sm text-amber-700">
                元の枚が {{ candidates.templates.length }} 枚で、残りを {{ MIN_REMAIN }} 枚以上にできないため、画面では外せません。登録し直してください
              </p>
              <p data-testid="vt-note" class="text-xs text-gray-500">
                基の記録から外すので全端末に効きます (最大 {{ MAX_TRIM }} 枚・残り {{ MIN_REMAIN }} 枚以上)。元に戻すか登録し直すと外れます。外し直すときは元の枚の番号で選び直します
              </p>
            </template>
            <p v-else class="text-sm text-gray-800">
              {{ fromLabel }}の指と一致する枚を選んで、この端末 ({{ targetDeviceId }}) の {{ targetLabel }}の記録から抜きます。{{ targetLabel }}は残りの枚で本人確認ができ、次の本人確認で登録し直しを案内します
            </p>
            <p v-if="!noPartner && candidates.partner_source === null" data-testid="vt-no-partner" class="text-sm text-amber-700">
              {{ fromLabel }}の指の記録が無いため、点数は本人の分だけです
            </p>
<p v-if="noPartner && baseTrim" data-testid="vt-active-base" class="flex flex-wrap items-center gap-2 text-sm text-gray-700">
              <span>基の記録から外しています: {{ removedSummary(baseTrim.removed_indexes) }} ({{ formatAt(baseTrim.trimmed_at) }})</span>
              <button
                data-testid="vt-revert-base"
                :disabled="busy"
                class="rounded-lg border border-gray-300 px-3 py-1 text-xs text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                @click="revertBaseConfirm = true"
              >
                外す前の {{ candidates.templates.length }} 枚に戻す
              </button>
            </p>
            <div v-if="revertBaseConfirm" data-testid="vt-revert-confirm" class="space-y-1 rounded border border-amber-300 bg-amber-50 p-2 text-sm">
              <p>{{ targetLabel }}の記録を外す前の {{ candidates.templates.length }} 枚に戻します。全部の端末に次の同期で配られます</p>
              <button data-testid="vt-revert-ok" :disabled="busy" class="mr-2 rounded bg-red-600 px-2 py-0.5 text-white" @click="revertTrim(null)">戻す</button>
              <button data-testid="vt-revert-cancel" class="rounded border border-gray-300 px-2 py-0.5" @click="revertBaseConfirm = false">やめる</button>
            </div>
            <p v-if="candidates.active_trim" data-testid="vt-active" class="flex flex-wrap items-center gap-2 text-sm text-gray-700">
              <span>外しています: {{ candidates.active_trim.removed_indexes.map(bookLabel).join(', ') }} ({{ formatAt(candidates.active_trim.created_at) }})</span>
              <button
                data-testid="vt-revert-active"
                :disabled="busy"
                class="rounded-lg border border-gray-300 px-3 py-1 text-xs text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                @click="revertTrim(candidates.active_trim.id)"
              >
                元に戻す
              </button>
            </p>
            <table class="w-full text-left text-sm">
              <thead class="text-gray-500">
                <tr>
                  <th class="py-1 pr-2 font-medium">外す</th>
                  <th class="py-1 pr-2 font-medium">枚</th>
                  <th class="py-1 pr-2 font-medium">{{ noPartner ? '本人の他の枚との点数 (s0 / s1 / s2)' : '本人の他の枚との点数' }}</th>
                  <th v-if="noPartner" class="py-1 pr-2 font-medium">判定</th>
                  <th v-if="noPartner" class="py-1 font-medium">日報の線</th>
                  <th v-else class="py-1 font-medium">{{ fromLabel }}との点数</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="t in candidates.templates" :key="t.index" data-testid="vt-row" class="border-t border-gray-100">
                  <td class="py-2 pr-2">
                    <span v-if="noPartner && removedNow.includes(t.index)" data-testid="vt-removed" class="text-xs text-gray-400">外し済み</span>
                    <input
                      v-else
                      type="checkbox"
                      data-testid="vt-check"
                      :checked="selected.includes(t.index)"
                      :disabled="checkDisabled(t.index)"
                      @change="toggle(t.index, ($event.target as HTMLInputElement).checked)"
                    >
                  </td>
                  <td class="py-2 pr-2">{{ bookLabel(t.index) }}</td>
                  <td class="py-2 pr-2" data-testid="vt-self">{{ noPartner ? selfScoreText(t.self) : scoreText(t.self) }}</td>
                  <td v-if="noPartner" class="py-2 pr-2" data-testid="vt-mark" :class="selfMark(t.self) === '−' ? 'font-bold text-red-600' : ''">
                    {{ selfMark(t.self) }}<span v-if="t.self?.verified && t.self.rule" class="ml-1 text-xs text-gray-500">規則 {{ t.self.rule }}</span><span v-if="selfMark(t.self) === '−'" class="ml-1 rounded bg-red-100 px-1 text-xs">まったく似ていない</span>
                  </td>
                  <td v-if="noPartner" class="py-2 text-xs text-gray-500" data-testid="vt-strict">{{ strictText(t.self) }}</td>
                  <td v-else class="py-2" data-testid="vt-partner">{{ scoreText(t.partner) }}</td>
                </tr>
              </tbody>
            </table>
            <p v-if="noPartner && removedNow.length > 0 && roomLeft === 0 && maxRemove > 0" data-testid="vt-limit-removed" class="text-sm text-amber-700">既に {{ removedNow.length }} 枚外しています</p>
            <p v-if="selectedAll" data-testid="vt-all" class="text-sm text-amber-700">全部の枚は外せません。残す枚を選んでください</p>
            <button
              data-testid="vt-trim-submit"
              :disabled="busy || loading || selected.length === 0 || selectedAll || tooFewBooks"
              class="rounded-lg bg-red-600 px-4 py-2 text-sm text-white hover:bg-red-700 disabled:opacity-50"
              @click="trim"
            >
              選んだ枚を外す
            </button>
            <p v-if="trimmedNow" data-testid="vt-done" class="text-sm text-green-700">
              <template v-if="noPartner">基の記録から外しました (全端末に効きます)。端末で{{ targetLabel }}の本人確認を試してください。通らなければ元に戻してください</template>
              <template v-else>{{ fromLabel }}にもう一度登録してもらってください。通らなければ別の枚を選ぶか元に戻してください</template>
            </p>
          </template>
        </section>

        <section v-if="hasTarget && !noPartner" data-testid="vx-target" class="space-y-3 rounded-2xl bg-white p-6 shadow-sm">
          <p v-if="candidates" data-testid="vx-fallback" class="text-xs text-gray-500">枚を外しても登録できないときは、この端末で一時除外できます</p>
          <p class="text-sm text-gray-800">
            {{ fromLabel }}の登録が {{ targetLabel }}の登録と一致しました。この端末 ({{ targetDeviceId }}) で {{ targetLabel }}を一時除外しますか
          </p>
          <p v-if="excludedNow" data-testid="vx-done" class="text-sm text-green-700">
            一時除外しました。{{ targetLabel }}がこの端末で本人確認をすると、指静脈の登録し直しを案内します
          </p>
          <p v-else-if="alreadyExcluded" data-testid="vx-already" class="text-sm text-gray-600">
            {{ targetLabel }}はこの端末ですでに一時除外中です
          </p>
          <button
            v-else
            data-testid="vx-exclude"
            :disabled="busy || loading"
            class="rounded-lg bg-red-600 px-4 py-2 text-sm text-white hover:bg-red-700 disabled:opacity-50"
            @click="exclude"
          >
            一時除外する
          </button>
        </section>

        <p v-if="actionError" data-testid="vx-action-error" class="text-sm text-red-600">{{ actionError }}</p>

        <section class="rounded-2xl bg-white p-6 shadow-sm">
          <h2 class="mb-3 text-base font-semibold text-gray-700">一時除外中</h2>
          <p v-if="loading" class="text-sm text-gray-500">読み込み中...</p>
          <p v-else-if="loadError" data-testid="vx-load-error" class="text-sm text-red-600">{{ loadError }}</p>
          <p v-else-if="exclusions.length === 0" data-testid="vx-empty" class="text-sm text-gray-500">一時除外中の人はいません</p>
          <table v-else class="w-full text-left text-sm">
            <thead class="text-gray-500">
              <tr>
                <th class="py-1 pr-2 font-medium">氏名</th>
                <th class="py-1 pr-2 font-medium">端末</th>
                <th class="py-1 pr-2 font-medium">日時</th>
                <th class="py-1" />
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in exclusions" :key="row.id" data-testid="vx-row" class="border-t border-gray-100">
                <td class="py-2 pr-2">{{ row.name || '-' }}</td>
                <td class="break-all py-2 pr-2 font-mono text-xs">{{ row.device_id }}</td>
                <td class="py-2 pr-2">{{ formatAt(row.excluded_at) }}</td>
                <td class="py-2 text-right">
                  <button
                    data-testid="vx-cancel"
                    :disabled="busy"
                    class="rounded-lg border border-gray-300 px-3 py-1 text-xs text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                    @click="cancel(row)"
                  >
                    取り消す
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </section>

        <section class="rounded-2xl bg-white p-6 shadow-sm">
          <h2 class="mb-3 text-base font-semibold text-gray-700">枚を外している記録</h2>
          <p v-if="trimsError" data-testid="vt-list-error" class="text-sm text-red-600">{{ trimsError }}</p>
          <p v-else-if="trims.length === 0" data-testid="vt-empty" class="text-sm text-gray-500">枚を外している記録はありません</p>
          <table v-else class="w-full text-left text-sm">
            <thead class="text-gray-500">
              <tr>
                <th class="py-1 pr-2 font-medium">氏名</th>
                <th class="py-1 pr-2 font-medium">端末</th>
                <th class="py-1 pr-2 font-medium">外した枚</th>
                <th class="py-1 pr-2 font-medium">日時</th>
                <th class="py-1" />
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in trims" :key="row.id" data-testid="vt-list-row" class="border-t border-gray-100">
                <td class="py-2 pr-2">{{ row.name || '-' }}</td>
                <td class="break-all py-2 pr-2 font-mono text-xs">{{ row.device_id }}</td>
                <td class="py-2 pr-2">{{ row.removed_indexes.map(bookLabel).join(', ') }}</td>
                <td class="py-2 pr-2">{{ formatAt(row.created_at) }}</td>
                <td class="py-2 text-right">
                  <button
                    data-testid="vt-list-revert"
                    :disabled="busy"
                    class="rounded-lg border border-gray-300 px-3 py-1 text-xs text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                    @click="revertTrim(row.id)"
                  >
                    元に戻す
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </section>
      </template>
    </div>
  </div>
</template>
