/**
 * この端末のカメラ配信の拡張 (ippoan/alc-cam) の状態を読み、操作する (点呼画面の「カメラ配信」の 1 行 = CamExtensionStatus)。
 *
 * 拠点 PC では点呼の画面を PWA で開いているので拡張のサイドパネルが見えない (メンテナンスは端末の鍵では入れない)。代わりに同じ origin から
 * `{ type: 'cam_status' }` を `POLL_MS` ごとに送って状態を出し、`{ type: 'cam_control', action }` で
 * 停止/開始・更新確認・担当カメラの取り直しをする。形は alc-cam の `docs/extension-messages.md`。
 *
 * - `supported`: `chrome.runtime.sendMessage` が生えているか (Chrome 以外・拡張が 1 つも許していない端末では false)。
 *   false なら取りにも行かない。
 * - 拡張が無い・応答しない・古い拡張 (v0.4.1 まで。`{ ok: false }` を返す) は `found = false` (「拡張が見つかりません」)。
 * - 状態には鍵の中身・パスワードは入っていない (拡張が伏せて返す)。
 * - 拡張が「鍵なし」(`tokenExp` が 0) と答えたら、点呼の画面が持っている cam-host の鍵をすぐ渡し直す
 *   (`resendCamHostToken`。拡張は自己更新の reload で鍵をなくし、次の取り直し (最長 14 分後) まで配信が止まるため)。
 *   受け取れない状態の拡張に毎回送らないよう `RESEND_TOKEN_MIN_MS` に 1 回まで。
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { extensionSendMessage, noteExtensionVersion, requestExtension } from '~/utils/alc-cam-extension'
import { resendCamHostToken } from '~/composables/useCamHostToken'

/** 状態を取り直す間隔 (ms) */
export const POLL_MS = 5_000
/** 拡張が「鍵なし」のとき鍵を渡し直す最短の間隔 (ms) */
export const RESEND_TOKEN_MIN_MS = 30_000

export type CamControlAction = 'stop' | 'start' | 'update_check' | 'refetch'
/** [文言, class ('ok' | 'warn' | '')] (拡張のパネルの表示そのまま) */
export type CamLabel = [string, string]

export interface CamExtensionStatus {
  version: string
  hostVersion: string
  enabled: boolean
  tokenLive: boolean
  tokenExp: number
  tokenSub: string
  assigned: { id: string, name: string } | null
  /** 配信担当の順位 (1 = 主、0 = 順位を知らない)。0.4.3〜 (それより前の拡張は無い) */
  rank?: number
  /** 上位か同位の端末が配信中で待機している。0.4.3〜 */
  standby?: boolean
  config: CamLabel
  host: CamLabel
  signal: CamLabel
  camera: CamLabel
  viewers: { ok: boolean, message: string }[]
  update: CamLabel
  updateState: string
  updateAt: number
  lastError: { message: string, at: number } | null
}

/** 拡張の返事から状態を取り出す。形が違えば null (古い拡張・拡張が無い)。 */
export function parseStatusReply(reply: unknown): CamExtensionStatus | null {
  const r = reply as { ok?: unknown, status?: unknown } | null
  if (!r || r.ok !== true || typeof r.status !== 'object' || r.status === null) return null
  const st = r.status as Partial<CamExtensionStatus>
  if (typeof st.version !== 'string' || typeof st.enabled !== 'boolean') return null
  return st as CamExtensionStatus
}

