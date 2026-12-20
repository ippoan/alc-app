/**
 * signaling の room 一覧 (= 端末が繋いでいる部屋) を、アプリ全体で 1 本だけ購読する singleton。
 *
 * 初期取得は `GET /active-rooms`、以後の更新は `/watch-rooms` の WebSocket で受ける。
 * 遠隔点呼モニターと画面共有モニターが同じ一覧を見るため、画面ごとに WebSocket を
 * 張ると signaling 側の接続が画面数だけ増える。ここに畳んで 1 本にする。
 *
 * start/stop は参照カウント: 運行管理者ダッシュボード (親) と子画面が同時に持つので、
 * 子が unmount しても親が持っているあいだは WebSocket を落とさない。落とすと
 * 「signaling 切断」を見張っている側が誤検知する。
 *
 * **dev端末 (運行管理者席の鍵に dev の印がある) だけ**、運行管理者席の鍵のトークンを
 * `?token=` で付ける (Refs ippoan/alc-app#387)。signaling はそれを見て dev の部屋だけを返す。
 * 取れなければ**繋がない**。印が無い席は `useSignalingToken` が選んだ鍵 (ログイン・席の鍵・キオスクの鍵) を付ける。
 * signaling は鍵の無い接続を断り、同じ会社の部屋だけを返すので、こちらも取れなければ繋がずに試し直す
 * (ログインした・席の鍵が取れるようになったら、待たずに繋ぐ)。
 *
 * **印は購読を張った後に変わることがある** (鍵のトークンを 1 度取ったときに立つ)。張った時の軸
 * (token 付き / なし) と今の印が食い違ったら、一覧を空にして張り直す — 古い軸の部屋を
 * 着信として数えないため。印が無い端末ではイベントが出ないので、張り直しは 1 度も走らない。
 *
 * ## 着信として数える部屋 (`callingRooms`)
 *
 * 「着信中か」の判定はここ 1 か所 (警告デバイスの `call=1` と `ManagerAlarmBar` の表示が読む)。
 * 管理者がどの部屋にも入っておらず、**対応を終えてもいない**部屋だけを数える。
 * 対応を終えた部屋 (`markHandled`) は部屋の種別で違う:
 * - **点呼の部屋** (遠隔点呼・IT点呼) = **運行管理者の判定を保存できた**部屋。判定せずに通話を
 *   閉じた・画面を離れた・通信が切れて落ちた部屋は、部屋が残っている限り数え続ける
 *   (判定が付いていないのに黙らせない)。
 * - **画面共有の部屋** = **運行管理者が視聴を始めた**部屋。視聴をやめても数え直さない
 *   (その席ではもう鳴らない)。画面共有を見ている間も、点呼の着信は今までどおり数える
 *   (`setJoined` は使わない — 立てると全種別の着信が黙る)。
 *
 * - **システム管理者に見せる画面共有の部屋** (`screen-sys-`) = 最初から数えない。見るのはシステム管理者
 *   タブ (`SysAdminScreenShareNotice`) で、席の警告デバイスを鳴らす相手ではない。
 *
 * どちらも、相手が画面を閉じて部屋が消えるまで一覧に残るが、もう着信ではない。一覧から消えたら
 * 印も消えるので、同じ id の部屋が後で再び現れたら新しい着信として数える。
 */
import { DEV_DEVICE_MARK_EVENT, devSignalingToken, isDevDevice, lastDeviceId } from '~/utils/token-selection'
import { kioskDeviceIdFromSub } from '~/utils/kiosk-remote'
import { deskSeatId } from '~/utils/desk-session'
import { isSysAdminScreenShareRoom } from '~/utils/it-tenko'

/** 生存確認。signaling 側のアイドルタイムアウトより短く */
const PING_INTERVAL = 30000
/** 切断されたら待ってから張り直す */
const RECONNECT_DELAY = 3000
/** 鍵が取れなかったら待ってから試し直す (開発用の印の無い席。鍵の機体の無い PC で試し続けるので長め) */
const NO_TOKEN_RETRY_DELAY = 10_000
/** 画面を開いた直後に鍵がまだ取れないとき、購読が繋がるのを待つ上限 (USB の端末が繋がるまで数秒かかる) */
export const RELOAD_WAIT_MS = 15_000

