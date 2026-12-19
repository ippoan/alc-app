/**
 * 旧アルコール検知機の PC で、検知機が書いた記録のファイルを読んでサーバーへ送る (Refs ippoan/alc-app#1114)。
 *
 * ```
 * この画面 → 拡張 alc-cam `{ type: 'legacy_alc_read', dir }` → 同じ PC の host がフォルダを読む → この画面
 *         → 中身が変わったファイルだけ、運行管理者席の鍵で POST /api/cam-clips/legacy-alc
 * ```
 *
 * - 動くのは、この PC に親フォルダが設定してあり (localStorage)、運行管理者席の鍵が取れるときだけ
 * - 起動時と `SYNC_INTERVAL_MS` ごと。前の回が終わっていなければ重ねない
 * - 「送信済み」は画面のメモリだけで覚える (開き直すと送り直すが、サーバーでは同じ場所への上書き)
 * - 鍵が拒まれる (401 / 403) 回が続いたら `AUTH_RETRY_MS` おきに落とす (未登録の鍵でサーバーを叩き続けない)
 */
import { postLegacyAlcFile } from '~/utils/api'
import { requestExtension } from '~/utils/alc-cam-extension'
import type { LegacyAlcFile } from '~/utils/legacy-alc'

export const LEGACY_ALC_DIR_KEY = 'alc-legacy-alc-dir'
export const SYNC_INTERVAL_MS = 60_000
export const AUTH_RETRY_MS = 10 * 60_000
/** 拡張の返事を待つ上限。フォルダが別の機械の共有のこともあるので長めに取る */
export const LEGACY_ALC_READ_TIMEOUT_MS = 30_000

export const LEGACY_ALC_NO_REPLY = 'この PC の拡張から応答がありません。少し待ってからもう一度保存してください'
export const LEGACY_ALC_OLD_EXTENSION = '拡張の更新を待ってください'

export type LegacyAlcRead
  = { ok: true, files: LegacyAlcFile[], skipped: { reason: string }[] }
    | { ok: false, error: string }

/** この PC の旧検知機の親フォルダ (未設定は空) */
export function loadLegacyAlcDir(): string {
  return localStorage.getItem(LEGACY_ALC_DIR_KEY) ?? ''
}

/** 拡張に頼んでフォルダを 1 回読む。拡張が無い・古い・読めないは理由の文言にする */
export async function readLegacyAlcDir(dir: string): Promise<LegacyAlcRead> {
  const reply = await requestExtension({ type: 'legacy_alc_read', dir }, LEGACY_ALC_READ_TIMEOUT_MS) as Partial<{
    ok: boolean
    files: LegacyAlcFile[]
    skipped: { reason: string }[]
    error: string
  }> | null
  if (!reply) return { ok: false, error: LEGACY_ALC_NO_REPLY }
  if (reply.ok) return { ok: true, files: reply.files ?? [], skipped: reply.skipped ?? [] }
  if (reply.error === 'unknown') return { ok: false, error: LEGACY_ALC_OLD_EXTENSION }
  return { ok: false, error: reply.error || 'フォルダを読めませんでした' }
}

/** 設定を保存したあとに 1 回読んだ結果の文言 */
export function describeLegacyAlcRead(read: LegacyAlcRead): { ok: boolean, message: string } {
  if (!read.ok) return { ok: false, message: read.error }
  const skipped = read.skipped.length
    ? `読めなかったファイルが ${read.skipped.length} 本あります (${[...new Set(read.skipped.map(s => s.reason))].join('、')})`
    : ''
  if (read.files.length) return { ok: !skipped, message: [`${read.files.length} 本読めました`, skipped].filter(Boolean).join('。') }
  return { ok: false, message: skipped || '直近 7 日の記録のファイルが見つかりませんでした。フォルダを確かめてください' }
}

const isAuthStatus = (status: unknown) => status === 401 || status === 403

// --- module スコープ (画面に 1 つ) ---
let started = false
let running = false
/** フォルダの設定の世代。変えたら増やし、前のフォルダの回は途中でやめる */
let generation = 0
/** 送れたファイルの中身 (`<folder>/<date>` → base64) */
const sent = new Map<string, string>()
/** 鍵が拒まれた回が何回続いているか */
let authFailures = 0
/** これより前は送らない (ms epoch) */
let retryAt = 0

export function useLegacyAlcSync() {
  const { getManagerJwt, lastFailureStatus } = useManagerDeviceToken()

  /** 1 回読んで、変わったファイルだけ送る。鍵が拒まれたら true */
  async function pass(dir: string): Promise<boolean> {
    const gen = generation
    if (!await getManagerJwt()) return isAuthStatus(lastFailureStatus.value)
    const read = await readLegacyAlcDir(dir)
    if (!read.ok) return false
    for (const { folder, date, data } of read.files) {
      const key = `${folder}/${date}`
      if (sent.get(key) === data) continue
      if (gen !== generation) return false
      try {
        await postLegacyAlcFile({ folder, date, data })
        if (gen === generation) sent.set(key, data)
      }
      catch (e) {
        const status = (e as { status?: number }).status
        console.warn(`[useLegacyAlcSync] 旧検知機の記録を送れませんでした status=${status ?? '-'}`)
        if (isAuthStatus(status)) return true
        // サーバーに届かない (通信の失敗・時間切れ) なら残りも次の回に回す。1 本だけ断られたなら次のファイルへ
        if (status === undefined) return false
      }
    }
    return false
  }

  async function sync(): Promise<void> {
    const dir = loadLegacyAlcDir()
    if (!dir || running || Date.now() < retryAt) return
    running = true
    try {
      authFailures = await pass(dir) ? authFailures + 1 : 0
      if (authFailures >= 2) retryAt = Date.now() + AUTH_RETRY_MS
    }
    finally {
      running = false
    }
  }

  /** 起動から 1 回だけ配線する (どの役割のタブを開いていても動く) */
  function start(): void {
    if (started) return
    started = true
    void sync()
    setInterval(() => void sync(), SYNC_INTERVAL_MS)
  }

  /** 親フォルダを保存して 1 回読み、結果の文言を返す。空なら送信を止める */
  async function saveDir(input: string): Promise<{ ok: boolean, message: string }> {
    const dir = input.trim()
    generation += 1
    sent.clear()
    authFailures = 0
    retryAt = 0
    if (!dir) {
      localStorage.removeItem(LEGACY_ALC_DIR_KEY)
      return { ok: true, message: '保存しました。この PC からの送信を止めました' }
    }
    localStorage.setItem(LEGACY_ALC_DIR_KEY, dir)
    const result = describeLegacyAlcRead(await readLegacyAlcDir(dir))
    void sync()
    return { ok: result.ok, message: `保存しました。${result.message}` }
  }

  return { start, sync, saveDir }
}
