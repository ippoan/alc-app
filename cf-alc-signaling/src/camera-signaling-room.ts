import { DurableObject } from 'cloudflare:workers';
import { DEVICE_SUB_HEADER } from './auth';
import { setKeepaliveAutoResponse } from './keepalive';

export { KEEPALIVE_PING, KEEPALIVE_PONG } from './keepalive';

// 拠点カメラ (C212) の全景映像を管理者へ中継するための signaling room。
// SignalingRoom (遠隔点呼用) と同じ device/admin 1:1 リレーだが、こちらは
// RoomRegistry (着信通知・スケジュールフィルタ・FCM連携) を一切呼ばない —
// device が接続するたびに全監視端末へ着信を誤発火させないため、意図的に
// 別クラスとして分離している (ippoan/alc-app#129)。
//
// device (P4 / alc-gw) は起動時に一度だけ接続し、以後は 1s→60s backoff で
// 繋ぎっぱなしにする想定 (「常時接続」)。admin が接続してきた時点で SDP
// offer/answer/ICE candidate をこのチャネル越しに中継し、確立後は DO を
// 経由しない直接 P2P (STUN のみ) に移行する。
//
// 配信担当の順位 (alc-cam ingest の /cameras/mine の rank、1 = 主): 拠点 PC の拡張は `?rank=N` を付けて入る。
// 部屋に device が居れば decideDeviceEntry で、上位なら入れ替え (居た方を 4010)、同位・下位なら一度受け入れて
// 4011 で閉じる (拡張は待機に回り、間を空けて入り直す)。rank を付けない古い拡張は今までどおり 409。

type ClientRole = 'device' | 'admin';

interface IceCandidate {
  candidate: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
}

interface SignalingMessage {
  type: 'sdp_offer' | 'sdp_answer' | 'ice_candidate' | 'ping';
  sdp?: string;
  candidate?: IceCandidate;
  /** proto=2 の device → DO で宛先の viewer を指す */
  viewer_id?: string;
}

/** 接続の属性。WS の attachment に持つ (hibernation から復帰しても残る)。 */
interface PeerAttachment {
  /** device: 宣言した proto (2 = 複数 viewer)。無ければ v1 */
  proto?: number;
  /** admin: DO が発行した viewer_id (proto=2 の部屋でだけ使う) */
  viewerId?: string;
  /** admin: v1 の device が入って切られた / device: 上位の device に入れ替えられた。close の完了までの間、居ないものとして扱う。 */
  kicked?: true;
  /** device: 配信担当の順位 (1 = 主)。無ければ順位を知らない古い拡張 */
  rank?: number;
  /** device: 鍵の sub (`alarm:<fp>`。token 無しの移行期間は無い) */
  sub?: string;
  /** device: 入った時刻 (ms)。応答の無い device の判定に使う */
  joinedAt?: number;
  /** 部屋 ID の末尾 6 桁 (ログ用。close / error のときは URL が無いので入室時に控える) */
  room?: string;
}

/** ログに出す値の末尾 6 桁 (部屋 ID・sub の全体を出さない)。 */
export function tail6(value: string): string {
  return value.slice(-6);
}

/** ログの 1 行に載せる項目。無いものは出さない。 */
export interface CamLogFields {
  room: string;
  role?: ClientRole;
  rank?: number;
  prevRank?: number;
  proto?: number;
  code?: number;
  admins: number;
  devices: number;
  sub?: string;
  reason?: string;
}

/**
 * `[cam-room] <出来事> room=… role=… rank=… proto=… code=… admins=… devices=… reason=…` の 1 行 (純粋関数)。
 * 鍵・JWT・IP・SDP・ICE は受け取らない。sub は末尾 6 桁にし、reason は 60 文字で切る。
 */
export function formatCamLog(event: string, f: CamLogFields): string {
  const parts = [`[cam-room] ${event}`, `room=${f.room}`];
  if (f.role) parts.push(`role=${f.role}`);
  if (f.rank !== undefined) parts.push(`rank=${f.rank}`);
  if (f.prevRank !== undefined) parts.push(`prev_rank=${f.prevRank}`);
  if (f.proto !== undefined) parts.push(`proto=${f.proto}`);
  if (f.code !== undefined) parts.push(`code=${f.code}`);
  parts.push(`admins=${f.admins}`, `devices=${f.devices}`);
  if (f.sub) parts.push(`sub=${tail6(f.sub)}`);
  if (f.reason) parts.push(`reason=${f.reason.slice(0, 60)}`);
  return parts.join(' ');
}

