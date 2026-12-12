<script setup lang="ts">
/**
 * 指静脈の診断 (旧「個体値の計測」。Refs ippoan/alc-app-s3#352 #390)。どの画面のハンバーガーからも開く
 * (運行者・血圧測定台・運行管理者の席・点呼受付・システム管理・汎用管理)。
 *
 * 乗務員を選び、同じ指を何度か置いてもらって、1 回ごとに照合が外れる理由 (撮れ方の明るさ・モジュールの判定と動作記録・
 * サーバーの本人の記録の各枚との点数・上位 10 人) と、端末の癖 (位置のずれ・点数・明るさの平均と散らばり) を出す。
 * 選んだ人の 24 時間以内の登録の失敗も並べる。手順は `useVeinDeviceProfile`、計算は `utils/vein-device-profile.ts`。
 * 照合の結果で画面は進まず、登録の記録にも触らない。「結果を送信」を押したときだけ、結果と撮影をサーバーに 1 日送る
 * (原因の確かめに使う。自動では送らない)。送った後は「記録の弱い 1 枚を調べる」で、どの回とも合わない記録の 1 枚を
 * 送った回のよく合う 1 回で置き換える提案を出し、「置き換える」を押したときだけ新しい世代を作る (Refs ippoan/alc-app-s3#390)
 */
import type { ApiEmployee } from '~/types'
import { getEmployees, getPendingVeinModuleTemplates, type RequestTokenScope } from '~/utils/api'
import { loadVeinModuleEntries, type VeinModuleEntry } from '~/utils/vein-db'
import { formatVeinStat, type VeinProfileShot } from '~/utils/vein-device-profile'
import { VEIN_PROFILE_DEFAULT_COUNT, VEIN_PROFILE_NO_APPROVED, useVeinDeviceProfile } from '~/composables/useVeinDeviceProfile'

const props = withDefaults(defineProps<{
  /** 乗務員の一覧と認証ログを送る鍵 (運行管理者の席 = `manager-device`、測定台 = `bp-station`) */
  scope?: RequestTokenScope
}>(), { scope: 'default' })
const emit = defineEmits<{ close: [] }>()

const veinSerial = useVeinSerial()
onMounted(() => veinSerial.connect())

const measure = useVeinDeviceProfile({ port: veinSerial, modulePort: veinSerial, scope: props.scope, appVersion: useRuntimeConfig().public.appVersion as string | undefined })
onUnmounted(() => measure.stop())
// 読み取りの間は「機体を使用中」と申告する — 指静脈端末のファームの更新をその間は始めない (Refs ippoan/alc-app#813)
useKioskScreen().declareDeviceBusy(measure.busy)

const entries = ref<VeinModuleEntry[]>([])
const names = ref(new Map<string, string>())
/** モジュールに入っていない乗務員 (サーバーに記録があれば計れる。モジュールの判定は「別の人」か「不一致」になる) */
const others = ref<ApiEmployee[]>([])
const employeeId = ref('')
/** 承認待ちの乗務員 (サーバーに承認済みの記録が無く、サーバーでは比べられない) */
const pendingIds = ref(new Set<string>())
const count = ref(VEIN_PROFILE_DEFAULT_COUNT)
/** 乗務員の一覧が読めなかった (端末の登録・ログインが無い画面) */
const employeesError = ref(false)

// 選んだ人の登録の失敗を読む (計り終えたときは手順の側が読み直す)
watch(employeeId, id => measure.loadTrails(id))

onMounted(async () => {
  // 承認待ちの人も出す (計測はサーバーの本人の記録と比べるだけで、承認は関係しない)
  entries.value = (await loadVeinModuleEntries()).sort((a, b) => a.moduleId - b.moduleId)
  try {
    const emps: ApiEmployee[] = await getEmployees(props.scope)
    names.value = new Map(emps.map(e => [e.id, e.name]))
    const inModule = new Set(entries.value.map(e => e.employeeId))
    others.value = emps.filter(e => !inModule.has(e.id)).sort((a, b) => a.name.localeCompare(b.name, 'ja'))
  }
  catch {
    // 名前が引けなくても ID で選べる。未ログインの画面 (汎用管理) では一覧そのものが読めない
    employeesError.value = true
  }
  try {
    pendingIds.value = new Set((await getPendingVeinModuleTemplates(props.scope)).map(p => p.employee_id))
  }
  catch {
    // 承認待ちが引けなくても計れる (計った回に理由が出る)
  }
})

