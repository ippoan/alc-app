import type { Ref } from 'vue'

/**
 * 拠点のカメラが IDIS の録画機 (NVR) のチャンネルなら、その録画をこのタイルの映像のまま再生して見る (alc-cam の host 0.5.11〜)。
 * 映像と同じ PeerConnection のデータチャネル `ptz` の `type: "rec"` で host に直接頼む (拡張・cam-room は通らない)。
 * host は自分の分の映像だけを録画に切り替える (同じカメラを見ている他の人はライブのまま)。
 * メッセージは alc-cam の `docs/host-protocol.md` の「録画の再生」。
 *
 * - host はチャネルが開くと `caps` (`channel` = CH 番号) を送ってくる。届かない (NVR のチャンネルでない・古い host) なら `caps` は null
 * - `loadDays()` → `days` (新しい順)、`loadDay(date)` → `hours` (24 個の録画の有無)
 * - `play(from)` で再生 (`playing` / `pos`)、`live()` でライブに戻す。録画の終わり・失敗では host がライブに戻して `message` に理由
 * - 時刻は録画機の時計
 */
export interface CamRecCaps {
  channel: number
}

interface RecEvent {
  type?: string
  event?: string
  channel?: number
  days?: unknown
  date?: string
  hours?: unknown
  state?: string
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

  function reset() {
    caps.value = null
    days.value = null
    day.value = ''
    hours.value = null
    loading.value = ''
    playing.value = false
    pos.value = ''
    message.value = ''
  }

  function onMessage(ev: MessageEvent) {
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
        caps.value = { channel: Number(msg.channel) || 0 }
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
        pos.value = playing.value ? (msg.from ?? '') : ''
        message.value = msg.message ?? ''
        return
      case 'pos':
        if (playing.value && msg.time) pos.value = msg.time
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
    send({ action: 'play', from })
  }

  function live() {
    send({ action: 'live' })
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
    pos: readonly(pos),
    message: readonly(message),
    loadDays,
    loadDay,
    play,
    live,
  }
}
