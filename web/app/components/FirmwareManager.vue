<script setup lang="ts">
import type { FirmwareDevice } from '~/utils/api'
import { listFirmwareDevices, renameDevice, updateFirmware } from '~/utils/api'
import { runPageReload, runPageUpdate } from '~/utils/page-update'
import { KIOSK_OP_MIN_VERSION, KIOSK_PAGE_RELOAD_OP, KIOSK_PAGE_UPDATE_OP, kioskAppVersion, kioskVersionAtLeast } from '~/utils/kiosk-remote'
import { fetchAdminLatestFirmwareVersions, hasFirmwareUpdate } from '~/utils/firmware-updates'
import { shortDeviceId } from '~/utils/short-device-id'
import { veinDeviceLabel } from '~/utils/vein-device-label'
import { LEGACY_CHROME_MAX } from '~/utils/legacy-browser'

/** 一覧を引き直す間隔 */
const LIST_INTERVAL_MS = 10_000
/** 最新の版 (配布ページの manifest) を引き直す間隔 */
const LATEST_INTERVAL_MS = 5 * 60_000
/** この時間より古い報告の端末は「応答なし」 */
const STALE_MS = 10 * 60_000
/** 更新の結果の 1 行を消すまでの時間 */
const NOTICE_MS = 10_000
/** 合図を出してからこの時間までは、待機中の行を「合図待ち」と出す */
const REQUEST_WAIT_MS = 15 * 60_000

const devices = ref<FirmwareDevice[]>([])
const listError = ref('')
/** flavor → 最新の版。取れなかった flavor は key ごと無い */
const latest = ref<Record<string, string>>({})
const notice = ref('')
/** 「更新する」を呼んでいる最中の device_id */
const busy = ref<Set<string>>(new Set())
/** 画面の「現在時刻」。応答なしの判定用に、一覧を引くたびに進める */
const now = ref(Date.now())
/** この画面で合図を送った時刻 (device_id → ms)。次の読み込みで recorder の値が届くまでを埋める */
const requestedHere = ref<Record<string, number>>({})
/** まとめて更新している最中か */
const bulkBusy = ref(false)

let listTimer: ReturnType<typeof setInterval> | undefined
let latestTimer: ReturnType<typeof setInterval> | undefined
let noticeTimer: ReturnType<typeof setTimeout> | undefined
let listing = false

async function loadList() {
  if (listing) return
  listing = true
  try {
    devices.value = (await listFirmwareDevices()).devices
    listError.value = ''
  } catch (e) {
    listError.value = e instanceof Error ? e.message : '一覧を取得できませんでした'
  } finally {
    now.value = Date.now()
    listing = false
  }
}

async function loadLatest() {
  latest.value = await fetchAdminLatestFirmwareVersions()
}

onMounted(() => {
  loadList()
  loadLatest()
  listTimer = setInterval(loadList, LIST_INTERVAL_MS)
  latestTimer = setInterval(loadLatest, LATEST_INTERVAL_MS)
})
onUnmounted(() => {
  if (listTimer) clearInterval(listTimer)
  if (latestTimer) clearInterval(latestTimer)
  if (noticeTimer) clearTimeout(noticeTimer)
})

function showNotice(text: string) {
  notice.value = text
  if (noticeTimer) clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => { notice.value = '' }, NOTICE_MS)
}

const { keyLabelOf } = useDeviceNames()

/** 名前を変えている行の device_id (一度に 1 行だけ)。無ければ null */
const editingId = ref<string | null>(null)
/** 入力中の新しい名前 */
const editLabel = ref('')
/** 保存を送っている最中か (二重送信しない) */
const renaming = ref(false)
/** 名前の変更に失敗した行とその文言 (行の下に出す) */
const renameError = ref<{ deviceId: string, text: string } | null>(null)

function startRename(d: FirmwareDevice) {
  if (renaming.value) return
  editingId.value = d.device_id
  // 今の名前を入れておく (鍵のラベルに付く「(失効)」は名前ではないので外す)
  editLabel.value = d.label ?? keyLabelOf(d.device_id)?.replace(/ \(失効\)$/, '') ?? ''
  renameError.value = null
}

