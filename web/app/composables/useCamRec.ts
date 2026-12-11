import type { Ref } from 'vue'

/**
 * 拠点のカメラが IDIS の録画機 (NVR) のチャンネルなら、その録画をこのタイルの映像のまま再生して見る (alc-cam の host 0.5.11〜)。
 * 映像と同じ PeerConnection のデータチャネル `ptz` の `type: "rec"` で host に直接頼む (拡張・cam-room は通らない)。
 * host は自分の分の映像だけを録画に切り替える (同じカメラを見ている他の人はライブのまま)。
 * メッセージは alc-cam の `docs/host-protocol.md` の「録画の再生」。
 *
 * - host はチャネルが開くと `caps` (`channel` = CH 番号、カメラの SD なら `source: "sd"`) を送ってくる。届かない
 *   (録画機のチャンネルでも SD の読めるカメラでもない・古い host) なら `caps` は null
 * - SD はファイルを読み込むまで映像が出ない。その間の知らせ (`note`) は `message` に出し、映像の位置が来たら消す
 * - `loadDays()` → `days` (新しい順)、`loadDay(date)` → `hours` (24 個の録画の有無)
 * - `play(from)` で再生 (`playing` / `pos`)、`live()` でライブに戻す。録画の終わり・失敗では host がライブに戻して `message` に理由
 * - `download(from, to)` で MP4 を取り出す (alc-cam の host 0.5.12〜)。host が録画機から MP4 を作って同じチャネルにバイナリで流し、
 *   受け取り終えたらこの PC に保存する (`dl`。サーバーは通らない)。`cancelDownload()` で止める
 * - 時刻は録画機の時計
 */
export interface CamRecDownload {
  state: 'fetching' | 'sending' | 'done' | 'error'
  /** 録画機から読んだところ (fetching) */
  time?: string
  frames?: number
  /** MP4 の名前と大きさ (sending 以降) */
  name?: string
  size?: number
  /** 受け取ったバイト数 (sending) */
  received?: number
  message?: string
}
export interface CamRecCaps {
  /** IDIS の録画機の CH 番号 (SD なら 0) */
  channel: number
  /** 録画の出どころ: IDIS の録画機 / カメラの SD (TS-NS320W 系、alc-cam の host 0.5.13〜) */
  source: 'nvr' | 'sd'
  /** カメラは答えたが SD が読めない理由 (host 0.5.15〜。あれば「録画: 使えません」と出す) */
  unavailable: string
}

interface RecEvent {
  type?: string
  event?: string
  channel?: number
  source?: string
  unavailable?: string
  days?: unknown
  date?: string
  hours?: unknown
  state?: string
  name?: string
  size?: number
  frames?: number
  from?: string
  time?: string
  message?: string
}