/** 橋渡しに登録した携帯と、最後の読み取りの結果 (`code` null = まだ読んでいない、0 = 成功。`at` = 読み終えた時刻) */
export interface RegisteredPhone { mac: string, code: number | null, count: number, at: string | null }
/** 取得の記録 1 行 (`added` = サーバーに新しく増えた件数、`auto` = 5 分おきの取得) */
export interface PhoneReadLog extends RegisteredPhone { added: number, auto: boolean }
/** 携帯の着信履歴の「取得」の知らせ (席 → 携帯の橋渡しをつないだ PC が `list`・`read`、その逆が `phones`・`state`) */
export type PhoneHistoryMessage
  = | { action: 'list' }
    | { action: 'read', mac: string | null }
    | { action: 'phones', phones: RegisteredPhone[], log: PhoneReadLog[] }
    | { action: 'state', state: 'reading' | 'done' | 'failed' | 'busy', left: number, failed: number }
const phoneHistoryListeners = new Set<(m: PhoneHistoryMessage) => void>()

/** 購読は 1 本なので module スコープで持つ (start/stop は client でしか呼ばれない) */
let ws: WebSocket | null = null
let pingTimer: ReturnType<typeof setInterval> | null = null
let reconnectTimer: ReturnType<typeof setTimeout> | null = null
let refCount = 0
// dev端末がトークンを待つあいだに stop() や次の connect() が来たら、待っていた古い方は
// WebSocket を作らない (二重に張らない)
let connectGeneration = 0
/** いまの購読を張った時の軸 (運行管理者席の鍵に dev の印が在ったか) */
let subscribedAsDev = false
/** 印の変化を聞く関数。最初の start() が入れ、最後の stop() が外す */
let markListener!: () => void
/** 名乗る席 (`deskSeatId`) と、使える鍵の変化の見張り。最初の start() が入れ、最後の stop() が止める */
let stopSeatWatch!: () => void