function cancelRename() {
  if (renaming.value) return
  editingId.value = null
  renameError.value = null
}

function renameErrorText(e: unknown): string {
  const err = e as Error & { status?: number }
  if (err.status === 409 && err.message.includes('duplicate_label')) return '同じ名前の端末があります'
  if (err.status === 409 && err.message.includes('revoked')) return '失効した端末は変えられません'
  if (err.status === 403 && err.message.includes('dev_token_write_forbidden')) return '確認用のログインでは名前を変えられません'
  return '名前を変えられませんでした'
}

async function saveRename(d: FirmwareDevice) {
  const label = editLabel.value.trim()
  if (renaming.value || editingId.value !== d.device_id || !label) return
  renaming.value = true
  renameError.value = null
  try {
    await renameDevice(d.device_id, label)
    editingId.value = null
    // 鍵のラベルは名前の表、登録簿のラベルは一覧の label に載るので両方引き直す
    await Promise.all([loadDeviceNames(true), loadList()])
  } catch (e) {
    renameError.value = { deviceId: d.device_id, text: renameErrorText(e) }
  } finally {
    renaming.value = false
  }
}

/**
 * 登録簿のラベル。無ければ、指静脈端末など鍵の id (`alarm-<指紋>`) の行は機体の鍵のラベル
 * (失効は「(失効)」付き)、それも無ければ `Vein Station <指紋 8 字>`。どれでもなければ id
 * (`timecard` は全部、それ以外は先頭 8 字)。id 全体は行の title に出す (見分け用)
 */
function deviceName(d: FirmwareDevice): string {
  if (d.label) return d.label
  if (d.device_id.startsWith('alarm-')) return veinDeviceLabel(d.device_id, keyLabelOf(d.device_id))
  return d.kind === 'timecard' ? d.device_id : d.device_id.slice(0, 8)
}

/** 表示の順: 名前 (数字は数として) → 同じ名前なら device_id。devices そのものは並べ替えない */
const sortedDevices = computed(() =>
  [...devices.value].sort((a, b) =>
    deviceName(a).localeCompare(deviceName(b), 'ja', { numeric: true })
    || a.device_id.localeCompare(b.device_id)))

function latestOf(d: FirmwareDevice): string | undefined {
  return d.flavor ? latest.value[d.flavor] : undefined
}

function isStale(d: FirmwareDevice): boolean {
  return now.value - d.reported_at_ms >= STALE_MS
}

function isUpdating(d: FirmwareDevice): boolean {
  return ['downloading', 'writing', 'rebooting', 'confirming'].includes(d.phase)
}

const PHASE_LABELS: Record<string, string> = {
  downloading: '取得中',
  writing: '書き込み中',
  rebooting: '再起動中',
  confirming: '確かめ中',
}

const SKIP_REASONS: Record<string, string> = {
  up_to_date: '最新です',
  busy: '使用中でした',
  unsupported: '対象外の機種です',
  reflash_needed: '配布ページからの書き直しが必要です',
  flavor_mismatch: '対象外の種類です',
}

/** 結果 (done / failed / skipped) の文言。今の状態と「前回」の行で共用 */
function outcomeLabel(phase: string, reason?: string): string {
  switch (phase) {
    case 'done': return '更新しました'
    case 'failed': return reason ? `失敗 (${reason})` : '失敗'
    default: return `更新しませんでした: ${(reason && SKIP_REASONS[reason]) ?? reason ?? '理由なし'}`
  }
}

/** 合図を出した時刻 (recorder の値とこの画面で押した時刻の新しい方)。無ければ 0 */
function requestedAt(d: FirmwareDevice): number {
  return Math.max(d.requested_at_ms ?? 0, requestedHere.value[d.device_id] ?? 0)
}

/** 待機中で、前回の結果より後に合図が出ていて、15 分以内か (キオスクが待機画面になるのを待っている) */
function isWaiting(d: FirmwareDevice): boolean {
  const at = requestedAt(d)
  return d.phase === 'idle' && at > (d.last_outcome?.at_ms ?? 0) && now.value - at < REQUEST_WAIT_MS
}