/** 選んだ人の記録が承認待ち、または計った回にサーバーが「承認済みの記録が無い」と返した */
const noApprovedWarning = computed(() =>
  (employeeId.value !== '' && pendingIds.value.has(employeeId.value))
  || measure.shots.value.some(s => s.error === VEIN_PROFILE_NO_APPROVED),
)

function nameOf(entry: VeinModuleEntry): string {
  const name = names.value.get(entry.employeeId) ?? `(名前不明 ${entry.employeeId.slice(0, 8)})`
  return entry.approved ? name : `${name} (承認待ち)`
}

const disabledReason = computed<string | null>(() => {
  if (!veinSerial.isSupported) return 'この端末は WebSerial に対応していません'
  if (!veinSerial.isConnected.value) return 'Vein Station (指静脈読み取り端末) が接続されていません'
  return null
})
const canStart = computed(() => !measure.busy.value && disabledReason.value === null && employeeId.value !== '' && count.value >= 1)

function start() {
  void measure.run(employeeId.value, Math.min(30, Math.max(1, Math.round(count.value))))
}

const guideText = computed(() => {
  if (measure.guide.value === 'place') return '指を置いてください'
  if (measure.guide.value === 'again') return 'もう一度置いてください'
  if (measure.guide.value === 'release') return '指を離して、もう一度置いてください'
  return null
})

const MODULE_LABEL = { self: '本人', other: '別の人', none: '不一致' } as const
const p = computed(() => measure.profile.value)

/** 上位 10 人・登録の失敗の相手の出し方: 氏名 + 社員 ID の頭 8 文字 */
function who(id: string): string {
  return `${names.value.get(id) ?? '(名前不明)'} ${id.slice(0, 8)}`
}
const dash = (v: number | string | null | undefined) => v ?? '—'
const scoresText = (s: readonly number[] | null | undefined) => s ? s.join('/') : '—'

function moduleText(s: VeinProfileShot): string {
  const m = s.moduleJudgment
  if (!m) return '—'
  return [
    `${MODULE_LABEL[s.module]}${m.id !== null ? ` (枠 ${m.id})` : ''}`,
    `点数 ${dash(m.score)}`,
    `閾値 ${scoresText(m.thresholds)}`,
    `経路 ${dash(m.via)}`,
    `FV ${dash(m.fvSlot)} FP ${dash(m.fpSlot)}`,
  ].join('　')
}

/** `VEIN MATCHLOG` の読めた部分 (点数を付けた相手・検索の結果・覚えの位置) */
function matchLogText(s: VeinProfileShot): string[] {
  const l = s.matchLog
  if (!l) return ['動作記録なし']
  return [
    ...l.rows.map(r => `${r.mode ?? ''}→${r.rule}:${r.id} 点数 ${r.score} (閾値 ${r.thresholds.join('/')})`),
    l.search ? (l.search.ok ? `検索 OK FV=${l.search.fv} FP=${l.search.fp}` : '検索 FAIL') : '',
    l.users.length > 0 ? `USER ${l.users.join(', ')}` : '',
    l.studyIndex !== null ? `覚え NO:${l.studyIndex}` : '',
  ].filter(x => x !== '')
}

function capText(s: VeinProfileShot): string {
  const c = s.cap
  if (!c) return '—'
  return `記録用 ${dash(c.recordGray)} (${c.recordTries} 回)　照合用 ${dash(c.matchGray)} (${c.matchTries} 回)${c.lineW ? '　線の途切れ' : ''}`
}

const REASON_LABEL: Record<string, string> = {
  not_enough: '揃った枚数が足りない',
  others_unavailable: '他の人と比べられなかった',
  collision: '他の人と似ている',
}
const VERDICT_LABEL: Record<string, string> = { ok: '良', self: '自分の他の枚と合わない', other: '他の人と似ている' }
const trailTime = (ms: number) => new Date(ms).toLocaleString('ja-JP')