export function useActiveRooms() {
  const config = useRuntimeConfig()
  const { accessToken } = useAuth()
  const { loginToken, getSignalingToken } = useSignalingToken()

  const activeRooms = useState<string[]>('active-rooms', () => [])
  /** WebSocket が open かどうか */
  const isWatching = useState<boolean>('active-rooms-watching', () => false)
  /** 運行管理者が今どの room に入っているか (未参加は null) */
  const joinedRoomId = useState<string | null>('active-rooms-joined', () => null)
  /** 対応を終えた部屋 (点呼は判定を保存できた・画面共有は視聴を始めた)。常に一覧に在る id だけを持つ */
  const handledRooms = useState<string[]>('active-rooms-handled', () => [])
  const callingRooms = computed(() => joinedRoomId.value !== null
    ? []
    : activeRooms.value.filter(id => !handledRooms.value.includes(id) && !isSysAdminScreenShareRoom(id)))

  const signalingHttpUrl = (config.public.signalingUrl as string).replace(/^wss/, 'https').replace(/^ws:/, 'http:')
  const signalingWsUrl = (config.public.signalingUrl as string).replace(/^https/, 'wss').replace(/^http:/, 'ws:')

  /**
   * この席の運行管理者席の鍵の ID (`alarm-<指紋>`) を `seat=` で名乗る。signaling は、システム管理者の
   * 「テスト着信」がこの席を宛先にした部屋 (`seat-test-`) を、名乗った席の一覧にだけ出す。
   * 鍵の ID はこのブラウザで最後に取れた運行管理者席のトークンの sub (新しくは取りに行かない)。
   * 一度も取れていない席は名乗らない。点呼受付のログインを保っている PC は、その PC の席 (`deskSeatId`) を名乗る
   */
  function withSeat(query: string): string {
    const seat = deskSeatId.value ?? kioskDeviceIdFromSub(lastDeviceId('manager-device'))
    if (!seat) return query
    return `${query}&seat=${encodeURIComponent(seat)}`
  }

  /** 鍵を query にする (取れなければ throw)。dev端末は運行管理者席の鍵だけを使う */
  async function tokenQuery(asDev: boolean): Promise<string> {
    const token = asDev
      ? await devSignalingToken(useManagerDeviceToken().getManagerJwt)
      : await getSignalingToken('admin')
    if (!token) throw new Error('no signaling token')
    return `?token=${encodeURIComponent(token)}`
  }

  /** 一覧を差し替える (ここ 1 か所)。一覧から消えた部屋は「対応を終えた」の印も消す */
  function setRooms(rooms: string[]) {
    activeRooms.value = rooms
    handledRooms.value = handledRooms.value.filter(id => rooms.includes(id))
  }

  /** 購読が繋がったら true (一覧は繋がった直後に届く)。誰も購読していない・待っても繋がらなければ false */
  function waitWatching(): Promise<boolean> {
    if (isWatching.value || refCount === 0) return Promise.resolve(isWatching.value)
    return new Promise((resolve) => {
      const done = (ok: boolean) => {
        clearTimeout(timer)
        off()
        resolve(ok)
      }
      const timer = setTimeout(() => done(false), RELOAD_WAIT_MS)
      const off = watch(isWatching, on => on && done(true), { flush: 'sync' })
    })
  }

  /**
   * `GET /active-rooms` を 1 回。成功したら true (エラー文言は画面ごとに違うので投げない)。
   * 鍵がまだ取れないときは、すぐ失敗にせず購読が繋がるのを待つ ({@link RELOAD_WAIT_MS}) — 画面を開いた直後は
   * 席の端末が USB で繋がり切っておらず、後で繋がっても失敗の表示だけが残っていた
   */
  async function reload(): Promise<boolean> {
    const asDev = isDevDevice('manager-device')
    let query: string
    try {
      query = await tokenQuery(asDev)
    }
    catch {
      return waitWatching()
    }
    try {
      const res = await fetch(`${signalingHttpUrl}/active-rooms${withSeat(query)}`)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = await res.json() as { rooms: string[] }
      // 待つあいだに印が変わった = 古い軸の一覧。捨てる (張り直しの側が取り直す)
      if (asDev !== isDevDevice('manager-device')) return false
      setRooms(data.rooms)
      return true
    }
    catch {
      return false
    }
  }

  function connect() {
    reconnectTimer = null
    subscribedAsDev = isDevDevice('manager-device')
    const login = subscribedAsDev ? null : loginToken()
    if (login) {
      connectGeneration += 1
      openSocket(`${signalingWsUrl}/watch-rooms${withSeat(`?token=${encodeURIComponent(login)}`)}`)
      return
    }
    void connectWithDeviceKey(subscribedAsDev)
  }

  /** 端末の鍵を取ってから繋ぐ。取れなければ WebSocket を作らず、間隔をおいて試し直す */
  async function connectWithDeviceKey(asDev: boolean) {
    const generation = ++connectGeneration
    let query: string | null = null
    try {
      query = await tokenQuery(asDev)
    }
    catch { /* 下で試し直しに回す */ }
    // 待つあいだに stop() された / 次の connect() が始まった
    if (generation !== connectGeneration) return
    if (query === null) {
      reconnectTimer = setTimeout(connect, asDev ? RECONNECT_DELAY : NO_TOKEN_RETRY_DELAY)
      return
    }
    openSocket(`${signalingWsUrl}/watch-rooms${withSeat(query)}`)
  }

  function openSocket(url: string) {
    const socket = new WebSocket(url)
    ws = socket

    socket.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data)
        if (data.type === 'rooms_updated') {
          setRooms(data.rooms)
        }
        else if (data.type === 'phone_history') {
          for (const fn of phoneHistoryListeners) fn(data)
        }
      }
      catch { /* 壊れた frame は捨てる */ }
    }

    socket.onopen = () => {
      isWatching.value = true
      pingTimer = setInterval(() => socket.send('ping'), PING_INTERVAL)
    }

    socket.onclose = () => {
      isWatching.value = false
      ws = null
      if (pingTimer) { clearInterval(pingTimer); pingTimer = null }
      // ここへ来るのは相手や回線が切ったときだけ (自分で手放すときは dropSocket が先に
      // handler を外す) = 使っている画面が残っているので張り直す
      reconnectTimer = setTimeout(connect, RECONNECT_DELAY)
    }

    socket.onerror = () => {
      socket.close()
    }
  }

  /** 「今すぐ取得」の知らせを、同じ会社のほかの画面と、この画面の中の両方へ渡す */
  function sendPhoneHistory(message: PhoneHistoryMessage): void {
    if (isWatching.value) ws?.send(JSON.stringify({ type: 'phone_history', ...message }))
    for (const fn of phoneHistoryListeners) fn(message)
  }

  function onPhoneHistory(fn: (m: PhoneHistoryMessage) => void): () => void {
    phoneHistoryListeners.add(fn)
    return () => phoneHistoryListeners.delete(fn)
  }

  /** 張ってある (または張ろうとしている) 購読を手放す。参照カウントは触らない */
  function dropSocket() {
    connectGeneration += 1
    if (pingTimer) { clearInterval(pingTimer); pingTimer = null }
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null }
    if (ws) {
      // 閉じた後に遅れて届く close や frame で、次に張った側の状態を壊さない
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null
      ws.close()
      ws = null
    }
    isWatching.value = false
  }

  /**
   * 印が変わった (`DEV_DEVICE_MARK_EVENT`)。張った時の軸と食い違っていれば張り直す。
   * イベントは他の種類の鍵 (キオスク・測定台) の印でも出るので、軸が同じなら何もしない
   */
  function onDevMarkChanged() {
    if (isDevDevice('manager-device') === subscribedAsDev) return
    dropSocket()
    // 張り直すまでの間、古い軸の部屋を着信として数えない
    setRooms([])
    connect()
    void reload()
  }

  /** 購読を 1 つ増やす。最初の 1 つ目で WebSocket を張る */
  function start() {
    refCount += 1
    if (refCount > 1) return
    markListener = onDevMarkChanged
    window.addEventListener(DEV_DEVICE_MARK_EVENT, markListener)
    // 最初に呼んだ画面が消えても続くよう、component から切り離す
    const scope = effectScope(true)
    scope.run(() => watch(deskSeatId, () => {
      dropSocket()
      connect()
      void reload()
    }))
    // 使える鍵が増えた (ログインした・席の鍵が取れるようになった): 繋げずに待っていたなら、すぐ繋ぐ
    scope.run(() => watch([accessToken, useManagerDeviceToken().managerJwtRecoveredCount], () => {
      if (ws) return
      dropSocket()
      connect()
    }))
    stopSeatWatch = () => scope.stop()
    connect()
  }

  /** 購読を 1 つ減らす。最後の 1 つが外れたら WebSocket を閉じる */
  function stop() {
    if (refCount === 0) return
    refCount -= 1
    if (refCount > 0) return

    window.removeEventListener(DEV_DEVICE_MARK_EVENT, markListener)
    stopSeatWatch()
    dropSocket()
  }

  function setJoined(roomId: string | null) {
    joinedRoomId.value = roomId
  }

  /**
   * その部屋を「対応を終えた」として着信から外す。**呼ぶのは、点呼の部屋なら判定の保存が
   * 成功したとき (通話を抜けただけでは呼ばない)、画面共有の部屋なら視聴を始めたときだけ。**
   * 一覧に無い id は印にしない — 残すと、同じ id の部屋が後で現れたときに鳴らなくなる
   */
  function markHandled(roomId: string) {
    if (activeRooms.value.includes(roomId) && !handledRooms.value.includes(roomId)) {
      handledRooms.value = [...handledRooms.value, roomId]
    }
  }

  return {
    activeRooms: readonly(activeRooms),
    isWatching: readonly(isWatching),
    joinedRoomId: readonly(joinedRoomId),
    callingRooms,
    start,
    stop,
    setJoined,
    markHandled,
    reload,
    sendPhoneHistory,
    onPhoneHistory,
  }
}