/** proto=2 の部屋で同時に受け入れる admin (viewer) の上限。上り帯域 = 人数 × stream2 のため。 */
export const MAX_VIEWERS = 4;

/** v1 の device が入って、2 本目以降の admin を切るときの close code。 */
const CLOSE_V1_SINGLE_VIEWER = 4009;
/** 上位の device が来て、居た device を切るときの close code (拡張は待機に回る)。 */
export const CLOSE_PREEMPTED = 4010;
/** 上位か同位の device が配信中なので、来た device を受け入れてすぐ閉じるときの close code。 */
export const CLOSE_STANDBY = 4011;
/** device の keepalive (20 秒ごと) がこれだけ無ければ、居ないものとして下位の device にも入れ替えさせる。 */
export const DEVICE_STALE_MS = 60_000;
/** 順位として受け付ける値 (`?rank=`)。 */
export const MAX_RANK = 99;

/** `?rank=` の値。1〜MAX_RANK の整数でなければ null。 */
export function parseRank(value: string): number | null {
  if (!/^[1-9]\d*$/.test(value)) return null;
  const n = Number(value);
  return n <= MAX_RANK ? n : null;
}

/**
 * 部屋に device が居るとき、来た device をどうするか (純粋関数)。
 * - 来た方に rank が無い (古い拡張) → reject (409。受け入れると古い拡張の backoff が戻り、すぐ来続けるため)
 * - 居る方が応答しない・rank を知らない・来た方より下位 → preempt (居た方を 4010 で切って入れ替える)
 * - それ以外 (居る方が同位か上位) → standby (受け入れて 4011 で閉じる。先着を優先して入れ替わり続けない)
 */
export function decideDeviceEntry(
  incomingRank: number | undefined,
  currentRank: number | undefined,
  currentStale: boolean,
): 'reject' | 'preempt' | 'standby' {
  if (incomingRank === undefined) return 'reject';
  if (currentStale || currentRank === undefined || incomingRank < currentRank) return 'preempt';
  return 'standby';
}

/** device の最後の生存の印 (入った時刻か、keepalive の自動応答の時刻) が DEVICE_STALE_MS より前か (純粋関数)。 */
export function isStaleDevice(joinedAt: number | undefined, lastPingAt: number | undefined, now: number): boolean {
  const last = Math.max(joinedAt ?? 0, lastPingAt ?? 0);
  return last > 0 && now - last > DEVICE_STALE_MS;
}

interface ServerMessage {
  type: 'sdp_offer' | 'sdp_answer' | 'ice_candidate' | 'peer_joined' | 'peer_left' | 'error' | 'pong';
  sdp?: string;
  candidate?: IceCandidate;
  role?: ClientRole;
  message?: string;
  viewer_id?: string;
}

