import { isSysAdminScreenShareRoom } from '~/utils/it-tenko'

/**
 * システム管理者に見せる画面共有の部屋 (`screen-sys-`) の一覧を、システム管理者のログインの鍵で購読する。
 *
 * signaling はこの部屋を、鍵のテナントが一致するシステム管理者の鍵にだけ返す (鍵の無い一覧には出さない)。
 * だから運行管理者席の一覧 (`useActiveRooms`。鍵なし) とは別に、鍵を付けて購読する。
 * システム管理者タブ (`AdminDashboard` の知らせ) と画面共有を見る部品 (`ScreenShareAdminView target="sysadmin"`)
 * が同じ一覧を見るので、購読はアプリ全体で 1 本 (参照カウント)。
 *
 * 鍵 (ログイン) が無いあいだは繋がず、いつもの間隔で試し直す。
 */

/** 生存確認。signaling 側のアイドルタイムアウトより短く */
const PING_INTERVAL = 30000
/** 切断されたら待ってから張り直す */
const RECONNECT_DELAY = 3000

let ws: WebSocket | null = null
let pingTimer: ReturnType<typeof setInterval> | null = null
let reconnectTimer: ReturnType<typeof setTimeout> | null = null
let refCount = 0

export function useSysAdminScreenRooms() {
  const config = useRuntimeConfig()
  const { accessToken } = useAuth()
  const rooms = useState<string[]>('sysadmin-screen-rooms', () => [])

  const signalingHttpUrl = (config.public.signalingUrl as string).replace(/^wss/, 'https').replace(/^ws:/, 'http:')
  const signalingWsUrl = (config.public.signalingUrl as string).replace(/^https/, 'wss').replace(/^http:/, 'ws:')

  function setRooms(all: string[]) {
    rooms.value = all.filter(isSysAdminScreenShareRoom)
  }

  /** `GET /active-rooms` を鍵付きで 1 回。成功したら true */
  async function reload(): Promise<boolean> {
    const token = accessToken.value
    if (!token) return false
    try {
      const res = await fetch(`${signalingHttpUrl}/active-rooms?token=${encodeURIComponent(token)}`)
      if (!res.ok) return false
      setRooms((await res.json() as { rooms: string[] }).rooms)
      return true
    }
    catch {
      return false
    }
  }

  function connect() {
    reconnectTimer = null
    const token = accessToken.value
    if (!token) {
      reconnectTimer = setTimeout(connect, RECONNECT_DELAY)
      return
    }
    const socket = new WebSocket(`${signalingWsUrl}/watch-rooms?token=${encodeURIComponent(token)}`)
    ws = socket
    socket.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data as string) as { type?: string, rooms?: string[] }
        if (data.type === 'rooms_updated' && Array.isArray(data.rooms)) setRooms(data.rooms)
      }
      catch { /* 壊れた frame は捨てる */ }
    }
    socket.onopen = () => {
      pingTimer = setInterval(() => socket.send('ping'), PING_INTERVAL)
    }
    socket.onclose = () => {
      ws = null
      if (pingTimer) { clearInterval(pingTimer); pingTimer = null }
      // 自分で手放すときは drop() が先に handler を外すので、ここへは相手や回線が切ったときだけ来る
      reconnectTimer = setTimeout(connect, RECONNECT_DELAY)
    }
    socket.onerror = () => socket.close()
  }

  function drop() {
    if (pingTimer) { clearInterval(pingTimer); pingTimer = null }
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null }
    if (ws) {
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null
      ws.close()
      ws = null
    }
  }

  /** 購読を 1 つ増やす。最初の 1 つ目で WebSocket を張る */
  function start() {
    refCount += 1
    if (refCount === 1) connect()
  }

  /** 購読を 1 つ減らす。最後の 1 つが外れたら WebSocket を閉じる */
  function stop() {
    if (refCount === 0) return
    refCount -= 1
    if (refCount === 0) drop()
  }

  return {
    rooms: readonly(rooms),
    reload,
    start,
    stop,
    /** 部屋に入るときに付けるシステム管理者の鍵 (ログインしていなければ null) */
    token: () => accessToken.value,
  }
}
