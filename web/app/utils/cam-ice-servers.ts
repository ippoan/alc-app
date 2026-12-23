/**
 * 拠点カメラ (cam-room) と、システム管理者向けの画面共有 (room の screen-sys-) の見る側が使う TURN の中継を
 * signaling から受け取る (cf-alc-signaling の `turn.ts`)。
 *
 * 拠点の回線の NAT が厳しいと STUN だけでは P2P が通らない (北九州: 同じ LAN では映るのに、よそからは繋がらない)。
 * 見る側が中継先 (relay 候補) を持てば、TURN を持たない拠点 PC (alc-cam host) とも繋がる。
 * 入るときと同じ鍵で `GET {signaling}/{cam-room か room}/{id}/ice-servers?token=` を引く。引けない・空なら [] (= 今までどおり STUN だけ)。
 * 認証情報はメモリだけで扱い、ログに出さない。
 */
import { withTimeout } from '~/utils/fetch-timeout'

/** 受け取りを待つ上限 (ms)。待ちすぎて映るのが遅れるより、STUN だけで先に試す */
export const CAM_ICE_SERVERS_TIMEOUT_MS = 3_000

/** signaling の WebSocket の URL (wss://…) から ice-servers の口 (https://…) を作る */
export function camIceServersUrl(signalingUrl: string, roomId: string, token: string, path: 'room' | 'cam-room' = 'cam-room'): string {
  const base = signalingUrl.replace(/^ws(s?):\/\//, 'http$1://').replace(/\/$/, '')
  return `${base}/${path}/${encodeURIComponent(roomId)}/ice-servers?token=${encodeURIComponent(token)}`
}

/** TURN の ICE サーバーを受け取る。失敗・形が違うときは [] */
export async function fetchCamIceServers(signalingUrl: string, roomId: string, token: string, path: 'room' | 'cam-room' = 'cam-room'): Promise<RTCIceServer[]> {
  try {
    const res = await fetch(camIceServersUrl(signalingUrl, roomId, token, path), withTimeout({}, CAM_ICE_SERVERS_TIMEOUT_MS))
    if (!res.ok) return []
    const body = (await res.json()) as { iceServers?: unknown }
    return Array.isArray(body.iceServers) ? (body.iceServers as RTCIceServer[]) : []
  }
  catch {
    return []
  }
}
