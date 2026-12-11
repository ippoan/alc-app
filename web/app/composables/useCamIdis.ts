/**
 * この PC の IDIS の NVR (監視カメラの録画機) から録画データを取り出す (「録画データの取り出し」タブ)。
 *
 * 拡張 alc-cam (0.5.9〜) に `{ type: 'cam_idis', action }` を送る。拡張が同じ PC の host に頼み、host が NVR から
 * 取り出して **この PC に MP4 で保存する** (保存先のパスが返る。映像はこの画面を通らない)。NVR の接続先とパスワードは
 * その PC の拡張が担当カメラのうち録画機のチャンネル (RTSP の path が `trackID=N`) の設定から作り (alc-cam 0.5.10〜。
 * 無ければその PC の `idis.json`)、この画面は持たない。形は alc-cam の `docs/extension-messages.md` の `cam_idis`。
 * 拡張が古いときは `requestUpdate` (拡張の `cam_control` の `update_check`) でその場で更新を確かめさせる。
 *
 * - 一覧 (`list` / `list_day`) は NVR に繋いで読むので数秒〜十数秒かかる (待つ上限 `IDIS_LIST_TIMEOUT_MS`)
 * - 取り出し (`fetch`) は始めるだけ。途中経過は `status` を `IDIS_POLL_MS` ごとに聞く。画面を閉じても拡張と host が続けるので、
 *   開き直したら `status` で今の取り出しを拾う
 * - カメラは 0 始まり (0 = CH1)。時刻は NVR の時計 (`YYYY-MM-DDTHH:MM[:SS]`)
 */
import { requestExtension } from '~/utils/alc-cam-extension'

export const IDIS_LIST_TIMEOUT_MS = 90_000
export const IDIS_POLL_MS = 1_000
/** 取り出しの開始・取り消し・状態の返事は拡張の中で返るので短く */
const IDIS_CONTROL_TIMEOUT_MS = 10_000
export const IDIS_CAMS = 8

export const IDIS_NO_EXTENSION = 'この PC の拡張 alc-cam が見つからないか、応答がありません'
export const IDIS_OLD_EXTENSION = 'この PC の拡張 alc-cam が古いです (0.5.9 以降で使えます。更新を確認してください)'

export interface IdisDay {
  date: string
  /** 録画のあるカメラ (0 始まり) */
  cams: number[]
}

export interface IdisJob {
  id: string
  cam: number
  from: string
  to: string
  state: 'running' | 'done' | 'error'
  /** 書いた最後のフレームの時刻 (running) */
  time?: string
  frames?: number
  bytes?: number
  /** 保存した MP4 (この PC の中のパス。done) */
  path?: string
  first?: string
  last?: string
  gaps?: number
  width?: number
  height?: number
  message?: string
}

type Reply = { ok?: unknown, error?: unknown, [k: string]: unknown }

export function defaultCameraLabels(): string[] {
  return Array.from({ length: IDIS_CAMS }, (_, i) => `CH${i + 1}`)
}

/** 拡張の返事 → 成否と文言 (拡張が無い・古いは決まった文言) */
export async function askIdis(message: Record<string, unknown>, timeoutMs: number): Promise<Reply & { ok: boolean, error: string }> {
  const r = (await requestExtension({ type: 'cam_idis', ...message }, timeoutMs)) as Reply | null
  if (!r || typeof r !== 'object') return { ok: false, error: IDIS_NO_EXTENSION }
  if (r.ok === true) return { ...r, ok: true, error: '' }
  if (r.error === 'unknown') return { ...r, ok: false, error: IDIS_OLD_EXTENSION }
  return { ...r, ok: false, error: typeof r.error === 'string' && r.error ? r.error : '失敗しました' }
}

function labels(v: unknown): string[] {
  return Array.isArray(v) && v.every(x => typeof x === 'string') && v.length ? v as string[] : defaultCameraLabels()
}

function isJob(v: unknown): v is IdisJob {
  const j = v as IdisJob | null
  return !!j && typeof j.id === 'string' && ['running', 'done', 'error'].includes(j.state)
}

