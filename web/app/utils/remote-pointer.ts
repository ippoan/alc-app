/**
 * 画面共有のマウス。管理者が画面共有の映像の上でマウスを動かす・押すと、共有している PC の本物のカーソルが動き、
 * 左クリックされる (押した所に波紋)。
 *
 * 道筋: 管理者の画面 (`ScreenShareAdminView`) → 画面共有のデータチャネル `chat` の `{type:'pointer', pointer}` →
 * 拠点 PC の画面共有のアプリ (`ScreenShareApp`) → 見えない iframe (`/share-key.html`。鍵と同じ道) →
 * BroadcastChannel → 同じ PC の alc の画面 (`useShareKeyResponder`) → 拡張 alc-cam の `cam_pointer` → host がカーソルを動かし押す
 * (Windows。alc-cam 0.5.3〜)。
 *
 * `pointer` の形は alc-cam の `docs/host-protocol.md`「画面共有のマウス」:
 * `{t:'move'|'click', x, y}` (共有画面に対する割合 0..1) / `{t:'hide'}` (host はカーソルに何もしない)。
 */

export type RemotePointer =
  | { t: 'move' | 'click', x: number, y: number }
  | { t: 'hide' }
  /** ホイール (下 = 正)。USB でつないだ携帯の共有だけが使う (`PhoneShare`)。PC の拡張へは渡さない */
  | { t: 'wheel', x: number, y: number, d: number }

/** move の最短の間 (30Hz)。host も同じ間隔に間引く */
export const POINTER_GAP_MS = 33

/** wheel の最短の間 */
export const WHEEL_GAP_MS = 60

/** 受けた値がポインタの形か (中継の途中で形の違うものは捨てる) */
export function isRemotePointer(v: unknown): v is RemotePointer {
  const p = v as { t?: unknown, x?: unknown, y?: unknown } | null
  if (!p || typeof p !== 'object') return false
  if (p.t === 'hide') return true
  if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return false
  return p.t === 'move' || p.t === 'click' || (p.t === 'wheel' && Number.isFinite((p as { d?: unknown }).d))
}

/**
 * object-fit: contain の `<video>` の中のマウスの位置 → 映像 (= 共有している画面) に対する割合。黒帯の上・映像の外は null。
 * 式は alc-cam の `crates/cam-pointer` の `contain` と同じ。小数 4 桁に丸める (1920px の画面で 0.2px)
 */
export function containPos(
  video: { videoWidth: number, videoHeight: number },
  rect: { left: number, top: number, width: number, height: number },
  clientX: number,
  clientY: number,
): { x: number, y: number } | null {
  const { videoWidth: cw, videoHeight: ch } = video
  if (!cw || !ch || !rect.width || !rect.height) return null
  const scale = Math.min(rect.width / cw, rect.height / ch)
  const dw = cw * scale
  const dh = ch * scale
  const x = (clientX - rect.left - (rect.width - dw) / 2) / dw
  const y = (clientY - rect.top - (rect.height - dh) / 2) / dh
  if (x < 0 || x > 1 || y < 0 || y > 1) return null
  return { x: Math.round(x * 1e4) / 1e4, y: Math.round(y * 1e4) / 1e4 }
}

export interface PointerSender {
  /** マウスが映像の上で動いた (null = 黒帯の上・外 → 出していれば hide) */
  move: (p: { x: number, y: number } | null) => void
  click: (p: { x: number, y: number } | null) => void
  /** ホイールを回した (向きだけ使う。{@link WHEEL_GAP_MS} より細かい分は捨てる) */
  wheel: (p: { x: number, y: number } | null, delta: number) => void
  /** 映像から外れた・見るのをやめた */
  hide: () => void
}

/**
 * 送り方: move は {@link POINTER_GAP_MS} に間引き、詰まった分は最後の位置だけを間が空いたら送る。
 * click はすぐ送る (溜めていた move は捨てる)。出していない間の hide は送らない
 */
export function createPointerSender(
  send: (p: RemotePointer) => boolean,
  now: () => number = () => performance.now(),
  timers: { set: (fn: () => void, ms: number) => unknown, clear: (id: unknown) => void } = {
    set: (fn, ms) => setTimeout(fn, ms),
    clear: id => clearTimeout(id as ReturnType<typeof setTimeout>),
  },
): PointerSender {
  let lastAt = -Infinity
  let pending: { x: number, y: number } | null = null
  let timer: unknown = null
  let shown = false
  let lastWheelAt = -Infinity

  const flush = () => {
    timer = null
    if (!pending) return
    const p = pending
    pending = null
    lastAt = now()
    send({ t: 'move', ...p })
  }
  const drop = () => {
    pending = null
    if (timer !== null) timers.clear(timer)
    timer = null
  }
  const hide = () => {
    drop()
    if (!shown) return
    shown = false
    send({ t: 'hide' })
  }
  return {
    move(p) {
      if (!p) return hide()
      shown = true
      const wait = lastAt + POINTER_GAP_MS - now()
      if (wait <= 0) {
        drop()
        lastAt = now()
        send({ t: 'move', ...p })
        return
      }
      pending = p
      timer ??= timers.set(flush, wait)
    },
    click(p) {
      if (!p) return
      drop()
      shown = true
      lastAt = now()
      send({ t: 'click', ...p })
    },
    wheel(p, delta) {
      if (!p || !delta || now() - lastWheelAt < WHEEL_GAP_MS) return
      lastWheelAt = now()
      send({ t: 'wheel', ...p, d: Math.sign(delta) })
    },
    hide,
  }
}