/** 1 回以上置いた後・計測中でも送信中でもないときだけ送れる */
const canSend = computed(() => measure.shots.value.length > 0 && !measure.busy.value && !measure.sending.value)
const sentTime = (ms: number) => new Date(ms).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })

/** 置き換えを調べられるのは送れた後だけ */
const canCheckReplace = computed(() => measure.sentAt.value !== null && !measure.busy.value && !measure.replaceChecking.value && !measure.replacing.value)
const REPLACE_REASON_LABEL: Record<string, string> = {
  no_improvement: '置き換えても良くなりません',
  too_few_shots: '撮れた回が少なすぎます',
  no_fitting_shot: '入れられる撮影がありません (どの回も他の枚と合いきっていません)。登録し直してください',
  no_outlier: '外れている枚はありません。置き換えでは良くなりません',
}
/** 外れる枚が無いときは、いちばん合わない枚も他と大差ないので強調しない */
const weakIsOutlier = computed(() => measure.replaceReason.value !== 'no_outlier')
const replaceReasonText = computed(() => {
  const reason = measure.replaceReason.value
  const weak = measure.replaceWeak.value
  if (reason === 'no_outlier' && weak) return `外れている枚はありません (いちばん合わない ${weak.index + 1} 枚目も他の枚と大差ありません)。置き換えでは良くなりません`
  return REPLACE_REASON_LABEL[String(reason)]
})
const passText = (x: boolean) => x ? '○' : '×'

function confirmReplace(): void {
  if (!window.confirm('記録を置き換えて新しい版を作ります。古い版は履歴から戻せます')) return
  void measure.replace()
}
</script>

