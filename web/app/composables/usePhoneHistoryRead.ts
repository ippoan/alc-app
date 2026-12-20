/**
 * 携帯の中の着信履歴の「今すぐ取得」(頼む側)。どの PC の席からでも使える。
 *
 * 同じ会社の画面へ依頼を送り (`useActiveRooms` の WebSocket)、携帯の橋渡し (ESP32) をつないだ PC
 * (`usePhoneCallRecorder`) が Bluetooth で携帯から読んでサーバーに足し、進み具合を返す。
 */
import type { PhoneHistoryMessage, PhoneReadLog, RegisteredPhone } from '~/composables/useActiveRooms'

/** 依頼に返事が無ければ、つないだ PC が居ないとみなす */
export const PHONE_READ_ANSWER_MS = 5000
/** 進み具合がこれだけ途切れたら諦める (1 台の待ちは最長 40 秒。サーバーへ送るやり直しの分も見る) */
export const PHONE_READ_STALL_MS = 120_000

export function usePhoneHistoryRead() {
  const rooms = useActiveRooms()
  const isReading = ref(false)
  const message = ref<string | null>(null)
  /** 橋渡しに登録してある携帯 (どの PC の橋渡しでも。つないだ PC から届く) */
  const phones = ref<RegisteredPhone[]>([])
  /** 取得の記録 (新しい順) */
  const log = ref<PhoneReadLog[]>([])
  let timer: ReturnType<typeof setTimeout> | undefined

  function end(text: string): void {
    clearTimeout(timer)
    isReading.value = false
    message.value = text
  }

  function wait(ms: number, text: string): void {
    clearTimeout(timer)
    timer = setTimeout(() => end(text), ms)
  }

  function onMessage(m: PhoneHistoryMessage): void {
    if (m.action === 'phones') {
      // 橋渡しが 2 台以上の PC に分かれていても並ぶように足し合わせる
      phones.value = [...phones.value.filter(p => !m.phones.some(q => q.mac === p.mac)), ...m.phones]
      const key = (l: PhoneReadLog) => `${l.at} ${l.mac}`
      log.value = [...new Map([...log.value, ...m.log].map(l => [key(l), l])).values()]
        .sort((a, b) => key(b).localeCompare(key(a))).slice(0, 100)
      return
    }
    if (m.action !== 'state' || !isReading.value) return
    if (m.state === 'reading') {
      message.value = m.left ? `携帯から読んでいます (残り ${m.left} 台)` : '携帯から読んでいます'
      wait(PHONE_READ_STALL_MS, '携帯から読み終わりませんでした')
    }
    else if (m.state === 'busy') end('携帯が着信中・通話中のため読めませんでした')
    else if (m.state === 'failed') end('携帯から読めませんでした。携帯が近くにあり、Bluetooth がオンかを確かめてください')
    else end(m.failed ? `取得しました (${m.failed} 台は読めませんでした)` : '取得しました')
  }

  /** 読ませる (`mac` が null なら全部の携帯) */
  function read(mac: string | null): void {
    isReading.value = true
    message.value = '携帯の橋渡しをつないだ PC に頼んでいます'
    wait(PHONE_READ_ANSWER_MS, '携帯の橋渡し (ATOM) をつないだ PC が見つかりません')
    rooms.sendPhoneHistory({ action: 'read', mac })
  }

  const off = rooms.onPhoneHistory(onMessage)
  onMounted(rooms.start)
  // つながったら一覧を聞く (切れてつなぎ直したときも)
  const stopList = watch(rooms.isWatching, (on) => {
    if (!on) return
    phones.value = []
    rooms.sendPhoneHistory({ action: 'list' })
  }, { immediate: true })
  onUnmounted(() => {
    clearTimeout(timer)
    stopList()
    off()
    rooms.stop()
  })

  return { isReading: readonly(isReading), message: readonly(message), phones: computed(() => phones.value), log: computed(() => log.value), read }
}