function statusLabel(d: FirmwareDevice): string {
  if (isStale(d)) return '応答なし'
  if (d.phase === 'idle') return isWaiting(d) ? '合図待ち (キオスクが待機画面になると始まります)' : '待機中'
  if (isUpdating(d)) return d.pct === undefined ? PHASE_LABELS[d.phase]! : `${PHASE_LABELS[d.phase]} ${d.pct}%`
  return outcomeLabel(d.phase, d.reason)
}

/** 状態の下に出す前回の結果。今の状態そのものが結果のときは出さない */
function lastOutcomeLabel(d: FirmwareDevice): string | null {
  const o = d.last_outcome
  if (!o || ['done', 'failed', 'skipped'].includes(d.phase)) return null
  return `前回: ${outcomeLabel(o.phase, o.reason)} — ${formatTime(o.at_ms)}`
}

function canUpdate(d: FirmwareDevice): boolean {
  return !isStale(d) && !isUpdating(d) && hasFirmwareUpdate(d, latest.value)
}

function formatTime(ms: number): string {
  return new Date(ms).toLocaleString('ja-JP', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

async function update(d: FirmwareDevice) {
  // disabled の属性だけに頼らない (属性を外して click されても送らない)
  if (!canUpdate(d) || busy.value.has(d.device_id)) return
  if (!confirm(`${deviceName(d)} を ${latestOf(d)} に更新します。よろしいですか?`)) return
  busy.value = new Set(busy.value).add(d.device_id)
  try {
    const { sent } = await updateFirmware(d.device_id)
    if (sent > 0) markRequested(d.device_id)
    // `sent` は購読の接続の数でキオスクの台数ではないので、数は画面に出さない
    showNotice(sent === 0
      ? '開いているキオスクがありません。キオスクの画面を開いてから、もう一度押してください。'
      : '合図を送りました。キオスクが待機画面のときに更新が始まります。')
  } catch (e) {
    const err = e as Error & { status?: number }
    showNotice(err.status === 403 && err.message.includes('dev_token_write_forbidden')
      ? '確認用のログインでは更新できません。'
      : err.message)
  } finally {
    const next = new Set(busy.value)
    next.delete(d.device_id)
    busy.value = next
  }
}

/** この管理画面の版。端末の画面の版がこれと同じなら「画面を更新」は押せない */
const ownAppVersion = kioskAppVersion()

/** 行ごとの「画面を更新」の表示 (device_id → 表示) */
const pageUpdates = ref<Record<string, { running: boolean, message: string }>>({})

/** 端末の画面の版の表示 (staging の commit SHA は頭 7 字)。報告に無ければ「不明」 */
function pageVersionText(d: FirmwareDevice): string {
  const v = d.app_version
  if (!v) return '不明'
  return /^[0-9a-f]{40}$/.test(v) ? v.slice(0, 7) : v
}

/** 「画面を更新」を押せる行か: 応答のある Vein Station で、命令を知っている画面の版で、この画面の版と違う */
function canPageUpdate(d: FirmwareDevice): boolean {
  return d.kind === 'timecard'
    && !isStale(d)
    && kioskVersionAtLeast(d.app_version, KIOSK_OP_MIN_VERSION[KIOSK_PAGE_UPDATE_OP])
    && d.app_version !== ownAppVersion
    && !pageUpdates.value[d.device_id]?.running
}

/** 1 台の端末の画面を新しい版へ読み込み直させる (端末が空いていて新しい版が届いているときだけ端末が応じる) */
async function pageUpdate(d: FirmwareDevice) {
  // disabled の属性だけに頼らない
  if (!canPageUpdate(d)) return
  pageUpdates.value = { ...pageUpdates.value, [d.device_id]: { running: true, message: '端末に問い合わせています…' } }
  const message = await runPageUpdate(d.device_id, (m) => {
    pageUpdates.value = { ...pageUpdates.value, [d.device_id]: { running: true, message: m } }
  })
  pageUpdates.value = { ...pageUpdates.value, [d.device_id]: { running: false, message } }
}

/** 「強制で開き直す」を押せる行か: 応答のある Vein Station で、命令を知っている画面の版 (版が同じでも押せる。F5 の代わり) */
function canPageReload(d: FirmwareDevice): boolean {
  return d.kind === 'timecard'
    && !isStale(d)
    && kioskVersionAtLeast(d.app_version, KIOSK_OP_MIN_VERSION[KIOSK_PAGE_RELOAD_OP])
    && !pageUpdates.value[d.device_id]?.running
}

/** 1 台の端末の画面を F5 と同じく開き直させる (入力途中でも。点呼・測定・通話の途中は端末が断る) */
async function pageReload(d: FirmwareDevice) {
  if (!canPageReload(d)) return
  if (!confirm(`${deviceName(d)} の画面を強制で開き直します。入力途中の内容は消えます。よろしいですか?`)) return
  pageUpdates.value = { ...pageUpdates.value, [d.device_id]: { running: true, message: '端末に問い合わせています…' } }
  const message = await runPageReload(d.device_id)
  pageUpdates.value = { ...pageUpdates.value, [d.device_id]: { running: false, message } }
}

/** 画面のまとめて更新の対象: 「画面を更新」を押せる行 (応答のある・命令を知っている・この画面と違う版・問い合わせ中でない) */
const pageTargets = computed(() => sortedDevices.value.filter(canPageUpdate))
/** 画面をまとめて更新している最中か */
const bulkPageBusy = ref(false)

/**
 * Vein Station の画面をまとめて新しい版へ読み込み直させる。1 台ずつの「画面を更新」を同時に走らせるだけ
 * (結果は各行に出る。使用中の端末は「使用中でした」と返して読み込み直さない)
 */
async function pageUpdateAll() {
  const targets = pageTargets.value
  if (bulkPageBusy.value || targets.length === 0) return
  if (!confirm(`次の Vein Station ${targets.length} 台の画面を新しい版に読み込み直します。よろしいですか?\n${targets.map(deviceName).join('\n')}`)) return
  bulkPageBusy.value = true
  // pageUpdate は失敗も行の文言にして返すので、ここで例外は来ない
  await Promise.all(targets.map(pageUpdate))
  bulkPageBusy.value = false
  showNotice(`${targets.length} 台の画面の更新が終わりました。結果は各行の「画面」の欄に出ています`)
}

function markRequested(deviceId: string) {
  requestedHere.value = { ...requestedHere.value, [deviceId]: Date.now() }
}

/** まとめて更新の対象: 指静脈端末で、更新できる行 (応答なし・更新中・最新・送っている最中は除く) */
const veinTargets = computed(() =>
  sortedDevices.value.filter(d => d.kind === 'timecard' && canUpdate(d) && !busy.value.has(d.device_id)))

/**
 * Vein Station をまとめて更新する。1 台ずつ updateFirmware(device_id) を順に呼ぶだけ
 * (実行は各キオスクが空いたとき)。**device_id 無しの合図は出さない** — recorder は全キオスクへ出すため
 */
async function updateAllVein() {
  const targets = veinTargets.value
  if (bulkBusy.value || targets.length === 0) return
  const names = targets.map(deviceName)
  if (!confirm(`次の Vein Station ${targets.length} 台を最新の版に更新します。よろしいですか?\n${names.join('\n')}`)) return
  bulkBusy.value = true
  const failed: string[] = []
  for (const d of targets) {
    busy.value = new Set(busy.value).add(d.device_id)
    try {
      // sent: 0 は開いているキオスクが無く、誰にも届いていない
      if ((await updateFirmware(d.device_id)).sent > 0) markRequested(d.device_id)
      else failed.push(deviceName(d))
    } catch {
      failed.push(deviceName(d))
    } finally {
      const next = new Set(busy.value)
      next.delete(d.device_id)
      busy.value = next
    }
  }
  bulkBusy.value = false
  const sentCount = targets.length - failed.length
  showNotice(`${sentCount} 台に合図を送りました${failed.length ? ` (失敗 ${failed.length} 台: ${failed.join('、')})` : ''}`)
}
</script>

<template>
  <div class="space-y-4">
    <h2 class="text-lg font-bold text-gray-800">端末のファーム</h2>

    <p v-if="listError" class="text-sm text-red-600" data-testid="firmware-list-error">{{ listError }}</p>
    <p v-if="notice" class="text-sm text-blue-700" data-testid="firmware-notice">{{ notice }}</p>

    <div class="flex justify-end gap-2">
      <button
        type="button"
        class="px-3 py-1 text-sm text-blue-700 border border-blue-300 rounded hover:bg-blue-50 transition-colors disabled:opacity-50"
        data-testid="firmware-page-update-all"
        :disabled="bulkPageBusy || pageTargets.length === 0"
        @click="pageUpdateAll"
      >
        画面をまとめて更新 ({{ pageTargets.length }} 台)
      </button>
      <button
        type="button"
        class="px-3 py-1 text-sm bg-blue-600 text-white rounded hover:bg-blue-700 transition-colors disabled:opacity-50"
        data-testid="firmware-update-all-vein"
        :disabled="bulkBusy || veinTargets.length === 0"
        @click="updateAllVein"
      >
        Vein Station をまとめて更新 ({{ veinTargets.length }} 台)
      </button>
    </div>

    <p v-if="devices.length === 0" class="text-center py-8 text-gray-400" data-testid="firmware-empty">
      報告している端末がありません。キオスクに CoreS3 / 指静脈端末を USB で繋ぎ、キオスクの画面を開いたままにしてください。
    </p>

    <div v-else class="overflow-x-auto border rounded-lg">
      <table class="w-full text-sm">
        <thead>
          <tr class="bg-gray-100 text-gray-600 text-xs">
            <th class="px-3 py-2 text-left whitespace-nowrap">端末</th>
            <th class="px-3 py-2 text-left whitespace-nowrap">種類</th>
            <th class="px-3 py-2 text-left whitespace-nowrap">現在の版</th>
            <th class="px-3 py-2 text-left whitespace-nowrap">最新の版</th>
            <th class="px-3 py-2 text-left whitespace-nowrap">画面</th>
            <th class="px-3 py-2 text-left whitespace-nowrap">状態</th>
            <th class="px-3 py-2 text-left whitespace-nowrap">最終報告</th>
            <th class="px-3 py-2 text-center whitespace-nowrap">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="d in sortedDevices" :key="d.device_id" class="border-t" data-testid="firmware-row">
            <td class="px-3 py-2 whitespace-nowrap" data-col="name" :title="d.device_id">
              <form
                v-if="editingId === d.device_id"
                class="flex items-center gap-1"
                data-testid="firmware-rename-form"
                @submit.prevent="saveRename(d)"
              >
                <input
                  v-model="editLabel"
                  class="px-2 py-1 border rounded text-sm w-40"
                  data-testid="firmware-rename-input"
                  maxlength="64"
                  :disabled="renaming"
                >
                <button
                  type="submit"
                  class="px-2 py-1 text-xs bg-blue-600 text-white rounded disabled:opacity-50"
                  data-testid="firmware-rename-save"
                  :disabled="renaming || !editLabel.trim()"
                >
                  保存
                </button>
                <button
                  type="button"
                  class="px-2 py-1 text-xs border rounded disabled:opacity-50"
                  data-testid="firmware-rename-cancel"
                  :disabled="renaming"
                  @click="cancelRename"
                >
                  やめる
                </button>
              </form>
              <span v-else class="inline-flex items-center gap-2">
                <span data-testid="firmware-name">{{ deviceName(d) }}</span>
                <button
                  type="button"
                  class="px-2 py-0.5 text-xs text-blue-700 border border-blue-300 rounded hover:bg-blue-50 disabled:opacity-50"
                  data-testid="firmware-rename"
                  :disabled="renaming"
                  @click="startRename(d)"
                >
                  名前を変える
                </button>
              </span>
              <p class="text-xs text-gray-500 font-mono mt-0.5" data-testid="firmware-device-id" :title="d.device_id">
                {{ shortDeviceId(d.device_id) }}
              </p>
              <p v-if="renameError?.deviceId === d.device_id" class="text-xs text-red-600 mt-1" data-testid="firmware-rename-error">
                {{ renameError.text }}
              </p>
            </td>
            <td class="px-3 py-2 whitespace-nowrap" data-col="kind">{{ d.kind }} / {{ d.flavor ?? '-' }}</td>
            <td class="px-3 py-2 whitespace-nowrap" data-col="version">{{ d.version ?? '不明 (古い版)' }}</td>
            <td class="px-3 py-2 whitespace-nowrap" data-col="latest">{{ latestOf(d) ?? '-' }}</td>
            <td class="px-3 py-2 whitespace-nowrap" data-col="page">
              <template v-if="d.kind === 'timecard'">
                <span data-testid="firmware-page-version">{{ pageVersionText(d) }}</span>
                <button
                  type="button"
                  class="ml-2 px-2 py-0.5 text-xs text-blue-700 border border-blue-300 rounded hover:bg-blue-50 disabled:opacity-50"
                  data-testid="firmware-page-update"
                  :disabled="!canPageUpdate(d)"
                  @click="pageUpdate(d)"
                >
                  画面を更新
                </button>
                <button
                  type="button"
                  class="ml-1 px-2 py-0.5 text-xs text-red-700 border border-red-300 rounded hover:bg-red-50 disabled:opacity-50"
                  data-testid="firmware-page-reload"
                  :disabled="!canPageReload(d)"
                  @click="pageReload(d)"
                >
                  強制で開き直す
                </button>
                <p v-if="pageUpdates[d.device_id]" class="text-xs text-gray-600 mt-0.5" data-testid="firmware-page-update-message">
                  {{ pageUpdates[d.device_id]!.message }}
                </p>
              </template>
              <template v-else>-</template>
              <!-- その端末を開いているブラウザの Chrome の版。Win7 の席 (109 以下) は拠点カメラなどが動かないので目立たせる (Refs ippoan/alc-app#1062) -->
              <p
                v-if="d.chrome_version"
                class="text-xs mt-0.5"
                :class="d.chrome_version <= LEGACY_CHROME_MAX ? 'text-red-600 font-semibold' : 'text-gray-500'"
                data-testid="firmware-chrome-version"
              >
                Chrome {{ d.chrome_version }}
              </p>
            </td>
            <td class="px-3 py-2 whitespace-nowrap" data-col="status">
              <span data-testid="firmware-status">{{ statusLabel(d) }}</span>
              <p v-if="lastOutcomeLabel(d)" class="text-xs text-gray-500 mt-0.5" data-testid="firmware-last-outcome">
                {{ lastOutcomeLabel(d) }}
              </p>
            </td>
            <td class="px-3 py-2 whitespace-nowrap text-xs" data-col="reported">{{ formatTime(d.reported_at_ms) }}</td>
            <td class="px-3 py-2 text-center">
              <button
                class="px-3 py-1 text-sm bg-blue-600 text-white rounded hover:bg-blue-700 transition-colors disabled:opacity-50"
                data-testid="firmware-update"
                :disabled="!canUpdate(d) || busy.has(d.device_id)"
                @click="update(d)"
              >
                更新する
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="text-xs text-gray-500 space-y-1">
      <p>更新は、その端末を USB で繋いでいるキオスクの画面が開いているときだけ始まります。点呼や測定の途中では始まらず、待機画面に戻ったときに始まります。</p>
      <p>更新中 (1〜2 分) は、キオスクの画面に「端末を更新しています」と表示され、操作できません。</p>
      <p>「画面を更新」は、キオスクの画面を新しい版に読み込み直します。点呼や測定の途中では読み込み直さず「使用中でした」と出ます。運行管理者の画面など、更新に対応していない画面を開いているときは「この画面では更新できません」と出ます。</p>
      <p>「画面をまとめて更新」は、「画面を更新」を押せる Vein Station すべてに同時に送ります。結果は各行に出ます。</p>
    </div>
  </div>
</template>
