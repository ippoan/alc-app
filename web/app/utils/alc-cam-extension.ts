/**
 * 拠点 PC のカメラ配信の拡張 (ippoan/alc-cam の extension) への送信口。
 *
 * 拡張は externally_connectable で `https://alc.ippoan.org/*` からの `chrome.runtime.sendMessage` だけを受ける。
 * 受ける形は alc-cam の `docs/extension-messages.md`:
 *
 * - `{ type: 'cam_host_token', token, exp }` → `{ ok }` (useCamHostToken)
 * - `{ type: 'cam_status' }` → `{ ok, status }` (v0.4.2〜)
 * - `{ type: 'cam_control', action }` → `{ ok, message, status }` (v0.4.2〜)
 *
 * つなぎ続ける口 `phone-tenko` (v0.5.28〜) は {@link connectExtension} (usePhoneTenkoBeacon)。
 *
 * 古い拡張 (v0.4.1 まで) は cam_status / cam_control に `{ ok: false }` を返す。
 */

/** 拡張 alc-cam の最新の MSI (初回だけ手で入れる。以後は拡張と host が自己更新する) */
export const ALC_CAM_MSI_URL = 'https://github.com/ippoan/alc-cam/releases/latest/download/alc-cam.msi'
/** 同じく 32 ビットの Windows (Windows 7 の PC 等) 向け (alc-cam 0.5.5〜) */
export const ALC_CAM_MSI_X86_URL = 'https://github.com/ippoan/alc-cam/releases/latest/download/alc-cam-x86.msi'

type NavigatorLike = { userAgent: string, userAgentData?: { mobile?: boolean, brands?: { brand: string }[] } }

/**
 * パソコンの Chrome か (拡張 alc-cam を入れられる所。Edge・スマホ・タブレットは false)。
 * User-Agent Client Hints があればそれで、無ければ User-Agent の文字列で見る
 */
export function isDesktopChrome(nav: NavigatorLike = navigator as NavigatorLike): boolean {
  const data = nav.userAgentData
  if (data?.brands) return !data.mobile && data.brands.some(b => b.brand === 'Google Chrome')
  return /Chrome\//.test(nav.userAgent) && !/Mobile|Android|Edg\/|OPR\//.test(nav.userAgent)
}

/** 拡張 alc-cam の ID (manifest の key で固定)。 */
export const ALC_CAM_EXTENSION_ID = 'icmmpdjddlphkbokdalofdjpkcgfiggd'

export type ExtensionSendMessage = (extensionId: string, message: unknown, callback: (response?: unknown) => void) => void

type ChromeRuntime = { sendMessage?: unknown, connect?: unknown, lastError?: unknown }
const runtime = (): ChromeRuntime | undefined => (globalThis as { chrome?: { runtime?: ChromeRuntime } }).chrome?.runtime

/** 拡張へ送る口。無ければ null (拡張が無い / Chrome 以外では `chrome.runtime.sendMessage` が生えない)。 */
export function extensionSendMessage(): ExtensionSendMessage | null {
  const rt = runtime()
  if (typeof rt?.sendMessage !== 'function') return null
  return (id, message, callback) => (rt.sendMessage as ExtensionSendMessage).call(rt, id, message, callback)
}

/** つなぎ続ける口 (画面が閉じるか `disconnect` するまで生きる) */
export type ExtensionPort = {
  postMessage: (message: unknown) => void
  disconnect: () => void
  onMessage: { addListener: (listener: (message: unknown) => void) => void }
  onDisconnect: { addListener: (listener: () => void) => void }
}

/** 拡張 alc-cam へつなぎ続ける。つなぐ口が無ければ null (拡張が無い・古いときは、つないだ直後に `onDisconnect` が来る) */
export function connectExtension(name: string): ExtensionPort | null {
  const rt = runtime()
  if (typeof rt?.connect !== 'function') return null
  try { return (rt.connect as (id: string, info: { name: string }) => ExtensionPort).call(rt, ALC_CAM_EXTENSION_ID, { name }) }
  catch { return null }
}

/** 拡張が無い・応答しないときの lastError を読んで捨てる (Chrome がコンソールに出さないように)。 */
export function swallowLastError(): void {
  void runtime()?.lastError
}