export function useCamRec(channel: Readonly<Ref<RTCDataChannel | null>>) {
  const caps = ref<CamRecCaps | null>(null)
  const days = ref<string[] | null>(null)
  const day = ref('')
  const hours = ref<boolean[] | null>(null)
  const loading = ref<'' | 'days' | 'day'>('')
  const playing = ref(false)
  /** 再生中の位置 (録画機の時計。`YYYY-MM-DD HH:MM:SS`) */
  const pos = ref('')
  /** 失敗・終わりの理由 */
  const message = ref('')
  /** 再生を頼んでから最初の映像の位置が来るまで (録画を読み込み中。くるくるを出す) */
  const buffering = ref(false)
  const dl = ref<CamRecDownload | null>(null)
  let chunks: ArrayBuffer[] = []
  /** 受け取ったバイト数 (sending の間) */
  let received = 0

  function reset() {
    caps.value = null
    days.value = null
    day.value = ''
    hours.value = null
    loading.value = ''
    playing.value = false
    pos.value = ''
    message.value = ''
    buffering.value = false
    dl.value = null
    chunks = []
  }

  /** 受け取り終えた MP4 をこの PC に保存する (ブラウザのダウンロード) */
  function save(name: string) {
    const url = URL.createObjectURL(new Blob(chunks, { type: 'video/mp4' }))
    chunks = []
    const a = document.createElement('a')
    a.href = url
    a.download = name
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }

  function onDl(msg: RecEvent) {
    if (msg.state === 'sending') {
      chunks = []
      received = 0
      dl.value = { state: 'sending', name: msg.name, size: msg.size, frames: msg.frames, received }
    }
    else if (msg.state === 'done' && dl.value?.state === 'sending') {
      save(dl.value.name ?? 'recording.mp4')
      dl.value = { ...dl.value, state: 'done' }
    }
    else if (msg.state === 'fetching') {
      dl.value = { state: 'fetching', time: msg.time ?? msg.from, frames: msg.frames ?? 0 }
    }
    else if (msg.state === 'error') {
      chunks = []
      dl.value = { state: 'error', message: msg.message ?? '失敗しました' }
    }
  }

  async function onBinary(data: ArrayBuffer | Blob) {
    if (dl.value?.state !== 'sending') return
    const buf = data instanceof Blob ? await data.arrayBuffer() : data
    chunks.push(buf)
    received += buf.byteLength
    dl.value = { ...dl.value, received }
  }

  function onMessage(ev: MessageEvent) {
    // 取り出した MP4 の中身 (バイナリ)
    if (ev.data instanceof ArrayBuffer || (typeof Blob !== 'undefined' && ev.data instanceof Blob)) {
      void onBinary(ev.data)
      return
    }
    let msg: RecEvent
    try {
      msg = JSON.parse(String(ev.data))
    }
    catch {
      return
    }
    if (msg?.type !== 'rec') return
    switch (msg.event) {
      case 'caps':
        caps.value = { channel: Number(msg.channel) || 0, source: msg.source === 'sd' ? 'sd' : 'nvr', unavailable: msg.unavailable ?? '' }
        return
      case 'days':
        loading.value = ''
        days.value = Array.isArray(msg.days) ? msg.days.filter((d): d is string => typeof d === 'string') : []
        return
      case 'day':
        loading.value = ''
        day.value = msg.date ?? day.value
        hours.value = Array.isArray(msg.hours) ? Array.from({ length: 24 }, (_, h) => (msg.hours as unknown[])[h] === true) : []
        return
      case 'state':
        playing.value = msg.state === 'playing'
        buffering.value = playing.value
        pos.value = playing.value ? (msg.from ?? '') : ''
        message.value = msg.message ?? ''
        return
      case 'dl':
        onDl(msg)
        return
      case 'pos':
        if (playing.value && msg.time) {
          pos.value = msg.time
          message.value = ''
          buffering.value = false
        }
        return
      case 'note':
        message.value = msg.message ?? ''
        return
      case 'error':
        loading.value = ''
        message.value = msg.message ?? '失敗しました'
    }
  }

  watch(channel, (ch, old) => {
    old?.removeEventListener('message', onMessage)
    old?.removeEventListener('close', reset)
    reset()
    ch?.addEventListener('message', onMessage)
    ch?.addEventListener('close', reset)
  }, { immediate: true, flush: 'sync' })

  function send(msg: Record<string, unknown>): boolean {
    const ch = channel.value
    if (ch?.readyState !== 'open') return false
    ch.send(JSON.stringify({ type: 'rec', ...msg }))
    message.value = ''
    return true
  }

  function loadDays() {
    if (send({ action: 'days' })) loading.value = 'days'
  }

  function loadDay(date: string) {
    hours.value = null
    if (send({ action: 'day', date })) {
      day.value = date
      loading.value = 'day'
    }
  }

  /** `from`: `YYYY-MM-DDTHH:MM[:SS]` */
  function play(from: string) {
    if (send({ action: 'play', from })) buffering.value = true
  }

  function live() {
    send({ action: 'live' })
  }

  /** `from` / `to`: `YYYY-MM-DDTHH:MM[:SS]` (1 回 2 時間まで) */
  function download(from: string, to: string) {
    if (send({ action: 'download', from, to })) dl.value = { state: 'fetching', time: from.replace('T', ' '), frames: 0 }
  }

  function cancelDownload() {
    send({ action: 'download_cancel' })
  }

  onUnmounted(() => {
    channel.value?.removeEventListener('message', onMessage)
    channel.value?.removeEventListener('close', reset)
  })

  return {
    caps: readonly(caps),
    days: readonly(days),
    day: readonly(day),
    hours: readonly(hours),
    loading: readonly(loading),
    playing: readonly(playing),
    buffering: readonly(buffering),
    pos: readonly(pos),
    message: readonly(message),
    dl: readonly(dl),
    loadDays,
    loadDay,
    play,
    live,
    download,
    cancelDownload,
  }
}
