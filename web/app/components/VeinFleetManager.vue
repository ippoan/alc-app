<script setup lang="ts">
import type { VeinFleetDevice, VeinStudyCheckReply } from '~/utils/api'
import { getEmployees, getVeinModuleTemplates, getVeinStudyCheck, listVeinFleet, requestVeinFleet, requestVeinRelearnReset, requestVeinStudyCheck, requestVeinStudyPrune } from '~/utils/api'
import type { VeinFleetEntry } from '~/utils/api'
import { sameVeinDevice, veinDeviceLabel } from '~/utils/vein-device-label'
import { appVersionText } from '~/utils/vein-device-matrix'
import { fleetGenerationView } from '~/utils/vein-generations'
import { KIOSK_OP_MIN_VERSION, KIOSK_RELEARN_RESET_OP, KIOSK_STUDY_CHECK_OP, KIOSK_STUDY_PRUNE_OP, kioskVersionAtLeast } from '~/utils/kiosk-remote'

/**
 * 全端末の指静脈の一覧 (Refs ippoan/alc-app#436)。各キオスクのモジュールの ID ↔ 乗務員の対応表を並べる。
 *
 * 開いたとき (と「最新を取る」) に、購読中の全キオスクへ WebSocket で合図を出す。キオスクが報告すると
 * 「更新した」の合図が WebSocket で届くので、そのたびに一覧を引き直す。合図に中身は載らない
 * (一覧は `GET /api/vein-fleet`)。生体データ (記録の中身) は扱わない
 *
 * 行ごとの「覚えを確かめる」(Refs ippoan/alc-app#813) は、その端末 1 台へ枠の覚えを読ませ、覚えの各件が
 * 持ち主の指か・他の誰に合うかだけを出す。**記録の中身・点数は出さない。枠は書き換えない**
 *
 * 端末ごとの「全部の枠の覚えを確かめる」は、その端末の枠を 1 つずつ順に確かめる (前の枠の返事が出てから次。
 * 同時に送らない)。確かめた行の「覚えを消す」は、持ち主の記録で同じ枠を書き直させて覚えを 0 に戻し、
 * 続けて確かめ直す (`vein_relearn_reset`。対応表の持ち主・番号は変えない)
 *
 * 確かめた行の「合わない覚えを消す」と、端末ごとの「全部の枠の合わない覚えを消す」は、覚えのうち持ち主の指でない件
 * (持ち主に合格しない・他の人とも合う) だけを消し、確かめに通った件は残す (`vein_study_prune`。照合の後の手入れと同じ処理)。
 * 全部の枠は 1 つずつ順に送る (前の枠の返事が出てから次)
 *
 * 端末の見出しに、端末が報告した画面の版を出す。命令を知らない古い画面は命令を黙って捨てる (60 秒待って
 * 「返事がありません」になる) ので、版が足りない端末 (版が無い = 報告に載らない古い画面も含む) では
 * ボタンを押させない (Refs ippoan/alc-app#813)
 */

/** モジュールの ID の数 (10〜100) */
const CAPACITY = 91

/** 登録した端末の名前 (機体の鍵のラベル)。引けなければ短い表記 */
const { keyLabelOf } = useDeviceNames()
const devices = ref<VeinFleetDevice[]>([])

/**
 * 端末の絞り込み。選んだ端末は URL の `device=<端末 ID>` に入れる (読み込み直し・リンクで同じ絞り込みで開く)。
 * `alarm-…` (ハイフン形) と `alarm:…` (コロン形) は同じ端末として扱う。名前の文字列でも絞れる
 */
const route = useRoute()
const queryDevice = route.query.device
const selectedDevice = ref<string>((Array.isArray(queryDevice) ? queryDevice[0] : queryDevice) ?? '')
const filterText = ref('')