<template>
  <div class="space-y-4" data-testid="vein-profile">
    <div class="flex items-center justify-between">
      <h2 class="text-lg font-bold text-gray-800">指静脈の診断</h2>
      <!-- 閉じ方が分かりにくいと言われたので、見出しの右端に大きい枠付きのボタン (Refs ippoan/alc-app-s3#390) -->
      <button
        class="min-h-[48px] px-5 rounded-lg border border-gray-300 bg-white text-gray-800 text-lg font-bold active:bg-gray-100"
        data-testid="vein-profile-close"
        @click="emit('close')"
      >
        × 閉じる
      </button>
    </div>
    <p class="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      本人が分かっている人に、この端末で同じ指を何度か置いてもらいます。1 回ごとに、撮れ方・モジュールの判定・サーバーの
      本人の記録との点数・近い人の上位 10 人を出し、照合や登録が外れる理由を確かめます。照合の結果で画面は進まず、
      登録の記録も変えません。「結果を送信」を押したときだけ、結果と撮った指をサーバーに 1 日だけ送ります
    </p>
    <p v-if="disabledReason" class="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800" data-testid="vein-profile-disabled">
      {{ disabledReason }}
    </p>

    <div class="grid grid-cols-3 gap-3 items-end">
      <label class="col-span-2 text-sm text-gray-700">
        乗務員
        <select v-model="employeeId" class="mt-1 w-full rounded-md border border-gray-300 px-2 py-2" :disabled="measure.busy.value" data-testid="vein-profile-employee">
          <option value="" disabled>選んでください</option>
          <optgroup v-if="entries.length > 0" label="この端末のモジュールにいる人">
            <option v-for="e in entries" :key="e.employeeId" :value="e.employeeId">{{ e.moduleId }}: {{ nameOf(e) }}</option>
          </optgroup>
          <optgroup v-if="others.length > 0" label="モジュールにいない人">
            <option v-for="e in others" :key="e.id" :value="e.id">{{ e.name }}</option>
          </optgroup>
        </select>
      </label>
      <label class="text-sm text-gray-700">
        回数
        <input v-model.number="count" type="number" min="1" max="30" class="mt-1 w-full rounded-md border border-gray-300 px-2 py-2" :disabled="measure.busy.value" data-testid="vein-profile-count">
      </label>
    </div>
    <p v-if="employeesError" class="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900" data-testid="vein-profile-employees-error">
      乗務員の一覧を読めません。この端末の登録 (ログイン) が要ります
    </p>
    <p v-if="noApprovedWarning" class="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800" data-testid="vein-profile-pending-warning">
      この人の指静脈の記録は承認待ちです (どこかの端末で登録し直した直後など)。サーバーに比べる相手が無いので、
      サーバーの判定・点数・位置のずれは出ません (モジュールの判定だけ出ます)。承認してから計ってください
    </p>
    <p v-if="entries.length === 0" class="text-sm text-gray-500" data-testid="vein-profile-empty">
      この端末のモジュールに乗務員がいません (モジュールにいない人も選べます。指静脈を登録した人ならサーバーで判定されます)
    </p>

    <div class="grid grid-cols-2 gap-3">
      <button class="px-4 py-3 rounded-md text-sm font-medium bg-blue-600 text-white disabled:opacity-40" :disabled="!canStart" data-testid="vein-profile-start" @click="start">計測を始める</button>
      <button class="px-4 py-3 rounded-md text-sm font-medium border border-gray-300 text-gray-700 disabled:opacity-40" :disabled="!measure.busy.value" data-testid="vein-profile-stop" @click="measure.stop()">この回で止める</button>
    </div>

    <div
      class="rounded-xl border bg-white flex items-center justify-center text-center min-h-24 px-4"
      :class="guideText ? 'border-blue-400' : 'border-gray-200'"
      data-testid="vein-profile-guide"
    >
      <span v-if="guideText" class="text-2xl font-bold text-blue-700">{{ guideText }}</span>
      <span v-else-if="measure.busy.value" class="text-lg text-gray-600">処理中…</span>
      <span v-else class="text-lg text-gray-400">待機中</span>
    </div>
    <p v-if="measure.error.value" class="text-sm text-red-700">{{ measure.error.value }}</p>

    <div class="flex items-center gap-3" data-testid="vein-profile-send-row">
      <button class="px-4 py-2 rounded-md text-sm font-medium bg-emerald-600 text-white disabled:opacity-40" :disabled="!canSend" data-testid="vein-profile-send" @click="measure.send()">結果を送信</button>
      <span v-if="measure.sending.value" class="text-sm text-gray-600" data-testid="vein-profile-send-status">送信中…</span>
      <span v-else-if="measure.sendError.value" class="text-sm text-red-700" data-testid="vein-profile-send-status">送信できませんでした ({{ measure.sendError.value }})</span>
      <span v-else-if="measure.sentAt.value !== null" class="text-sm text-emerald-700" data-testid="vein-profile-send-status">{{ sentTime(measure.sentAt.value) }} 送信しました</span>
    </div>

    <section v-if="measure.sentAt.value !== null" class="rounded-lg border bg-white p-3 text-sm space-y-2" data-testid="vein-profile-replace">
      <button class="px-4 py-2 rounded-md text-sm font-medium border border-blue-600 text-blue-700 disabled:opacity-40" :disabled="!canCheckReplace" data-testid="vein-profile-replace-check" @click="measure.checkReplace()">記録の弱い 1 枚を調べる</button>
      <p v-if="measure.replaceChecking.value" class="text-gray-600" data-testid="vein-profile-replace-status">調べています…</p>
      <p v-if="measure.replaceError.value" class="text-red-700" data-testid="vein-profile-replace-error">できませんでした ({{ measure.replaceError.value }})</p>
      <template v-if="measure.replaceWeak.value">
        <p data-testid="vein-profile-replace-weak">
          記録の {{ measure.replaceWeak.value.index + 1 }} 枚目がいちばん合いません (合格 {{ measure.replaceWeak.value.stats.passes }} 回・中央値 {{ dash(measure.replaceWeak.value.stats.coarse_median) }})
        </p>
        <table class="w-full text-xs text-left border-collapse" data-testid="vein-profile-replace-entries">
          <thead>
            <tr class="border-b text-gray-600">
              <th class="pr-2">枚</th><th class="pr-2">合格の回数</th><th>coarse の中央値</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="e in measure.replaceWeak.value.entries" :key="e.index" class="border-b"
              :class="weakIsOutlier && e.index === measure.replaceWeak.value.index ? 'bg-amber-100 font-bold text-amber-900' : ''"
              :data-weak="weakIsOutlier && e.index === measure.replaceWeak.value.index ? 'true' : undefined"
            >
              <td class="pr-2">{{ e.index + 1 }}</td>
              <td class="pr-2">{{ e.passes }}</td>
              <td>{{ dash(e.coarse_median) }}</td>
            </tr>
          </tbody>
        </table>
      </template>
      <p v-if="measure.replaceReason.value" class="text-gray-700" data-testid="vein-profile-replace-reason">{{ replaceReasonText }}</p>
      <template v-if="measure.proposal.value">
        <p data-testid="vein-profile-replace-proposal">
          <template v-if="!measure.replaceWeak.value">記録の {{ measure.proposal.value.weak_index + 1 }} 枚目がどの回ともあまり合いません (合格 {{ measure.proposal.value.weak_stats.passes }} 回・coarse 中央値 {{ dash(measure.proposal.value.weak_stats.coarse_median) }})。</template>
          {{ measure.proposal.value.pick_shot_n }} 回目の撮影で置き換えると、合格 {{ measure.proposal.value.before.passes }}/{{ measure.proposal.value.before.total }} → {{ measure.proposal.value.after.passes }}/{{ measure.proposal.value.after.total }} になります
        </p>
        <table class="w-full text-xs text-left border-collapse" data-testid="vein-profile-replace-table">
          <thead>
            <tr class="border-b text-gray-600">
              <th class="pr-2">回</th><th class="pr-2">今の合格</th><th class="pr-2">置き換え後の合格</th><th class="pr-2">今の粗</th><th>置き換え後の粗</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in measure.proposal.value.per_shot" :key="r.n" class="border-b">
              <td class="pr-2">{{ r.n }}</td>
              <td class="pr-2">{{ passText(r.before_pass) }}</td>
              <td class="pr-2">{{ passText(r.after_pass) }}</td>
              <td class="pr-2">{{ dash(r.before_coarse) }}</td>
              <td>{{ dash(r.after_coarse) }}</td>
            </tr>
          </tbody>
        </table>
        <button class="px-4 py-2 rounded-md text-sm font-medium bg-blue-600 text-white disabled:opacity-40" :disabled="measure.replacing.value || measure.busy.value" data-testid="vein-profile-replace-run" @click="confirmReplace">置き換える</button>
      </template>
      <p v-if="measure.replacing.value" class="text-gray-600" data-testid="vein-profile-replace-status">置き換えています…</p>
      <template v-if="measure.replaceResult.value">
        <p v-if="measure.replaceResult.value.generation_state === 'pending'" class="text-emerald-700" data-testid="vein-profile-replace-result">新しい記録を作りました (承認待ち。管理者の承認の後に使われます)</p>
        <p v-else-if="measure.replaceWritten.value" class="text-emerald-700" data-testid="vein-profile-replace-result">新しい記録を作りました (承認済み・この端末に書きました)</p>
        <p v-else class="text-emerald-700" data-testid="vein-profile-replace-result">新しい記録を作りました (承認済み)</p>
        <p v-if="measure.replaceWriteError.value" class="text-red-700" data-testid="vein-profile-replace-write-error">この端末のモジュールに書けませんでした ({{ measure.replaceWriteError.value }})。次の同期で書かれます</p>
      </template>
    </section>

    <section v-if="p.shots > 0" class="rounded-lg border bg-white p-4 text-sm space-y-1" data-testid="vein-profile-summary">
      <h3 class="font-bold text-gray-800">この端末の個体値 ({{ p.shots }} 回)</h3>
      <p>モジュールが本人と判定: {{ p.moduleSelf }} / {{ p.shots }}　サーバーが本人と判定: {{ p.serverMatch }} / {{ p.shots }}</p>
      <p>位置のずれ dx: {{ formatVeinStat(p.dx) }}　dy: {{ formatVeinStat(p.dy) }}　重なり (‰): {{ formatVeinStat(p.overlap, 0) }}</p>
      <p>点数 s0: {{ formatVeinStat(p.s0) }}　s1: {{ formatVeinStat(p.s1) }}　s2: {{ formatVeinStat(p.s2) }}</p>
      <p>明るさ 記録用: {{ formatVeinStat(p.recordGray) }}　照合用: {{ formatVeinStat(p.matchGray) }}</p>
    </section>

    <div v-if="measure.shots.value.length > 0" class="overflow-x-auto">
      <table class="w-full text-xs text-left border-collapse" data-testid="vein-profile-table">
        <thead>
          <tr class="border-b text-gray-600">
            <th class="py-1 pr-2">回</th><th class="pr-2">モジュール</th><th class="pr-2">サーバー</th><th class="pr-2">点数</th>
            <th class="pr-2">規則</th><th class="pr-2">dx</th><th class="pr-2">dy</th><th class="pr-2">重なり</th><th class="pr-2">明るさ</th><th>メモ</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="s in measure.shots.value" :key="s.n" class="border-b">
            <td class="py-1 pr-2">{{ s.n }}</td>
            <td class="pr-2">{{ MODULE_LABEL[s.module] }}</td>
            <td class="pr-2">{{ s.server ?? '—' }}</td>
            <td class="pr-2">{{ s.scores ? s.scores.join('/') : '—' }}</td>
            <td class="pr-2">{{ s.rule ?? '—' }}</td>
            <td class="pr-2">{{ s.dx ?? '—' }}</td>
            <td class="pr-2">{{ s.dy ?? '—' }}</td>
            <td class="pr-2">{{ s.overlap ?? '—' }}</td>
            <td class="pr-2">{{ s.cap ? `${s.cap.recordGray ?? '—'}/${s.cap.matchGray ?? '—'}` : '—' }}</td>
            <td class="text-red-700">{{ s.error ?? (s.cap?.lineW ? '線の途切れ' : '') }}</td>
          </tr>
        </tbody>
      </table>
    </div>

    <section v-for="s in measure.shots.value" :key="`d${s.n}`" class="rounded-lg border bg-white p-3 text-xs space-y-2" :data-testid="`vein-profile-detail-${s.n}`">
      <h3 class="font-bold text-gray-800 text-sm">{{ s.n }} 回目の詳細</h3>
      <p><span class="text-gray-500">撮れ方:</span> {{ capText(s) }}</p>
      <p><span class="text-gray-500">モジュール:</span> {{ moduleText(s) }}</p>
      <p data-testid="vein-profile-matchlog"><span class="text-gray-500">動作記録:</span> {{ matchLogText(s).join(' ／ ') }}</p>
      <p>
        <span class="text-gray-500">サーバー:</span>
        本人と{{ s.server === 'match' ? '一致' : s.server === 'nomatch' ? '不一致' : '—' }}　点数 {{ scoresText(s.scores) }}　粗 {{ dash(s.coarse) }}　規則 {{ dash(s.rule) }}
      </p>
      <table v-if="s.entries && s.entries.length > 0" class="w-full text-left border-collapse" data-testid="vein-profile-entries">
        <caption class="text-left text-gray-500">本人の記録の 1 枚ずつ</caption>
        <thead>
          <tr class="border-b text-gray-600">
            <th class="pr-2">枚</th><th class="pr-2">点数</th><th class="pr-2">粗</th><th class="pr-2">規則</th><th class="pr-2">照合</th><th class="pr-2">合格</th>
            <th class="pr-2">dx</th><th class="pr-2">dy</th><th>重なり</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="e in s.entries" :key="e.index" class="border-b" :class="e.pass ? 'text-green-800' : ''">
            <td class="pr-2">{{ e.index + 1 }}</td>
            <td class="pr-2">{{ scoresText(e.scores) }}</td>
            <td class="pr-2">{{ dash(e.coarse) }}</td>
            <td class="pr-2">{{ dash(e.rule) }}</td>
            <td class="pr-2">{{ e.verified ? '○' : '×' }}</td>
            <td class="pr-2">{{ e.pass ? '○' : '×' }}</td>
            <td class="pr-2">{{ dash(e.shift?.dx) }}</td>
            <td class="pr-2">{{ dash(e.shift?.dy) }}</td>
            <td>{{ dash(e.shift?.overlap) }}</td>
          </tr>
        </tbody>
      </table>
      <template v-if="s.top10">
        <p class="text-gray-500">上位 10 人 (判定 {{ s.top10.result }}{{ s.top10.error ? ` / ${s.top10.error}` : '' }})</p>
        <table v-if="s.top10.candidates.length > 0" class="w-full text-left border-collapse" data-testid="vein-profile-top10">
          <thead>
            <tr class="border-b text-gray-600">
              <th class="pr-2">順位</th><th class="pr-2">乗務員</th><th class="pr-2">点数</th><th class="pr-2">粗</th><th class="pr-2">規則</th><th>一致</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="c in s.top10.candidates"
              :key="c.rank"
              class="border-b"
              :class="c.is_self ? 'bg-amber-100 font-bold' : ''"
              :data-self="c.is_self ? 'true' : undefined"
            >
              <td class="pr-2">{{ c.rank }}</td>
              <td class="pr-2">{{ who(c.employee_id) }}{{ c.is_self ? ' (本人)' : '' }}</td>
              <td class="pr-2">{{ scoresText(c.scores) }}</td>
              <td class="pr-2">{{ dash(c.coarse) }}</td>
              <td class="pr-2">{{ dash(c.rule) }}</td>
              <td>{{ c.matched ? '○' : '×' }}</td>
            </tr>
          </tbody>
        </table>
      </template>
    </section>

    <section v-if="employeeId !== ''" class="rounded-lg border bg-white p-3 text-xs space-y-2" data-testid="vein-profile-trails">
      <h3 class="font-bold text-gray-800 text-sm">登録の失敗 (24 時間以内)</h3>
      <p v-if="measure.trailsError.value" class="text-amber-800" data-testid="vein-profile-trails-error">
        登録の失敗の履歴を読めません ({{ measure.trailsError.value }})
      </p>
      <p v-else-if="measure.trailsLoading.value" class="text-gray-500">読み込み中…</p>
      <p v-else-if="measure.trails.value.length === 0" class="text-gray-500" data-testid="vein-profile-trails-empty">24 時間以内の登録の失敗はありません</p>
      <table v-else class="w-full text-left border-collapse" data-testid="vein-profile-trails-table">
        <thead>
          <tr class="border-b text-gray-600">
            <th class="pr-2">日時</th><th class="pr-2">理由</th><th class="pr-2">撮影</th><th class="pr-2">残った</th>
            <th class="pr-2">1 枚ごと</th><th class="pr-2">他人に近かった枚</th><th class="pr-2">撮影の保存</th><th>番号</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="t in measure.trails.value" :key="`${t.run_id}-${t.created_at_ms}`" class="border-b align-top">
            <td class="pr-2 whitespace-nowrap">{{ trailTime(t.created_at_ms) }}</td>
            <td class="pr-2">{{ REASON_LABEL[t.reason ?? ''] ?? dash(t.reason) }}</td>
            <td class="pr-2">{{ dash(t.shots) }}</td>
            <td class="pr-2">{{ dash(t.kept) }}</td>
            <td class="pr-2">
              <div v-for="r in t.shot_results" :key="r.n">
                {{ r.n }}: {{ VERDICT_LABEL[r.verdict] ?? r.verdict }}<template v-if="r.rival"> ({{ who(r.rival.employee_id) }} {{ scoresText(r.rival.scores) }})</template>
              </div>
            </td>
            <td class="pr-2">
              <div v-for="(x, i) in t.near" :key="i">{{ x.shot }} 枚目: {{ who(x.employee_id) }} {{ scoresText(x.scores) }}</div>
            </td>
            <td class="pr-2">{{ t.has_shot_images ? '有り' : '無し' }}</td>
            <td>{{ t.run_id ? t.run_id.slice(0, 8) : '—' }}</td>
          </tr>
        </tbody>
      </table>
    </section>
  </div>
</template>
