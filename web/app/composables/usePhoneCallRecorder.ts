/**
 * 携帯への電話の着信を、サーバーの着信履歴 (`/api/tenko/phone-calls`) に自動で残す。トップ画面 (`pages/index.vue`) で 1 回だけ呼ぶ。
 *
 * 着信ごとに、鳴り始め・番号・出た・終わったのたびに同じ id で送る (サーバーは空いている欄だけを埋めるので、送り直しても壊れない)。
 * 携帯の中の履歴も読むたびに送り、この画面が動いていなかった間・送れなかった着信をサーバーが足す。
 *
 * 履歴の「今すぐ取得」(`usePhoneHistoryRead`) の相手もここ: ほかの PC の席からの依頼を受けて携帯の橋渡しに読ませ、
 * サーバーへ送り終えてから「終わった」を返す。
 */
import { putPhoneCall, sendPhoneHistory } from '~/utils/api'
import type { PhoneCallRecord, PhoneReadProgress } from '~/composables/usePhoneBridgeSerial'

/** 送れなかったときにやり直す間隔と回数。これで届かない分は、次に履歴を読んだときに埋まる */
export const PHONE_RECORD_RETRY_MS = 10_000
const RETRY_MAX = 6

/** 履歴が増えた・変わった回数 (一覧が読み直す合図。アプリ全体で 1 つ) */
const changes = ref(0)
export function usePhoneCallChanges() {
  return readonly(changes)
}

export function usePhoneCallRecorder(): void {
  const serial = usePhoneBridgeSerial()
  let stopped = false

  async function send(what: string, fn: () => Promise<unknown>): Promise<void> {
    for (let i = 0; i < RETRY_MAX && !stopped; i++) {
      try {
        await fn()
        changes.value += 1
        return
      }
      catch (e) {
        // 消した着信への送り直しは 404 で断られる。やり直さない
        const status = (e as { status?: number } | null)?.status
        console.warn(`[PHONE] 着信履歴を送れませんでした (${what}) status=${status ?? '-'}`)
        if (status === 404 || status === 400) return
        await new Promise(resolve => setTimeout(resolve, PHONE_RECORD_RETRY_MS))
      }
    }
  }

  const { onCall, onHistory, onRead } = serial
  const rooms = useActiveRooms()
  /** 今の読み取りで、サーバーへ送っている途中の履歴と、読めなかった台数 */
  let sending: Promise<void>[] = []
  let failed = 0

  const off = [
    onCall(({ id, ...call }: PhoneCallRecord) => void send('call', () => putPhoneCall(id, call))),
    onHistory((mac, items) => { sending.push(send('history', () => sendPhoneHistory(mac, items))) }),
    onRead((_key, p) => void report(p)),
    rooms.onPhoneHistory((m) => {
      if (m.action === 'list') return publishPhones()
      // ほかの PC が読み終えた。この画面の一覧も読み直す
      if (m.action === 'state' && m.state === 'done') changes.value += 1
      if (m.action !== 'read') return
      const results = serial.bridges.value.map(b => serial.readHistory(b.key, m.mac))
      if (results.includes('reading')) rooms.sendPhoneHistory({ action: 'state', state: 'reading', left: 0, failed: 0 })
      else if (results.includes('busy')) rooms.sendPhoneHistory({ action: 'state', state: 'busy', left: 0, failed: 0 })
      // 橋渡しの無い PC は黙っている (つないだ PC が答える)
    }),
  ]

  /** 登録済みの携帯と最後の結果を、同じ会社の席へ知らせる (橋渡しの無い PC は黙っている) */
  function publishPhones(): void {
    const { value: bridges } = serial.bridges
    if (bridges.length === 0) return
    rooms.sendPhoneHistory({
      action: 'phones',
      phones: bridges.flatMap(b => b.phones.map(mac => ({ mac, code: b.results[mac]?.code ?? null, count: b.results[mac]?.count ?? 0 }))),
    })
  }
  const stopPhones = watch(() => serial.bridges.value.map(b => b.phones.join()).join(), publishPhones)

  async function report(p: PhoneReadProgress): Promise<void> {
    if (p.state === 'reading') return rooms.sendPhoneHistory({ action: 'state', state: 'reading', left: p.left, failed: 0 })
    failed += p.failed
    // ESP32 が 2 台以上なら、全部読み終えてから知らせる
    if (serial.bridges.value.some(b => b.isReading)) return
    const [waiting, count] = [sending, failed]
    sending = []
    failed = 0
    await Promise.all(waiting)
    if (stopped) return
    publishPhones()
    rooms.sendPhoneHistory({ action: 'state', state: p.state, left: 0, failed: count })
  }

  // 橋渡しをつないだ PC は、どの画面を開いていても依頼を受けられるように見張る
  let watching = false
  const stopWatch = watch(() => serial.bridges.value.length > 0, (on) => {
    if (on === watching) return
    watching = on
    if (on) rooms.start()
    else rooms.stop()
  }, { immediate: true })

  onUnmounted(() => {
    stopped = true
    stopWatch()
    stopPhones()
    if (watching) rooms.stop()
    off.forEach(fn => fn())
  })
}