watch(selectedDevice, (id) => {
  const url = new URL(window.location.href)
  if (id) url.searchParams.set('device', id)
  else url.searchParams.delete('device')
  window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`)
})
const names = ref(new Map<string, string>())
const listError = ref('')
/** 乗務員の名前が引けなかった (画面に出して「もう一度」を出す) */
const namesError = ref(false)
const notice = ref('')

/** 覚えの確かめの返事を見に行く間隔と回数 (2 秒おきに最大 60 秒) */
const STUDY_POLL_MS = 2_000
const STUDY_POLL_MAX = 30

/** 「全部の枠」で端末が使用中だったときに待ってからやり直すまでの時間 (1 回だけ) */
const BUSY_RETRY_MS = 5_000

/** 行ごとの覚えの確かめの表示 (key は `端末:枠`) */
interface StudyView {
  running: boolean
  message?: string
  learned?: number
  items?: string[]
  /** 端末が返した理由 (`device_busy` 等)。やり直しと集計に使う */
  error?: string
  /** 覚えのうち他の人と合う件の数 */
  others?: number
  /** 覚えのうち持ち主の指でない件 (持ち主に合格しない・他の人とも合う) の数 */
  bad?: number
}
const studies = ref<Record<string, StudyView>>({})

/** 行ごとの「覚えを消す」の表示 (key は `端末:枠`) */
interface ResetView {
  running: boolean
  message: string
  ok?: boolean
  /** 合わない覚えを消したとき、消した件の数 */
  removed?: number
}
const resets = ref<Record<string, ResetView>>({})

/** 端末ごとの「全部の枠の覚えを確かめる」の表示 (key は端末の id) */
interface BulkView {
  running: boolean
  /** 進み具合 (`3 / 12 枠目を確かめています…`) か、終わったら集計 */
  message: string
}
const bulks = ref<Record<string, BulkView>>({})
/** 本の確認 (まとめて抜く) の一覧を開いている端末 (Refs ippoan/alc-app#745) */
const trimOpen = ref<Record<string, boolean>>({})

/** 端末の承認済みの乗務員 (重複は 1 人にまとめる) */
function approvedPeople(d: VeinFleetDevice): { employeeId: string, name: string }[] {
  return [...new Set(d.entries.filter(e => e.approved).map(e => e.employee_id))].map(id => ({ employeeId: id, name: nameOf(id) }))
}

/** 端末が返す理由 → 画面の文言 */
const STUDY_ERROR_TEXT: Record<string, string> = {
  study_unsupported: 'この端末のファームは覚えを読めません (更新してください)',
  device_busy: '端末が使用中です。少し待ってからもう一度',
  no_owner: 'この枠には持ち主がいません',
}

/** 覚えを消すで端末が返す理由 → 画面の文言 */
const RESET_ERROR_TEXT: Record<string, string> = {
  device_busy: '端末が使用中です。少し待ってからもう一度',
  no_owner: 'この枠には持ち主がいません',
  no_record: 'この人の承認済みの記録をサーバーから取れませんでした',
}

/** 端末の命令の返事 */
type DevicePayload = NonNullable<VeinStudyCheckReply['payload']>

/** 覚えを確かめられる画面の版か */
function canStudy(d: VeinFleetDevice): boolean {
  return kioskVersionAtLeast(d.app_version, KIOSK_OP_MIN_VERSION[KIOSK_STUDY_CHECK_OP])
}

/** 覚えを消す・全部の枠の覚えを確かめるが使える画面の版か */
function canRelearn(d: VeinFleetDevice): boolean {
  return kioskVersionAtLeast(d.app_version, KIOSK_OP_MIN_VERSION[KIOSK_RELEARN_RESET_OP])
}

/** 合わない覚えを消すが使える画面の版か */
function canPrune(d: VeinFleetDevice): boolean {
  return kioskVersionAtLeast(d.app_version, KIOSK_OP_MIN_VERSION[KIOSK_STUDY_PRUNE_OP])
}

/** 端末が自分宛ての命令を受けなかった (`not_accepted`) ときの文言 */
function notAcceptedText(payload: DevicePayload): string {
  return `この端末は受けませんでした (画面 ${payload.app_version ?? '不明'})`
}

function studyKey(d: VeinFleetDevice, e: VeinFleetEntry): string {
  return `${d.device_id}:${e.module_id}`
}

/** 端末の返事を画面の表示に直す (記録の中身・点数は持っていない) */
function studyView(payload: DevicePayload): StudyView {
  if (payload.error === 'not_accepted') return { running: false, message: notAcceptedText(payload), error: 'not_accepted' }
  if (payload.ok === false) return { running: false, message: `端末で読めませんでした (${payload.error ?? '理由不明'})`, error: 'failed' }
  const r = payload.result
  if (r?.error === 'study_failed') return { running: false, message: `覚えを読めませんでした (${r.reason ?? '理由不明'})。もう一度試してください`, error: r.error }
  if (r?.error) return { running: false, message: STUDY_ERROR_TEXT[r.error] ?? `端末で読めませんでした (${r.error})`, error: r.error }
  const entries = r?.entries ?? []
  const items = entries.map((x) => {
    const others = x.others.map(nameOf).join('、')
    if (x.owner_pass) return others ? `持ち主の指 (他の人とも合う: ${others})` : '持ち主の指'
    return others ? `他の人と合う: ${others}` : 'どちらとも合わない'
  })
  return {
    running: false,
    learned: r?.learned ?? items.length,
    items,
    others: entries.filter(x => x.others.length > 0).length,
    bad: entries.filter(x => !x.owner_pass || x.others.length > 0).length,
  }
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

/** 命令の返事を 2 秒おきに最大 60 秒待つ。返事が来なければ null */
async function awaitCommand(commandId: string): Promise<DevicePayload | null> {
  for (let i = 0; i < STUDY_POLL_MAX; i++) {
    await sleep(STUDY_POLL_MS)
    const reply = await getVeinStudyCheck(commandId)
    if (!reply.pending && reply.payload?.done) return reply.payload
  }
  return null
}

const NO_REPLY = '端末から返事がありません (画面が開いていない可能性)'

/** 1 つの枠の覚えを確かめて行に出す。出した表示を返す (やり直し・集計に使う) */
async function checkStudy(d: VeinFleetDevice, e: VeinFleetEntry): Promise<StudyView> {
  const key = studyKey(d, e)
  studies.value[key] = { running: true, message: '端末に問い合わせています…' }
  let view: StudyView
  try {
    const { id } = await requestVeinStudyCheck(d.device_id, e.module_id)
    const payload = await awaitCommand(id)
    view = payload ? studyView(payload) : { running: false, message: NO_REPLY, error: 'no_reply' }
  }
  catch (err) {
    view = { running: false, message: err instanceof Error ? err.message : '問い合わせに失敗しました', error: 'failed' }
  }
  studies.value[key] = view
  return view
}

/**
 * 端末の枠を 1 つずつ順に確かめる (前の枠の返事が出てから次。同時に送らない)。端末が使用中なら
 * {@link BUSY_RETRY_MS} 待って 1 回だけやり直し、だめならその枠はエラーのまま次へ。終わったら集計を出す
 */
async function checkAllStudies(d: VeinFleetDevice): Promise<void> {
  const rows = sortedEntries(d)
  let learnedSlots = 0
  let othersSlots = 0
  let failedSlots = 0
  for (const [i, e] of rows.entries()) {
    bulks.value[d.device_id] = { running: true, message: `${i + 1} / ${rows.length} 枠目を確かめています…` }
    let view = await checkStudy(d, e)
    if (view.error === 'device_busy') {
      await sleep(BUSY_RETRY_MS)
      view = await checkStudy(d, e)
    }
    if (view.error) failedSlots += 1
    else if (view.learned) learnedSlots += 1
    if (view.others) othersSlots += 1
  }
  const failed = failedSlots ? `・確かめられなかった枠 ${failedSlots}` : ''
  bulks.value[d.device_id] = {
    running: false,
    message: `覚えのある枠 ${learnedSlots} / ${rows.length}・他の人の指が入っている枠 ${othersSlots}${failed}`,
  }
}

/** 確かめた結果が出ていて、覚えを消せる行か */
function canReset(d: VeinFleetDevice, e: VeinFleetEntry): boolean {
  const view = studies.value[studyKey(d, e)]
  return !!view && !view.running && view.learned !== undefined && !resets.value[studyKey(d, e)]?.running
}

/** 端末の返事を「覚えを消す」の表示に直す */
function resetView(payload: DevicePayload): ResetView {
  if (payload.error === 'not_accepted') return { running: false, message: notAcceptedText(payload) }
  if (payload.ok === false) return { running: false, message: `端末で書き直せませんでした (${payload.error ?? '理由不明'})` }
  const r = payload.result
  if (r?.rewritten) return { running: false, ok: true, message: '覚えを消しました' }
  const reason = r?.error ?? '理由不明'
  return { running: false, message: RESET_ERROR_TEXT[reason] ?? `端末で書き直せませんでした (${reason})` }
}

/** 枠の覚えを消す (持ち主の記録で同じ枠を書き直す)。確かめてから送り、消せたら確かめ直して 0 件を見せる */
async function resetStudy(d: VeinFleetDevice, e: VeinFleetEntry): Promise<void> {
  if (!confirm(`この枠の覚えを消して、${nameOf(e.employee_id)} さんの記録で書き直します。よろしいですか？`)) return
  const key = studyKey(d, e)
  resets.value[key] = { running: true, message: '覚えを消しています…' }
  let view: ResetView
  try {
    const { id } = await requestVeinRelearnReset(d.device_id, e.module_id)
    const payload = await awaitCommand(id)
    view = payload ? resetView(payload) : { running: false, message: NO_REPLY }
  }
  catch (err) {
    view = { running: false, message: err instanceof Error ? err.message : '覚えを消せませんでした' }
  }
  resets.value[key] = view
  if (view.ok) await checkStudy(d, e)
}

/** 確かめた結果に持ち主の指でない件があり、合わない覚えを消せる行か */
function canPruneRow(d: VeinFleetDevice, e: VeinFleetEntry): boolean {
  return canReset(d, e) && (studies.value[studyKey(d, e)]?.bad ?? 0) > 0
}

/** 端末の返事を「合わない覚えを消す」の表示に直す */
function pruneView(payload: DevicePayload): ResetView {
  if (payload.error === 'not_accepted') return { running: false, message: notAcceptedText(payload) }
  if (payload.ok === false) return { running: false, message: `端末で書き直せませんでした (${payload.error ?? '理由不明'})` }
  const r = payload.result
  if (r?.kind === 'clean') return { running: false, ok: true, message: '消す覚えはありませんでした' }
  if (r?.kind === 'rewrote') {
    const removed = r.bad ?? 0
    if (r.wrote === 'relearn') return { running: false, ok: true, removed, message: `合わない覚え ${removed} 件を消しました (残せる件が無いので覚えは 0 件)` }
    return { running: false, ok: true, removed, message: `合わない覚え ${removed} 件を消しました (残した覚え ${r.kept ?? 0} 件)` }
  }
  if (r?.kind === 'skip') return { running: false, message: `覚えを読めませんでした (${r.reason ?? '理由不明'})` }
  const reason = r?.error ?? r?.reason ?? '理由不明'
  return { running: false, message: RESET_ERROR_TEXT[reason] ?? `端末で書き直せませんでした (${reason})` }
}

/** 1 つの枠の合わない覚えを消して行に出す。出した表示を返す (やり直し・集計に使う) */
async function pruneStudy(d: VeinFleetDevice, e: VeinFleetEntry): Promise<ResetView & { busy?: boolean }> {
  const key = studyKey(d, e)
  resets.value[key] = { running: true, message: '合わない覚えを消しています…' }
  let view: ResetView & { busy?: boolean }
  try {
    const { id } = await requestVeinStudyPrune(d.device_id, e.module_id)
    const payload = await awaitCommand(id)
    view = payload ? { ...pruneView(payload), busy: payload.result?.error === 'device_busy' } : { running: false, message: NO_REPLY }
  }
  catch (err) {
    view = { running: false, message: err instanceof Error ? err.message : '合わない覚えを消せませんでした' }
  }
  resets.value[key] = view
  return view
}

/** 行の「合わない覚えを消す」。消したら確かめ直して残った覚えを見せる */
async function pruneRow(d: VeinFleetDevice, e: VeinFleetEntry): Promise<void> {
  if (!confirm(`この枠の覚えのうち、${nameOf(e.employee_id)} さんの指でない件を消します。よろしいですか？`)) return
  const view = await pruneStudy(d, e)
  if (view.ok) await checkStudy(d, e)
}

/**
 * 端末の枠を 1 つずつ順に、合わない覚えを消す (前の枠の返事が出てから次。同時に送らない)。端末が使用中なら
 * {@link BUSY_RETRY_MS} 待って 1 回だけやり直す。終わったら集計を出す
 */
async function pruneAllStudies(d: VeinFleetDevice): Promise<void> {
  if (!confirm('この端末の全部の枠で、覚えのうち持ち主の指でない件を消します。よろしいですか？')) return
  const rows = sortedEntries(d)
  let prunedSlots = 0
  let removed = 0
  let failedSlots = 0
  for (const [i, e] of rows.entries()) {
    bulks.value[d.device_id] = { running: true, message: `${i + 1} / ${rows.length} 枠目の合わない覚えを消しています…` }
    let view = await pruneStudy(d, e)
    if (view.busy) {
      await sleep(BUSY_RETRY_MS)
      view = await pruneStudy(d, e)
    }
    if (!view.ok) failedSlots += 1
    if (view.removed) {
      prunedSlots += 1
      removed += view.removed
    }
  }
  const failed = failedSlots ? `・消せなかった枠 ${failedSlots}` : ''
  bulks.value[d.device_id] = {
    running: false,
    message: `合わない覚えを消した枠 ${prunedSlots} / ${rows.length} (消した覚え ${removed} 件)${failed}`,
  }
}

async function loadList() {
  try {
    devices.value = (await listVeinFleet()).devices
    listError.value = ''
  }
  catch (e) {
    listError.value = e instanceof Error ? e.message : '一覧を取得できませんでした'
  }
}

/** 乗務員 → いま全体の最新として配っている世代の番号 (枠の世代と比べる)。取れなければ空 (世代は出すが比べない) */
const servingGenerations = ref(new Map<string, number>())

async function loadServing() {
  try {
    const { templates } = await getVeinModuleTemplates('admin')
    servingGenerations.value = new Map(templates.flatMap(t => (t.generation === undefined ? [] : [[t.employee_id, t.generation] as const])))
  }
  catch {
    servingGenerations.value = new Map()
  }
}

function generationOf(e: VeinFleetEntry) {
  return fleetGenerationView(e, servingGenerations.value.get(e.employee_id))
}

async function requestLatest() {
  void loadServing()
  try {
    const { sent } = await requestVeinFleet()
    notice.value = sent === 0
      ? 'いま繋がっている端末がありません (前回の報告を出しています)'
      // `sent` は購読の接続の本数で、端末の台数ではない (1 台のキオスクが画面ごとに 2〜3 本張る。
      // 閉じたタブの接続もしばらく残る) ので、台数として出さない
      : `問い合わせました (接続 ${sent} 本)。返事が来た端末から下に出ます`
  }
  catch (e) {
    notice.value = e instanceof Error ? e.message : '問い合わせに失敗しました'
  }
}

const { accessToken } = useAuth()
const fleetWatch = useTimecardWatch({
  getToken: () => accessToken.value,
  onVeinListUpdated: () => { void loadList() },
})

/**
 * 乗務員の名前を引く。名前が引けなくても ID と対応は出す。失敗は画面に出し「もう一度」で引き直せる
 * (氏名はログに出さない)
 */
async function loadNames() {
  try {
    names.value = new Map((await getEmployees()).map(e => [e.id, e.name]))
    namesError.value = false
  }
  catch (e) {
    namesError.value = true
    console.warn('[vein-fleet] 名前の取得に失敗', String(e))
  }
}

// 直接開く (読み込み直す) と、ログインの token は cookie から後で入る。token が入る前に引くと無認証の
// 経路に落ちて全員「名前不明」になるので、token が入ってから引く (Refs ippoan/alc-app#813)
watch(accessToken, (t) => {
  if (t && names.value.size === 0) void loadNames()
}, { immediate: true })

onMounted(async () => {
  void fleetWatch.connect()
  await loadList()
  await requestLatest()
})

/**
 * 見出しの端末の名前。登録簿のラベル → 機体の鍵のラベル (`alarm-` / `alarm:` のどちらの形でも引く。
 * 「登録した端末」の欄と同じ出し方) → どちらも無ければ短い表記 (`Vein Station <指紋 8 字>` / id の先頭 8 字)
 */
function deviceName(d: VeinFleetDevice): string {
  return d.label || veinDeviceLabel(d.device_id, keyLabelOf(d.device_id))
}

/** 絞り込んだ端末 (選んだ端末と、名前の文字列の両方に合うもの) */
const shownDevices = computed(() => {
  const text = filterText.value.trim().toLowerCase()
  return devices.value.filter(d =>
    (!selectedDevice.value || sameVeinDevice(d.device_id, selectedDevice.value))
    && (!text || deviceName(d).toLowerCase().includes(text) || d.device_id.toLowerCase().includes(text)),
  )
})

/** ドロップダウンの選択肢 (リンクで渡された端末が一覧に無くても、選んだ値は消さない) */
const deviceOptions = computed(() => {
  const list = devices.value.map(d => ({ id: d.device_id, label: deviceName(d) }))
  const sel = selectedDevice.value
  return sel && !list.some(o => sameVeinDevice(o.id, sel)) ? [...list, { id: sel, label: `${veinDeviceLabel(sel, keyLabelOf(sel))} (報告なし)` }] : list
})

/** 見分け用の短い ID (鍵の指紋の頭 8 字 / id の先頭 8 字) */
function shortDeviceId(id: string): string {
  return /^alarm[:-]([0-9a-f]{8})/.exec(id)?.[1] ?? id.slice(0, 8)
}

/** 名前が付いていて、名前に短い ID が入っていない (= 添えると見分けの足しになる) */
function showShortId(d: VeinFleetDevice): boolean {
  return !deviceName(d).includes(shortDeviceId(d.device_id))
}

function nameOf(employeeId: string): string {
  return names.value.get(employeeId) ?? `(名前不明 ${employeeId.slice(0, 8)})`
}

function sortedEntries(d: VeinFleetDevice) {
  return [...d.entries].sort((a, b) => a.module_id - b.module_id)
}

/** いちばん新しい記録の版 (ISO 文字列の最大)。無ければ null */
function latestVersion(d: VeinFleetDevice): string | null {
  const versions = d.entries.map(e => e.version).filter((v): v is string => !!v)
  if (!versions.length) return null
  const max = versions.reduce((a, b) => (b > a ? b : a))
  const t = new Date(max)
  return Number.isNaN(t.getTime()) ? max : t.toLocaleString('ja-JP')
}

/** 記録を登録した端末。報告した端末自身で登録した記録には印を付ける */
function registeredOf(d: VeinFleetDevice, e: VeinFleetEntry): string {
  const label = veinDeviceLabel(e.registered_device_id, keyLabelOf(e.registered_device_id))
  return sameVeinDevice(e.registered_device_id, d.device_id) ? `${label} (この端末)` : label
}

/** モジュールの登録人数と対応表の件数が違う */
function mismatch(d: VeinFleetDevice): boolean {
  return d.module_users !== undefined && d.module_users !== d.entries.length
}
</script>

<template>
  <div class="space-y-4">
    <div class="flex items-center justify-between">
      <h2 class="text-lg font-bold text-gray-800">端末の指静脈</h2>
      <div class="flex items-center gap-2">
        <NuxtLink
          to="/admin/vein-auth-log"
          class="px-3 py-1.5 rounded-lg border border-gray-500 text-gray-700 text-sm"
          data-testid="vein-fleet-history-all"
        >
          全端末の履歴
        </NuxtLink>
        <button class="px-3 py-1.5 rounded-lg bg-blue-600 text-white text-sm" data-testid="vein-fleet-request" @click="requestLatest">
          最新を取る
        </button>
      </div>
    </div>
    <p v-if="listError" class="text-sm text-red-600" data-testid="vein-fleet-error">{{ listError }}</p>
    <p v-if="namesError" class="text-xs text-red-600" data-testid="vein-fleet-names-error">
      乗務員の名前を取得できませんでした
      <button class="ml-2 underline" data-testid="vein-fleet-names-retry" @click="loadNames">もう一度</button>
    </p>
    <p v-if="notice" class="text-sm text-blue-700" data-testid="vein-fleet-notice">{{ notice }}</p>

    <div v-if="devices.length > 0 || selectedDevice" class="flex flex-wrap items-center gap-2 text-sm" data-testid="vein-fleet-filter">
      <label class="flex items-center gap-1">
        <span class="text-gray-600">端末</span>
        <select v-model="selectedDevice" class="border rounded px-2 py-1" data-testid="vein-fleet-filter-device">
          <option value="">すべて</option>
          <option v-for="o in deviceOptions" :key="o.id" :value="o.id">{{ o.label }}</option>
        </select>
      </label>
      <input v-model="filterText" type="search" placeholder="名前で絞る" class="border rounded px-2 py-1" data-testid="vein-fleet-filter-text">
      <span class="text-xs text-gray-500" data-testid="vein-fleet-filter-count">{{ shownDevices.length }} / {{ devices.length }} 台</span>
    </div>
    <p v-if="devices.length > 0 && shownDevices.length === 0" class="text-center py-6 text-gray-400" data-testid="vein-fleet-filter-empty">
      条件に合う端末がありません
    </p>
    <p v-if="devices.length === 0" class="text-center py-8 text-gray-400" data-testid="vein-fleet-empty">
      報告した端末がありません
    </p>
    <section v-for="d in shownDevices" :key="d.device_id" class="border rounded-lg p-3 bg-white" data-testid="vein-fleet-device">
      <div class="flex flex-wrap items-baseline gap-x-4 gap-y-1 mb-2">
        <h3 class="font-semibold text-gray-800">{{ deviceName(d) }}</h3>
        <span
          v-if="showShortId(d)"
          class="text-xs text-gray-400 font-mono"
          :title="d.device_id"
          data-testid="vein-fleet-device-id"
        >{{ shortDeviceId(d.device_id) }}</span>
        <span class="text-sm text-gray-600">{{ d.entries.length }} 人 (空き {{ CAPACITY - d.entries.length }} / {{ CAPACITY }})</span>
        <span class="text-sm text-gray-600">モジュール {{ d.module_users !== undefined ? `${d.module_users} 人` : '-' }}</span>
        <span class="text-sm text-gray-600" data-testid="vein-fleet-latest">最終の記録の版 {{ latestVersion(d) ?? '-' }}</span>
        <span class="text-sm text-gray-600" data-testid="vein-fleet-app-version">画面 {{ appVersionText(d) }}</span>
        <span class="text-xs text-gray-400">{{ new Date(d.reported_at_ms).toLocaleString('ja-JP') }} の報告</span>
        <NuxtLink
          :to="{ path: '/admin/vein-auth-log', query: { device_id: d.device_id } }"
          class="px-2 py-0.5 rounded border border-gray-500 text-gray-700 text-xs"
          data-testid="vein-fleet-auth-log"
        >
          履歴
        </NuxtLink>
        <button
          v-if="d.entries.length"
          class="px-2 py-0.5 rounded border border-blue-600 text-blue-700 text-xs disabled:opacity-50"
          data-testid="vein-fleet-study-all"
          :disabled="bulks[d.device_id]?.running || !canRelearn(d)"
          @click="checkAllStudies(d)"
        >
          全部の枠の覚えを確かめる
        </button>
        <button
          v-if="d.entries.length"
          class="px-2 py-0.5 rounded border border-red-600 text-red-700 text-xs disabled:opacity-50"
          data-testid="vein-fleet-prune-all"
          :disabled="bulks[d.device_id]?.running || !canPrune(d)"
          @click="pruneAllStudies(d)"
        >
          全部の枠の合わない覚えを消す
        </button>
        <button
          v-if="d.entries.some(e => e.approved)"
          class="px-2 py-0.5 rounded border border-gray-500 text-gray-700 text-xs"
          data-testid="vein-fleet-trim-list-toggle"
          @click="trimOpen[d.device_id] = !trimOpen[d.device_id]"
        >
          {{ trimOpen[d.device_id] ? '本の確認を閉じる' : '本の確認 (まとめて抜く)' }}
        </button>
      </div>
      <p v-if="d.entries.length && !canRelearn(d)" class="mb-2 text-sm text-amber-700" data-testid="vein-fleet-version-old">
        端末の画面の版が古い ({{ appVersionText(d) }})。端末の画面を読み込み直すと使えます
      </p>
      <p v-if="bulks[d.device_id]" class="mb-2 text-sm text-gray-700" data-testid="vein-fleet-study-all-message">
        {{ bulks[d.device_id]!.message }}
      </p>
      <VeinTrimList v-if="trimOpen[d.device_id]" :device-id="d.device_id" :device-label="deviceName(d)" :people="approvedPeople(d)" />
      <p v-if="mismatch(d)" class="mb-2 text-sm text-amber-700" data-testid="vein-fleet-mismatch">
        モジュールと対応表の人数が食い違っています
      </p>
      <table v-if="d.entries.length" class="w-full text-sm">
        <thead>
          <tr class="bg-gray-100 text-gray-600 text-xs">
            <th class="px-2 py-1 text-left w-16">ID</th>
            <th class="px-2 py-1 text-left">乗務員</th>
            <th class="px-2 py-1 text-left w-24">状態</th>
            <th class="px-2 py-1 text-left">世代</th>
            <th class="px-2 py-1 text-left">登録した端末</th>
            <th class="px-2 py-1 text-left w-48">覚え</th>
          </tr>
        </thead>
        <tbody>
          <template v-for="e in sortedEntries(d)" :key="e.module_id">
            <tr class="border-t" data-testid="vein-fleet-row">
              <td class="px-2 py-1 tabular-nums">{{ e.module_id }}</td>
              <td class="px-2 py-1">{{ nameOf(e.employee_id) }}</td>
              <td class="px-2 py-1">{{ e.approved ? '承認済み' : '承認待ち' }}</td>
              <td
                class="px-2 py-1"
                data-testid="vein-fleet-generation"
                :class="{ 'text-green-700': generationOf(e).tone === 'ok', 'text-blue-700': generationOf(e).tone === 'on-spot', 'font-bold text-amber-700': generationOf(e).tone === 'warn' }"
              >{{ generationOf(e).text }}</td>
              <td class="px-2 py-1" data-testid="vein-fleet-registered">{{ registeredOf(d, e) }}</td>
              <td class="px-2 py-1">
                <button
                  class="px-2 py-0.5 rounded border border-blue-600 text-blue-700 text-xs disabled:opacity-50"
                  data-testid="vein-fleet-study-check"
                  :disabled="studies[studyKey(d, e)]?.running || !canStudy(d)"
                  @click="checkStudy(d, e)"
                >
                  覚えを確かめる
                </button>
                <NuxtLink
                  :to="{ path: '/admin/vein-exclusions', query: { employee_id: e.employee_id, device_id: d.device_id } }"
                  class="ml-1 inline-block px-2 py-0.5 rounded border border-gray-500 text-gray-700 text-xs"
                  data-testid="vein-fleet-trim-view"
                >
                  本を見る
                </NuxtLink>
                <button
                  v-if="canReset(d, e)"
                  class="ml-1 px-2 py-0.5 rounded border border-red-600 text-red-700 text-xs disabled:opacity-50"
                  data-testid="vein-fleet-relearn-reset"
                  :disabled="!canRelearn(d)"
                  @click="resetStudy(d, e)"
                >
                  覚えを消す
                </button>
                <button
                  v-if="canPruneRow(d, e)"
                  class="ml-1 px-2 py-0.5 rounded border border-red-600 text-red-700 text-xs disabled:opacity-50"
                  data-testid="vein-fleet-study-prune"
                  :disabled="!canPrune(d)"
                  @click="pruneRow(d, e)"
                >
                  合わない覚えを消す
                </button>
              </td>
            </tr>
            <tr v-if="studies[studyKey(d, e)] || resets[studyKey(d, e)]" data-testid="vein-fleet-study">
              <td />
              <td colspan="4" class="px-2 pb-2 text-sm">
                <p
                  v-if="resets[studyKey(d, e)]"
                  :class="resets[studyKey(d, e)]!.ok ? 'text-green-700' : 'text-red-700'"
                  data-testid="vein-fleet-relearn-message"
                >
                  {{ resets[studyKey(d, e)]!.message }}
                </p>
                <p v-if="studies[studyKey(d, e)]?.message" class="text-gray-700" data-testid="vein-fleet-study-message">
                  {{ studies[studyKey(d, e)]!.message }}
                </p>
                <template v-else-if="studies[studyKey(d, e)]">
                  <p class="text-gray-700" data-testid="vein-fleet-study-learned">覚え {{ studies[studyKey(d, e)]!.learned }} 件</p>
                  <ul class="list-disc pl-5">
                    <li v-for="(item, i) in studies[studyKey(d, e)]!.items" :key="i" data-testid="vein-fleet-study-item">
                      {{ i + 1 }} 件目: {{ item }}
                    </li>
                  </ul>
                </template>
              </td>
            </tr>
          </template>
        </tbody>
      </table>
      <p v-else class="text-sm text-gray-400">まだ誰も入っていません</p>
    </section>
  </div>
</template>
