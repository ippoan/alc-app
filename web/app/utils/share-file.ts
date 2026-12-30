/**
 * システム管理者向けの画面共有で、見せる側 (device) から見る側 (admin) へファイルを 1 つずつ渡す。
 * データチャネル `file` に、申告 (`start`)・中身 (16KB ごとの ArrayBuffer)・終わり (`end`) の順で流し、
 * 受け手は終わりに成功か失敗 (`done`) を 1 通だけ返す。サーバーには何も保存しない。
 *
 * 口を作る・閉じるのは `useWebRtc`。ここは 1 本のチャネルの上のやり取りだけを持つ
 */

/** 1 つのファイルの上限 */
export const SHARE_FILE_MAX_BYTES = 10 * 1024 * 1024
/** 受け手がためる上限 (合計と件数)。超える分は受け始めない */
export const SHARE_FILES_MAX_BYTES = 50 * 1024 * 1024
export const SHARE_FILES_MAX_COUNT = 20
/** 1 通に載せる中身の大きさ */
export const SHARE_FILE_CHUNK_BYTES = 16 * 1024
/** 送り待ちがこれを超えたら、減るまで次を渡さない */
export const SHARE_FILE_BUFFER_BYTES = 256 * 1024
/** 送り待ちが減らず返事も来ないまま、失敗にするまでの秒数 */
export const SHARE_FILE_IDLE_SECONDS = 30
const NAME_MAX = 100
const DEFAULT_NAME = '受け取ったファイル'

/** 送っている (送り終えた) ファイルの様子 */
export interface ShareFileSend {
  name: string
  size: number
  percent: number
  status: 'sending' | 'done' | 'failed' | 'too-large'
}

/** 受け終わったファイル */
export interface ShareFile {
  name: string
  bytes: Uint8Array
  /** 受けた時刻 (ms) */
  at: number
}

/** 使うのは RTCDataChannel のこの部分だけ */
export type ShareFileChannel = Pick<RTCDataChannel, 'send' | 'bufferedAmount' | 'bufferedAmountLowThreshold' | 'onbufferedamountlow' | 'onmessage' | 'binaryType'>

/** 画面に出す大きさ */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** 送る側の画面に出す 1 行 */
export function shareFileStatusText(send: ShareFileSend): string {
  switch (send.status) {
    case 'sending': return `送っています... ${send.percent}%`
    case 'done': return '届きました'
    case 'failed': return '送れませんでした'
    case 'too-large': return '送れるのは 10 MB までです'
  }
}

/**
 * 相手が付けたファイル名から、パスの区切り・制御文字・文字の向きを変える文字を除き、長さを切る (拡張子は残す)。
 * 何も残らなければ既定の名前
 */
export function safeShareFileName(name: unknown): string {
  if (typeof name !== 'string') return DEFAULT_NAME
  const clean = name.replace(/[/\\\p{Cc}\u202A-\u202E\u2066-\u2069]/gu, '').trim()
  if (!clean.replace(/[.\s]/g, '')) return DEFAULT_NAME
  const chars = [...clean]
  if (chars.length <= NAME_MAX) return clean
  const ext = [.../\.[^.\s]{1,10}$/.exec(clean)?.[0] ?? '']
  return [...chars.slice(0, NAME_MAX - ext.length), ...ext].join('')
}

function parseMessage(data: unknown): Record<string, unknown> | null {
  if (typeof data !== 'string') return null
  try {
    const message: unknown = JSON.parse(data)
    return message && typeof message === 'object' ? message as Record<string, unknown> : null
  }
  catch { return null }
}

