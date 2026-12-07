<script setup lang="ts">
import type { VeinFleetDevice, VeinStudyCheckReply } from '~/utils/api'
import { getEmployees, getVeinStudyCheck, listVeinFleet, requestVeinFleet, requestVeinStudyCheck } from '~/utils/api'
import type { VeinFleetEntry } from '~/utils/api'
import { sameVeinDevice, veinDeviceLabel } from '~/utils/vein-device-label'

/**
 * 全端末の指静脈の一覧 (Refs ippoan/alc-app#436)。各キオスクのモジュールの ID ↔ 乗務員の対応表を並べる。
 *
 * 開いたとき (と「最新を取る」) に、購読中の全キオスクへ WebSocket で合図を出す。キオスクが報告すると
 * 「更新した」の合図が WebSocket で届くので、そのたびに一覧を引き直す。合図に中身は載らない
 * (一覧は `GET /api/vein-fleet`)。生体データ (記録の中身) は扱わない
 *
 * 行ごとの「覚えを確かめる」(Refs ippoan/alc-app#813) は、その端末 1 台へ枠の覚えを読ませ、覚えの各件が
 * 持ち主の指か・他の誰に合うかだけを出す。**記録の中身・点数は出さない。枠は書き換えない**
 */

/** モジュールの ID の数 (10〜100) */
const CAPACITY = 91

/** 登録した端末の名前 (機体の鍵のラベル)。引けなければ短い表記 */
const { keyLabelOf } = useDeviceNames()
const devices = ref<VeinFleetDevice[]>([])
const names = ref(new Map<string, string>())
const listError = ref('')
const notice = ref('')

/** 覚えの確かめの返事を見に行く間隔と回数 (2 秒おきに最大 60 秒) */
const STUDY_POLL_MS = 2_000
const STUDY_POLL_MAX = 30

/** 行ごとの覚えの確かめの表示 (key は `端末:枠`) */
interface StudyView {
  running: boolean
  message?: string
  learned?: number
  items?: string[]
}
const studies = ref<Record<string, StudyView>>({})

/** 端末が返す理由 → 画面の文言 */
const STUDY_ERROR_TEXT: Record<string, string> = {
  study_unsupported: 'この端末のファームは覚えを読めません (更新してください)',
  device_busy: '端末が使用中です。少し待ってからもう一度',
  no_owner: 'この枠には持ち主がいません',
}

function studyKey(d: VeinFleetDevice, e: VeinFleetEntry): string {
  return `${d.device_id}:${e.module_id}`
}

/** 端末の返事を画面の表示に直す (記録の中身・点数は持っていない) */
function studyView(payload: NonNullable<VeinStudyCheckReply['payload']>): StudyView {
  if (payload.ok === false) return { running: false, message: `端末で読めませんでした (${payload.error ?? '理由不明'})` }
  const r = payload.result
  if (r?.error) return { running: false, message: STUDY_ERROR_TEXT[r.error] ?? `端末で読めませんでした (${r.error})` }
  const items = (r?.entries ?? []).map((x) => {
    const others = x.others.map(nameOf).join('、')
    if (x.owner_pass) return others ? `持ち主の指 (他の人とも合う: ${others})` : '持ち主の指'
    return others ? `他の人と合う: ${others}` : 'どちらとも合わない'
  })
  return { running: false, learned: r?.learned ?? items.length, items }
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

async function checkStudy(d: VeinFleetDevice, e: VeinFleetEntry): Promise<void> {
  const key = studyKey(d, e)
  studies.value[key] = { running: true, message: '端末に問い合わせています…' }
  try {
    const { id } = await requestVeinStudyCheck(d.device_id, e.module_id)
    for (let i = 0; i < STUDY_POLL_MAX; i++) {
      await sleep(STUDY_POLL_MS)
      const reply = await getVeinStudyCheck(id)
      if (!reply.pending && reply.payload?.done) {
        studies.value[key] = studyView(reply.payload)
        return
      }
    }
    studies.value[key] = { running: false, message: '端末から返事がありません (画面が開いていない可能性)' }
  }
  catch (err) {
    studies.value[key] = { running: false, message: err instanceof Error ? err.message : '問い合わせに失敗しました' }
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

async function requestLatest() {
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

onMounted(async () => {
  void fleetWatch.connect()
  try {
    names.value = new Map((await getEmployees()).map(e => [e.id, e.name]))
  }
  catch {
    // 名前が引けなくても ID と対応は出す
  }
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
      <button class="px-3 py-1.5 rounded-lg bg-blue-600 text-white text-sm" data-testid="vein-fleet-request" @click="requestLatest">
        最新を取る
      </button>
    </div>
    <p v-if="listError" class="text-sm text-red-600" data-testid="vein-fleet-error">{{ listError }}</p>
    <p v-if="notice" class="text-sm text-blue-700" data-testid="vein-fleet-notice">{{ notice }}</p>

    <p v-if="devices.length === 0" class="text-center py-8 text-gray-400" data-testid="vein-fleet-empty">
      報告した端末がありません
    </p>
    <section v-for="d in devices" :key="d.device_id" class="border rounded-lg p-3 bg-white" data-testid="vein-fleet-device">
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
        <span class="text-xs text-gray-400">{{ new Date(d.reported_at_ms).toLocaleString('ja-JP') }} の報告</span>
      </div>
      <p v-if="mismatch(d)" class="mb-2 text-sm text-amber-700" data-testid="vein-fleet-mismatch">
        モジュールと対応表の人数が食い違っています
      </p>
      <table v-if="d.entries.length" class="w-full text-sm">
        <thead>
          <tr class="bg-gray-100 text-gray-600 text-xs">
            <th class="px-2 py-1 text-left w-16">ID</th>
            <th class="px-2 py-1 text-left">乗務員</th>
            <th class="px-2 py-1 text-left w-24">状態</th>
            <th class="px-2 py-1 text-left">登録した端末</th>
            <th class="px-2 py-1 text-left w-32">覚え</th>
          </tr>
        </thead>
        <tbody>
          <template v-for="e in sortedEntries(d)" :key="e.module_id">
            <tr class="border-t" data-testid="vein-fleet-row">
              <td class="px-2 py-1 tabular-nums">{{ e.module_id }}</td>
              <td class="px-2 py-1">{{ nameOf(e.employee_id) }}</td>
              <td class="px-2 py-1">{{ e.approved ? '承認済み' : '承認待ち' }}</td>
              <td class="px-2 py-1" data-testid="vein-fleet-registered">{{ registeredOf(d, e) }}</td>
              <td class="px-2 py-1">
                <button
                  class="px-2 py-0.5 rounded border border-blue-600 text-blue-700 text-xs disabled:opacity-50"
                  data-testid="vein-fleet-study-check"
                  :disabled="studies[studyKey(d, e)]?.running"
                  @click="checkStudy(d, e)"
                >
                  覚えを確かめる
                </button>
              </td>
            </tr>
            <tr v-if="studies[studyKey(d, e)]" data-testid="vein-fleet-study">
              <td />
              <td colspan="4" class="px-2 pb-2 text-sm">
                <p v-if="studies[studyKey(d, e)]!.message" class="text-gray-700" data-testid="vein-fleet-study-message">
                  {{ studies[studyKey(d, e)]!.message }}
                </p>
                <template v-else>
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