/** 応答を待つ上限 (ms)。service worker の起き上がりを含めても数秒で返る。 */
export const EXTENSION_REPLY_TIMEOUT_MS = 5_000

/** 最後に `cam_status` で分かった拡張の版 (応答が無ければ null)。診断の行に添える */
let knownVersion: string | null = null
export function noteExtensionVersion(version: string | null): void {
  knownVersion = version
}
export function knownExtensionVersion(): string | null {
  return knownVersion
}

/** 拡張への送信の結末。`absent` = 拡張が無い・止まっている (待たずに分かる)、`timeout` = 上限まで待っても返事が無い */
export type ExtensionOutcome = { kind: 'reply', reply: unknown } | { kind: 'absent' } | { kind: 'timeout' }

/**
 * 拡張に送って返事を待つ。返事が無いとき、拡張が動いていないのか時間切れなのかを分けて返す。
 * 送り先は既定で alc-cam。別の拡張 (スマホでログインの ble-presence-pc 等) へは `extensionId` で
 */
export function askExtension(message: unknown, timeoutMs = EXTENSION_REPLY_TIMEOUT_MS, extensionId = ALC_CAM_EXTENSION_ID): Promise<ExtensionOutcome> {
  const send = extensionSendMessage()
  if (!send) return Promise.resolve({ kind: 'absent' })
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ kind: 'timeout' }), timeoutMs)
    const done = (v: ExtensionOutcome) => {
      clearTimeout(timer)
      resolve(v)
    }
    try {
      send(extensionId, message, (response) => {
        const failed = runtime()?.lastError
        done(failed || response === undefined ? { kind: 'absent' } : { kind: 'reply', reply: response })
      })
    }
    catch {
      done({ kind: 'absent' })
    }
  })
}

/**
 * 拡張に送って返事を待つ。送る口が無い・拡張が無い (lastError)・返事が無い・時間切れは null。
 */
export async function requestExtension(message: unknown, timeoutMs = EXTENSION_REPLY_TIMEOUT_MS, extensionId = ALC_CAM_EXTENSION_ID): Promise<unknown> {
  const outcome = await askExtension(message, timeoutMs, extensionId)
  return outcome.kind === 'reply' ? outcome.reply : null
}

/** 拡張の版をその場で聞く (`cam_status` の `status.version`)。拡張が無い・返事が無い・形が違うときは null */
export async function readExtensionVersion(): Promise<string | null> {
  const reply = await requestExtension({ type: 'cam_status' }) as { status?: { version?: unknown } | null } | null
  const version = reply?.status?.version
  return typeof version === 'string' ? version : null
}

/**
 * {@link startExtensionUpdate} の結末。`not_started` = 受けたが確認を始めていない (配信の host が起動中)、
 * `failed` = 断られた (`cam_control` を知らない古い拡張も)、`absent` / `timeout` は {@link ExtensionOutcome} と同じ
 */
export type ExtensionUpdateStart = 'started' | 'not_started' | 'failed' | 'absent' | 'timeout'

/**
 * 拡張に、更新の確認を今すぐ始めさせる (alc-cam 0.4.2〜)。**入れ替わるまでは待たない** (拡張は途中で自分を読み込み直す)。
 * 確認を始めないときも `ok: true` が返るので、文の頭で見分ける (alc-cam `extension/background.js` の `checkHostUpdate`)
 */
export async function startExtensionUpdate(): Promise<ExtensionUpdateStart> {
  const sent = await askExtension({ type: 'cam_control', action: 'update_check' })
  if (sent.kind !== 'reply') return sent.kind
  const r = sent.reply as { ok?: unknown, message?: unknown } | null
  if (r?.ok !== true) return 'failed'
  return typeof r.message === 'string' && r.message.startsWith('確認を始めました') ? 'started' : 'not_started'
}

/** 点呼の画面の「この拠点のカメラ」で、拠点 PC の鍵 (cam-host) がまだ取れていないときにタイルへ出す文言 */
export const CAM_HOST_TOKEN_MISSING_MESSAGE = 'この PC の鍵がまだありません。CoreS3 などの機体が繋がっているか確かめてください'