export class CameraSignalingRoom extends DurableObject {
  /** 切ったソケットから来たメッセージを捨てたことをログに出した印 (1 本につき 1 回。hibernation で忘れてよい) */
  private readonly droppedLogged = new WeakSet<WebSocket>();

  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    // 拠点カメラは常時接続 + 20 秒ごとの ping。ping で DO を起こさない
    setKeepaliveAutoResponse(ctx);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const role = url.searchParams.get('role') as ClientRole;
    // URL には token が付くので、ログには部屋 ID の末尾だけを使う
    const room = tail6(url.pathname.split('/').pop() ?? '');

    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected WebSocket', { status: 426 });
    }
    if (role !== 'device' && role !== 'admin') {
      return new Response('Missing or invalid role query param. Use ?role=device or ?role=admin', {
        status: 400,
      });
    }

    let rank: number | undefined;
    const rankParam = url.searchParams.get('rank');
    if (role === 'device' && rankParam !== null) {
      const parsed = parseRank(rankParam);
      if (parsed === null) {
        return new Response(`Invalid rank query param. Use ?rank=1..${MAX_RANK}`, { status: 400 });
      }
      rank = parsed;
    }

    // 配信担当の順位: 居る device と比べて、入れ替える・待機させる・断る
    const current = role === 'device' ? this.liveSockets('device')[0] : undefined;
    if (current) {
      const att = this.getAttachment(current);
      const stale = this.isStale(current, att);
      const decision = decideDeviceEntry(rank, att.rank, stale);
      if (decision === 'standby') {
        this.log('standby', { room, role, rank, prevRank: att.rank, code: CLOSE_STANDBY, reason: 'higher_or_same_rank_streaming' });
        // tag を device にしないので、部屋の device に数えず close の通知も出ない
        const pair = new WebSocketPair();
        this.ctx.acceptWebSocket(pair[1], ['standby']);
        pair[1].serializeAttachment({ room } satisfies PeerAttachment);
        pair[1].close(CLOSE_STANDBY, 'standby: higher rank streaming');
        return new Response(null, { status: 101, webSocket: pair[0] });
      }
      if (decision === 'preempt') {
        const reason = stale ? 'current_stale' : att.rank === undefined ? 'current_no_rank' : 'higher_rank';
        this.preempt(current, att, { room, rank, reason });
      }
    }

    // device が居ない部屋と proto=2 の device の部屋は admin 複数 (上限 MAX_VIEWERS)。
    // proto 無し (v1) の device が居る部屋だけ 1ルーム = device 1本 + admin 1本
    const v1Device = this.liveSockets('device').some(d => this.getAttachment(d).proto !== 2);
    const existing = this.liveSockets(role);
    if (role === 'admin' && !v1Device) {
      if (existing.length >= MAX_VIEWERS) {
        this.log('reject', { room, role, code: 409, reason: 'viewer_limit' });
        return new Response('viewer limit', { status: 409 });
      }
    } else if (existing.length > 0) {
      this.log('reject', { room, role, rank, code: 409, reason: role === 'device' ? 'device_no_rank' : 'v1_single_viewer' });
      return new Response(`Role "${role}" is already connected to this room`, { status: 409 });
    }

    const attachment: PeerAttachment = { room };
    if (role === 'device') {
      if (url.searchParams.get('proto') === '2') attachment.proto = 2;
      if (rank !== undefined) attachment.rank = rank;
      // worker が鍵の sub を付け直したヘッダ (client の同名ヘッダは worker が消す)
      const sub = request.headers.get(DEVICE_SUB_HEADER);
      if (sub) attachment.sub = sub;
      attachment.joinedAt = Date.now();
    }
    if (role === 'admin') attachment.viewerId = crypto.randomUUID();

    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1], [role]);
    pair[1].serializeAttachment(attachment);

    if (role === 'device') {
      let admins = this.liveSockets('admin');
      if (attachment.proto !== 2 && admins.length > 1) {
        // v1 の device は viewer を 1 人しか扱えない。最初に入った 1 本だけ残して他は切る
        for (const extra of admins.slice(1)) {
          extra.serializeAttachment({ ...this.getAttachment(extra), kicked: true } satisfies PeerAttachment);
          this.log('kick_viewer', { room, role: 'admin', proto: 1, code: CLOSE_V1_SINGLE_VIEWER, reason: 'v1_device_single_viewer' });
          try {
            extra.close(CLOSE_V1_SINGLE_VIEWER, 'v1 device: single viewer');
          } catch {
            // WebSocket already closed
          }
        }
        admins = admins.slice(0, 1);
      }
      for (const admin of admins) {
        // device より前の接続は viewer_id を持たないことがあるので、ここで発行する
        const att = this.getAttachment(admin);
        const viewerId = att.viewerId ?? crypto.randomUUID();
        if (!att.viewerId) admin.serializeAttachment({ ...att, viewerId } satisfies PeerAttachment);
        this.send(admin, { type: 'peer_joined', role: 'device' });
        this.send(pair[1], {
          type: 'peer_joined',
          role: 'admin',
          ...(attachment.proto === 2 ? { viewer_id: viewerId } : {}),
        });
      }
    } else {
      // 新しい viewer を device に知らせ、device が居れば admin 側にも伝える
      this.toDevices({ type: 'peer_joined', role }, attachment.viewerId);
      if (this.liveSockets('device').length > 0) {
        this.send(pair[1], { type: 'peer_joined', role: 'device' });
      }
    }

    this.log('join', {
      room,
      role,
      rank: attachment.rank,
      proto: role === 'device' ? (attachment.proto ?? 1) : undefined,
      sub: attachment.sub,
    });
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string') return;

    let data: SignalingMessage;
    try {
      data = JSON.parse(message);
    } catch {
      this.send(ws, { type: 'error', message: 'Invalid JSON' });
      return;
    }

    const att = this.getAttachment(ws);
    if (att.kicked) {
      if (!this.droppedLogged.has(ws)) {
        this.droppedLogged.add(ws);
        this.log('drop_kicked', this.socketFields(ws, att, { reason: data.type }));
      }
      return;
    }

    const senderRole = this.getRole(ws);
    if (!senderRole) {
      this.send(ws, { type: 'error', message: 'Unknown sender' });
      return;
    }

    switch (data.type) {
      case 'sdp_offer':
        if (senderRole !== 'device') {
          this.send(ws, { type: 'error', message: 'Only device can send sdp_offer' });
          return;
        }
        if (this.isMultiViewerRoom()) {
          this.relayToViewer(data.viewer_id, { type: 'sdp_offer', sdp: data.sdp });
        } else {
          this.notifyPeer(senderRole, { type: 'sdp_offer', sdp: data.sdp });
        }
        break;

      case 'sdp_answer':
        if (senderRole !== 'admin') {
          this.send(ws, { type: 'error', message: 'Only admin can send sdp_answer' });
          return;
        }
        this.notifyPeer(senderRole, { type: 'sdp_answer', sdp: data.sdp }, ws);
        break;

      case 'ice_candidate':
        // trickle ICE を使うクライアント向け (任意)。alc-gw-p4 は non-trickle
        // 運用の想定でこのメッセージ種別を送らない (Refs #129 の設計判断)
        if (senderRole === 'device' && this.isMultiViewerRoom()) {
          this.relayToViewer(data.viewer_id, { type: 'ice_candidate', candidate: data.candidate });
        } else {
          this.notifyPeer(senderRole, { type: 'ice_candidate', candidate: data.candidate }, ws);
        }
        break;

      case 'ping':
        // KEEPALIVE_PING ちょうどは runtime が返すのでここに来ない。文字列の違う ping 向け
        this.send(ws, { type: 'pong' });
        break;

      default:
        this.send(ws, { type: 'error', message: `Unknown message type: ${(data as { type: string }).type}` });
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string, wasClean: boolean): Promise<void> {
    // 外した (kicked) 接続の close は入れ替え・4009 の後始末。reason の頭で見分ける
    const att = this.getAttachment(ws);
    const kicked = att.kicked ? 'kicked ' : '';
    this.log('close', this.socketFields(ws, att, { code, reason: `${kicked}clean=${wasClean} ${reason}` }));
    // ws は runtime 側で既に close 済み (このハンドラが呼ばれる契機そのもの)。
    // 再度 ws.close() を呼ぶと、abrupt disconnect (ページリロード等) で
    // client 側が返す予約コード (1005 "No Status Received" 等) をそのまま
    // 渡すことになり InvalidAccessError で例外になる。例外になると DO 側の
    // タグ解除が完了せず、再接続が「role already connected」(409) で
    // 弾かれ続けるゾンビ状態になっていた。
    this.notifyLeft(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.log('error', this.socketFields(ws, this.getAttachment(ws), {}));
    this.notifyLeft(ws);
  }

  private notifyLeft(ws: WebSocket): void {
    const role = this.getRole(ws);
    // 切られた admin は device に peer_joined を出していないので、peer_left も出さない
    if (!role || this.getAttachment(ws).kicked) return;
    if (role === 'admin') {
      this.toDevices({ type: 'peer_left', role }, this.getAttachment(ws).viewerId);
    } else {
      this.notifyPeer(role, { type: 'peer_left', role });
    }
  }

  /**
   * 居る device を上位の device に入れ替える。切った device の close では peer_left を出さない (kicked) ので、
   * ここで見る人全員に peer_left を出す。この後の device の参加で peer_joined が届き、新しい device が offer する。
   */
  private preempt(device: WebSocket, att: PeerAttachment, by: { room: string; rank?: number; reason: string }): void {
    device.serializeAttachment({ ...att, kicked: true } satisfies PeerAttachment);
    this.log('preempt', {
      room: by.room,
      role: 'device',
      rank: by.rank,
      prevRank: att.rank,
      code: CLOSE_PREEMPTED,
      sub: att.sub,
      reason: by.reason,
    });
    try {
      device.close(CLOSE_PREEMPTED, 'preempted by higher rank');
    } catch {
      // WebSocket already closed
    }
    for (const admin of this.liveSockets('admin')) this.send(admin, { type: 'peer_left', role: 'device' });
  }

  /** device が応答しなくなっているか (keepalive の ping は auto response なので、その時刻を runtime から読む)。 */
  private isStale(device: WebSocket, att: PeerAttachment): boolean {
    const ping = this.ctx.getWebSocketAutoResponseTimestamp(device);
    return isStaleDevice(att.joinedAt, ping?.getTime(), Date.now());
  }

  /** その role の接続のうち、切られていないもの。 */
  private liveSockets(role: ClientRole): WebSocket[] {
    return this.ctx.getWebSockets(role).filter(ws => !this.getAttachment(ws).kicked);
  }

  /** admin 発の通知を device へ送る。proto=2 の device にだけ viewer_id を付ける。 */
  private toDevices(message: ServerMessage, viewerId: string | undefined): void {
    for (const device of this.liveSockets('device')) {
      const v2 = this.getAttachment(device).proto === 2 && viewerId;
      this.send(device, v2 ? { ...message, viewer_id: viewerId } : message);
    }
  }

  /** 1 行のログを出す。admins / devices はその時点の切られていない接続の数。 */
  private log(event: string, f: Omit<CamLogFields, 'admins' | 'devices'>): void {
    console.log(formatCamLog(event, {
      ...f,
      admins: this.liveSockets('admin').length,
      devices: this.liveSockets('device').length,
    }));
  }

  /** 既に部屋に居るソケットのログ項目 (role・rank・proto・sub は attachment から)。 */
  private socketFields(
    ws: WebSocket,
    att: PeerAttachment,
    extra: { code?: number; reason?: string },
  ): Omit<CamLogFields, 'admins' | 'devices'> {
    const role = this.getRole(ws) ?? undefined;
    return {
      room: att.room ?? tail6(this.ctx.id.toString()),
      role,
      rank: att.rank,
      proto: role === 'device' ? (att.proto ?? 1) : undefined,
      sub: att.sub,
      ...extra,
    };
  }

  private getAttachment(ws: WebSocket): PeerAttachment {
    return (ws.deserializeAttachment() as PeerAttachment | null) ?? {};
  }

  /** proto=2 を宣言した device が居る部屋か (admin 複数を受け入れる部屋)。 */
  private isMultiViewerRoom(): boolean {
    return this.liveSockets('device').some(d => this.getAttachment(d).proto === 2);
  }

  /** device → 指定 viewer の admin だけへ中継する。未知の viewer_id は捨てる。 */
  private relayToViewer(viewerId: string | undefined, message: ServerMessage): void {
    if (!viewerId) return;
    for (const admin of this.liveSockets('admin')) {
      if (this.getAttachment(admin).viewerId === viewerId) this.send(admin, message);
    }
  }

  private getRole(ws: WebSocket): ClientRole | null {
    const tags = this.ctx.getTags(ws);
    if (tags.includes('device')) return 'device';
    if (tags.includes('admin')) return 'admin';
    return null;
  }

  /** 相手役の全員へ送る。sender (admin) を渡すと、proto=2 の device には送り主の viewer_id を付ける。 */
  private notifyPeer(senderRole: ClientRole, message: ServerMessage, sender?: WebSocket): void {
    if (senderRole === 'admin') {
      this.toDevices(message, sender ? this.getAttachment(sender).viewerId : undefined);
      return;
    }
    for (const peer of this.liveSockets('admin')) {
      this.send(peer, message);
    }
  }

  private send(ws: WebSocket, message: ServerMessage): void {
    try {
      ws.send(JSON.stringify(message));
    } catch {
      // WebSocket already closed
    }
  }
}