/** h 時の 1 時間 (datetime-local の値) */
export function hourRange(date: string, h: number): { from: string, to: string } {
  const pad = (n: number) => String(n).padStart(2, '0')
  return { from: `${date}T${pad(h)}:00:00`, to: h === 23 ? `${date}T23:59:59` : `${date}T${pad(h + 1)}:00:00` }
}

export function useCamIdis() {
  const cameras = ref<string[]>(defaultCameraLabels())
  /** 録画のある日 (新しい順)。まだ読んでいなければ null */
  const days = ref<IdisDay[] | null>(null)
  const day = ref('')
  /** `hours[h]` = h 時に録画のあるカメラ。その日をまだ読んでいなければ null */
  const hours = ref<number[][] | null>(null)
  const job = ref<IdisJob | null>(null)
  const loading = ref<'' | 'list' | 'day'>('')
  const error = ref('')
  /** 拡張が古い (`IDIS_OLD_EXTENSION`)。「今すぐ更新」を出す */
  const outdated = computed(() => error.value === IDIS_OLD_EXTENSION)
  /** 「今すぐ更新」の結果の文言 */
  const updateNote = ref('')
  let timer: ReturnType<typeof setTimeout> | null = null
  let alive = true

  function stopPolling() {
    if (timer) clearTimeout(timer)
    timer = null
  }

  async function refreshStatus(): Promise<void> {
    stopPolling()
    const r = await askIdis({ action: 'status' }, IDIS_CONTROL_TIMEOUT_MS)
    if (!alive) return
    if (r.ok) job.value = isJob(r.job) ? r.job : null
    // 返事が抜けても取り出し中なら聞き続ける (拡張は動いている)
    if (job.value?.state === 'running') timer = setTimeout(refreshStatus, IDIS_POLL_MS)
  }

  async function loadDay(date: string): Promise<void> {
    day.value = date
    hours.value = null
    error.value = ''
    loading.value = 'day'
    const r = await askIdis({ action: 'list_day', date }, IDIS_LIST_TIMEOUT_MS)
    loading.value = ''
    if (!r.ok) {
      error.value = r.error
      return
    }
    cameras.value = labels(r.cameras)
    hours.value = Array.isArray(r.hours) ? r.hours as number[][] : []
  }

  async function loadDays(): Promise<void> {
    error.value = ''
    loading.value = 'list'
    const r = await askIdis({ action: 'list' }, IDIS_LIST_TIMEOUT_MS)
    loading.value = ''
    if (!r.ok) {
      error.value = r.error
      return
    }
    cameras.value = labels(r.cameras)
    days.value = (Array.isArray(r.days) ? r.days as IdisDay[] : []).slice().reverse()
    const first = days.value[0]
    if (first) await loadDay(first.date)
  }

  async function start(cam: number, from: string, to: string): Promise<boolean> {
    error.value = ''
    const r = await askIdis({ action: 'fetch', cam, from, to }, IDIS_CONTROL_TIMEOUT_MS)
    if (!r.ok) {
      error.value = r.error
      return false
    }
    await refreshStatus()
    return true
  }

  async function cancel(): Promise<void> {
    await askIdis({ action: 'cancel' }, IDIS_CONTROL_TIMEOUT_MS)
    await refreshStatus()
  }

  /** 拡張に更新を確かめさせる (Release に新しい版があれば host と拡張を入れ替え、拡張は読み込み直す) */
  async function requestUpdate(): Promise<void> {
    updateNote.value = '更新を確認しています…'
    const r = (await requestExtension({ type: 'cam_control', action: 'update_check' }, IDIS_CONTROL_TIMEOUT_MS)) as Reply | null
    updateNote.value = r?.ok === true
      ? `${typeof r.message === 'string' && r.message ? r.message : '更新を確認しました'}。数分後にもう一度「録画のある日を読む」を押してください`
      : '更新を確認できませんでした。拡張のパネルの「今すぐ確認」を押してください'
  }

  onMounted(refreshStatus)
  onBeforeUnmount(() => {
    alive = false
    stopPolling()
  })

  return { cameras, days, day, hours, job, loading, error, outdated, updateNote, loadDays, loadDay, start, cancel, refreshStatus, requestUpdate }
}