/** ミリ秒 → 「10/24 09:05」(JST) */
export function jstMinuteLabel(ms: number): string {
  return new Date(ms).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

/** 鍵の表示 (期限切れでも配信は写しで続く) */
export function tokenLabel(st: CamExtensionStatus): CamLabel {
  if (!st.tokenExp) return ['なし (CoreS3・Vein Station・測定台の ATOM S3 のどれかが繋がると届きます)', 'warn']
  const sub = st.tokenSub ? `、${st.tokenSub}` : ''
  return st.tokenLive ? [`あり (${jstMinuteLabel(st.tokenExp)} まで${sub})`, 'ok'] : [`期限切れ (${jstMinuteLabel(st.tokenExp)}${sub})`, '']
}

/** 見る人と映像の表示 */
export function viewersLabel(st: CamExtensionStatus): CamLabel {
  const vs = st.viewers
  if (!vs.length) return ['なし', '']
  const ok = vs.filter(v => v.ok).length
  const other = [...new Set(vs.filter(v => !v.ok).map(v => v.message))]
  const text = [ok ? `接続 (P2P) ${ok} 人` : '', ...other].filter(Boolean).join(' / ')
  return [`${vs.length} 人: ${text}`, ok === vs.length ? 'ok' : '']
}

/** 配信の順位の表示 (順位を知らない拡張・設定では null = 行を出さない) */
export function rankLabel(st: CamExtensionStatus): CamLabel | null {
  if (!st.rank) return null
  const head = `${st.rank} 位${st.rank === 1 ? ' (主)' : ''}`
  return st.standby ? [`${head}・待機中 (上位の端末が配信中)`, ''] : [`${head}・配信担当`, 'ok']
}

/** 点呼画面の 1 行: 「配信中・担当カメラ・見る人 N」。待機は正常 (ok)。止まっている・繋がらないときは warn */
export function summaryLabel(st: CamExtensionStatus): CamLabel {
  if (!st.enabled) return ['停止中', 'warn']
  // 担当カメラが無い: 色は拡張の判定のまま (カメラが 1 台も無い PC は 0.5.4〜 普通の色。取得の失敗・パスワード待ちは警告)
  if (!st.assigned) return [st.config[0], st.config[1]]
  if (st.standby) return [`待機中 (${st.rank} 位)・${st.assigned.name}`, 'ok']
  if (st.signal[1] !== 'ok') return [`${st.assigned.name}・${st.signal[0]}`, 'warn']
  // host が落ちた・カメラ (RTSP) に繋がらない
  const tone = st.host[1] === 'warn' || st.camera[1] === 'warn' ? 'warn' : 'ok'
  const rank = st.rank ? ` (${st.rank} 位)` : ''
  return [`配信中${rank}・${st.assigned.name}・見る人 ${st.viewers.length}`, tone]
}

/** 最後の更新確認の表示 (latest は拡張の文言に確認の時刻が入っているので足さない) */
export function updateLabel(st: CamExtensionStatus): CamLabel {
  if (!st.updateAt || st.updateState === 'latest') return [st.update[0], st.update[1]]
  return [`${st.update[0]} (${jstMinuteLabel(st.updateAt)})`, st.update[1]]
}

export function useCamExtension() {
  const supported = extensionSendMessage() !== null
  /** null = まだ聞いていない */
  const found = ref<boolean | null>(null)
  const status = ref<CamExtensionStatus | null>(null)
  const busy = ref<CamControlAction | null>(null)
  /** 最後の操作の結果 */
  const result = ref<{ ok: boolean, message: string } | null>(null)
  let timer: ReturnType<typeof setInterval> | null = null
  /** 最後に鍵を渡し直した時刻 (ms) */
  let resentAt = -Infinity

  async function refresh(): Promise<void> {
    if (!supported) return
    const st = parseStatusReply(await requestExtension({ type: 'cam_status' }))
    noteExtensionVersion(st?.version ?? null)
    found.value = st !== null
    status.value = st
    // 拡張が鍵をなくしている (reload 直後など) → 持っている鍵をすぐ渡し直す
    if (st && !st.tokenExp && Date.now() - resentAt >= RESEND_TOKEN_MIN_MS) {
      resentAt = Date.now()
      resendCamHostToken()
    }
  }

  async function control(action: CamControlAction): Promise<void> {
    if (!supported || busy.value) return
    busy.value = action
    try {
      const reply = ((await requestExtension({ type: 'cam_control', action })) ?? {}) as { ok?: unknown, message?: unknown, status?: unknown }
      // 返事に状態が付かない = 拡張が無い・応答しない・古い (v0.4.1 まで)
      const st = parseStatusReply({ ok: true, status: reply.status })
      found.value = st !== null
      status.value = st
      result.value = st
        ? { ok: reply.ok === true, message: String(reply.message ?? '') }
        : { ok: false, message: '拡張が見つかりません' }
    }
    finally {
      busy.value = null
    }
  }

  onMounted(() => {
    if (!supported) return
    void refresh()
    timer = setInterval(() => void refresh(), POLL_MS)
  })
  onBeforeUnmount(() => {
    if (timer !== null) clearInterval(timer)
    timer = null
  })

  return { supported, found, status, busy, result, refresh, control }
}