/** 送る側。様子が変わるたびに `onChange` を呼ぶ */
export function createShareFileSender(ch: ShareFileChannel, onChange: (send: ShareFileSend) => void) {
  let lastId = 0
  /** 送っている途中の 1 つ (無ければ null) */
  let current: { id: number, settle: (ok: boolean) => void, wake: () => void } | null = null

  ch.bufferedAmountLowThreshold = SHARE_FILE_BUFFER_BYTES
  ch.onbufferedamountlow = () => current?.wake()
  ch.onmessage = (event) => {
    const message = parseMessage(event.data)
    // 番号の違う返事は、時間切れにした前のファイルの分
    if (message?.type === 'done' && message.id === current?.id) current?.settle(message.ok === true)
  }

  /** 1 つ送る。途中のものがある間は何もしない */
  async function send(file: Pick<File, 'name' | 'size' | 'arrayBuffer'>): Promise<void> {
    if (current) return
    const { name, size } = file
    let passed = 0
    let percent = 0
    let settled = false
    let wake = () => {}
    const report = (status: ShareFileSend['status']) => onChange({ name, size, percent, status })
    const settle = (ok: boolean) => {
      settled = true
      current = null
      clearInterval(timer)
      if (ok) percent = 100
      report(ok ? 'done' : 'failed')
      // 送り待ちが減るのを待っている所を必ず起こす
      wake()
    }

    // 相手へ出ていった量が増えない秒数を数える。全体の時間では切らない (遅い回線でも進んでいれば続ける)
    let furthest = -1
    let idleSeconds = 0
    const timer = setInterval(() => {
      const out = passed - ch.bufferedAmount
      if (out > furthest) {
        furthest = out
        idleSeconds = 0
        updatePercent()
      }
      else if (++idleSeconds >= SHARE_FILE_IDLE_SECONDS) settle(false)
    }, 1000)
    function updatePercent() {
      percent = size ? Math.max(0, Math.floor((passed - ch.bufferedAmount) / size * 100)) : 0
      report('sending')
    }

    const id = ++lastId
    current = { id, settle, wake: () => wake() }
    report('sending')
    try {
      const bytes = await file.arrayBuffer()
      if (settled) return
      ch.send(JSON.stringify({ type: 'start', id, name, size }))
      for (let at = 0; at < bytes.byteLength; at += SHARE_FILE_CHUNK_BYTES) {
        if (ch.bufferedAmount > SHARE_FILE_BUFFER_BYTES) {
          await new Promise<void>((resolve) => { wake = resolve })
          if (settled) return
          updatePercent()
        }
        const chunk = bytes.slice(at, at + SHARE_FILE_CHUNK_BYTES)
        ch.send(chunk)
        passed += chunk.byteLength
      }
      ch.send(JSON.stringify({ type: 'end', id }))
    }
    catch {
      // ファイルが読めない・チャネルが閉じた
      if (!settled) settle(false)
    }
  }

  return {
    send,
    /** 途中のものがあれば失敗にする (切れた・つなぎ直した) */
    stop: () => current?.settle(false),
  }
}

export interface ShareFileReceiverOptions {
  /** いまためているファイル */
  stored: () => readonly ShareFile[]
  onFile: (file: ShareFile) => void
  /** ためる上限に当たって、受けずに断った */
  onFull: () => void
}

/** 受ける側。申告と違う大きさのファイルは全体を捨てる */
export function createShareFileReceiver(ch: ShareFileChannel, options: ShareFileReceiverOptions) {
  let current: { id: number, name: string, bytes: Uint8Array, received: number } | null = null

  function reply(id: number, ok: boolean) {
    try { ch.send(JSON.stringify({ type: 'done', id, ok })) }
    catch { /* もう閉じている。送る側は自分で失敗にする */ }
  }

  /** 途中のものを捨てて、失敗を返す */
  function abort() {
    if (!current) return
    const { id } = current
    current = null
    reply(id, false)
  }

  function start(message: Record<string, unknown>) {
    // 送る側は 1 つずつ送るので、途中で次の申告が来たら前のものは諦めている
    abort()
    const { id, size } = message
    if (!Number.isSafeInteger(id)) return
    if (!Number.isSafeInteger(size) || (size as number) < 0 || (size as number) > SHARE_FILE_MAX_BYTES) {
      return reply(id as number, false)
    }
    const stored = options.stored()
    const total = stored.reduce((sum, f) => sum + f.bytes.byteLength, size as number)
    if (stored.length >= SHARE_FILES_MAX_COUNT || total > SHARE_FILES_MAX_BYTES) {
      options.onFull()
      return reply(id as number, false)
    }
    current = { id: id as number, name: safeShareFileName(message.name), bytes: new Uint8Array(size as number), received: 0 }
  }

  function end() {
    if (!current) return
    if (current.received !== current.bytes.byteLength) return abort()
    const { id, name, bytes } = current
    current = null
    options.onFile({ name, bytes, at: Date.now() })
    reply(id, true)
  }

  ch.binaryType = 'arraybuffer'
  ch.onmessage = ({ data }) => {
    if (data instanceof ArrayBuffer) {
      if (!current) return
      if (current.received + data.byteLength > current.bytes.byteLength) return abort()
      current.bytes.set(new Uint8Array(data), current.received)
      current.received += data.byteLength
      return
    }
    const message = parseMessage(data)
    if (message?.type === 'start') start(message)
    else if (message?.type === 'end') end()
  }

  return {
    abort,
    /** もうこのチャネルから受けない */
    close() {
      abort()
      ch.onmessage = null
    },
  }
}
