import { DurableObject } from 'cloudflare:workers';
import { DEV_HEADER, DEVICE_SUB_HEADER, TENANT_HEADER, isDevRequest, isSysAdminScreenRoom, tenantOf } from './auth';
import { setKeepaliveAutoResponse } from './keepalive';

type ClientRole = 'device' | 'admin';

interface IceCandidate {
  candidate: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
}

interface SignalingMessage {
  type: 'sdp_offer' | 'sdp_answer' | 'ice_candidate' | 'ping' | 'end_share';
  sdp?: string;
  candidate?: IceCandidate;
}

interface ServerMessage {
  type: 'sdp_offer' | 'sdp_answer' | 'ice_candidate' | 'peer_joined' | 'peer_left' | 'error' | 'pong' | 'end_share';
  sdp?: string;
  candidate?: IceCandidate;
  role?: ClientRole;
  message?: string;
  device_id?: string;
}

interface Env {
  ROOM_REGISTRY: DurableObjectNamespace;
}

/** 各接続の属性。WS の attachment に持つ (hibernation から復帰しても残る)。 */
interface PeerAttachment {
  /** dev端末の鍵で入った接続か (worker が introspect の結果から決めた値)。 */
  dev: boolean;
  /**
   * device の端末 ID。admin への peer_joined に載せる。worker が鍵から取り出した sub
   * (`DEVICE_SUB_HEADER`、CoreS3 の鍵なら `alarm:<fingerprint>`) を優先し、無ければ自己申告の `?device_id=`。
   */
  deviceId?: string;
  /** 鍵のテナント (worker が introspect の結果から決めた値) */
  tenant?: string;
  /** dev か別のテナントの device が入ってきて切られた admin。close の完了までの間、居ないものとして扱う。 */
  kicked?: true;
}

/** dev の部屋から dev でない admin を切るときの close code (1008 = Policy Violation)。 */
const CLOSE_DEV_ROOM = 1008;

/**
 * 画面共有の部屋の id の接頭辞。web 側の定数 `SCREEN_SHARE_ROOM_PREFIX`
 * (`web/app/utils/it-tenko.ts`) と同じ値 — 別 package で import できないので、変えるときは両方。
 */
const SCREEN_SHARE_ROOM_PREFIX = 'screen-';

/** RoomRegistry へのヘッダ: dev の印と、部屋のテナント */
function registryHeaders(dev: boolean, tenant: string | null): Record<string, string> {
  return { [DEV_HEADER]: dev ? '1' : '0', ...(tenant ? { [TENANT_HEADER]: tenant } : {}) };
}

export class SignalingRoom extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // web の useWebRtc は 30 秒ごとに KEEPALIVE_PING を送る。ping で DO を起こさない
    setKeepaliveAutoResponse(ctx);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const role = url.searchParams.get('role') as ClientRole;

    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected WebSocket', { status: 426 });
    }

    const dev = isDevRequest(request);

    // Check if this role is already connected
    const existing = this.liveSockets(role);
    if (existing.length > 0) {
      return new Response(`Role "${role}" is already connected to this room`, { status: 409 });
    }

    // 見る側 (admin) は、鍵のテナントが送る側 (device) と一致するときだけ入れる (テナントは worker が鍵から決めて渡す)。
    // システム管理者に見せる画面共有の部屋は、送る側が居るときだけ
    const roomId = this.getRoomId(request.url);
    const tenant = tenantOf(request);
    const devices = this.liveSockets('device');
    if (role === 'admin' && (devices.some(ws => this.getAttachment(ws).tenant !== tenant)
      || (isSysAdminScreenRoom(roomId) && devices.length === 0))) {
      return new Response('Forbidden', { status: 403 });
    }

    // dev端末が入っている部屋には、dev の鍵の admin しか入れない (Refs ippoan/alc-app#387)。
    // dev でない部屋の参加条件は変えない。システム管理者に見せる画面共有の部屋は上のテナントの一致で
    // 絞ってあるので、開発用の端末の共有にも dev でないシステム管理者が入れる
    if (role === 'admin' && !dev && !isSysAdminScreenRoom(roomId) && this.liveSockets('device').some(ws => this.getAttachment(ws).dev)) {
      return new Response('Forbidden', { status: 403 });
    }

    const pair = new WebSocketPair();
    // Accept with role tag for Hibernatable WebSockets
    this.ctx.acceptWebSocket(pair[1], [role]);
    const deviceId =
      role === 'device'
        ? request.headers.get(DEVICE_SUB_HEADER) || url.searchParams.get('device_id') || undefined
        : undefined;
    pair[1].serializeAttachment({ dev, ...(tenant ? { tenant } : {}), ...(deviceId ? { deviceId } : {}) } satisfies PeerAttachment);

    // admin が先に入っている部屋に device が入ってきたら、別のテナントの admin と、dev の device なら dev でない admin を切る。
    if (role === 'device') {
      for (const admin of this.liveSockets('admin')) {
        const att = this.getAttachment(admin);
        if (att.tenant === (tenant ?? undefined) && (att.dev || !dev)) continue;
        admin.serializeAttachment({ ...att, kicked: true } satisfies PeerAttachment);
        try {
          admin.close(CLOSE_DEV_ROOM, 'dev room');
        } catch {
          // WebSocket already closed
        }
      }
    }

    // device が接続したら RoomRegistry に部屋のテナントごと登録
    if (role === 'device') await this.registryRequest('PUT', roomId, dev, tenant);

    // かけた側 (device) と受ける側 (admin) がそろったら「誰かが出た」を知らせる (ほかの携帯の着信を止める)。
    // device が入っただけでは知らせない — 鳴り始めた着信が消えてしまう。dev とテナントは部屋 (device) のもの
    const [caller] = this.liveSockets('device');
    if (caller && this.liveSockets('admin').length > 0) {
      const room = this.getAttachment(caller);
      await this.registryAnswered(roomId, room.dev, room.tenant ?? null);
    }

    // Notify the other peer that a new participant joined
    this.notifyPeer(role, { type: 'peer_joined', role, ...(deviceId ? { device_id: deviceId } : {}) });

    // If the other peer is already connected, notify the newly joined client too
    const peerRole: ClientRole = role === 'device' ? 'admin' : 'device';
    const existingPeers = this.liveSockets(peerRole);
    if (existingPeers.length > 0) {
      const peerDeviceId = peerRole === 'device' ? this.getAttachment(existingPeers[0]).deviceId : undefined;
      this.send(pair[1], { type: 'peer_joined', role: peerRole, ...(peerDeviceId ? { device_id: peerDeviceId } : {}) });
    }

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

    // 切られた admin からの SDP / ICE は中継しない (close の完了を待たない)
    if (this.getAttachment(ws).kicked) return;

    const senderRole = this.getRole(ws);
    if (!senderRole) {
      this.send(ws, { type: 'error', message: 'Unknown sender' });
      return;
    }

    switch (data.type) {
      case 'sdp_offer':
        // Device sends offer → relay to admin
        if (senderRole !== 'device') {
          this.send(ws, { type: 'error', message: 'Only device can send sdp_offer' });
          return;
        }
        this.notifyPeer(senderRole, { type: 'sdp_offer', sdp: data.sdp });
        break;

      case 'sdp_answer':
        // Admin sends answer → relay to device
        if (senderRole !== 'admin') {
          this.send(ws, { type: 'error', message: 'Only admin can send sdp_answer' });
          return;
        }
        this.notifyPeer(senderRole, { type: 'sdp_answer', sdp: data.sdp });
        break;

      case 'ice_candidate':
        // Either side can send ICE candidates → relay to peer
        this.notifyPeer(senderRole, { type: 'ice_candidate', candidate: data.candidate });
        break;

      case 'ping':
        // KEEPALIVE_PING ちょうどは runtime が返すのでここに来ない。文字列の違う ping 向け
        this.send(ws, { type: 'pong' });
        break;

      case 'end_share': {
        // 画面共有を見ている側 (admin) が、共有している側 (device) に共有をやめさせる合図。
        // admin から・画面共有の部屋でだけ中継する。それ以外は知らない type と同じ扱い
        const roomId = await this.getRoomIdFromStorage();
        if (senderRole !== 'admin' || !roomId?.startsWith(SCREEN_SHARE_ROOM_PREFIX)) {
          this.sendUnknownType(ws, data.type);
          return;
        }
        this.notifyPeer(senderRole, { type: 'end_share' });
        break;
      }

      default:
        this.sendUnknownType(ws, (data as { type: string }).type);
    }
  }

  private sendUnknownType(ws: WebSocket, type: string): void {
    this.send(ws, { type: 'error', message: `Unknown message type: ${type}` });
  }

  // ws は runtime 側で既に close 済み (このハンドラが呼ばれる契機そのもの)。
  // 再度 ws.close() を呼ぶと、abrupt disconnect (ページリロード等) で client
  // 側が返す予約コード (1005 "No Status Received" 等) をそのまま渡すことに
  // なり InvalidAccessError で例外になる。例外になると DO 側のタグ解除が
  // 完了せず、再接続が「role already connected」(409) で弾かれ続ける
  // ゾンビ状態になっていた (ippoan/alc-app cam-room で実機検証中に発覚)。
  async webSocketClose(ws: WebSocket, _code: number, _reason: string, _wasClean: boolean): Promise<void> {
    const role = this.getRole(ws);
    // 切られた admin は device に peer_joined を出していないので、peer_left も出さない。
    if (role && !this.getAttachment(ws).kicked) {
      this.notifyPeer(role, { type: 'peer_left', role });
      // device が切断したら RoomRegistry から削除
      if (role === 'device') {
        const roomId = await this.getRoomIdFromStorage();
        if (roomId) await this.registryRequest('DELETE', roomId, false, this.getAttachment(ws).tenant ?? null);
      }
    }
  }

  async webSocketError(ws: WebSocket, _error: unknown): Promise<void> {
    const role = this.getRole(ws);
    if (role && !this.getAttachment(ws).kicked) {
      this.notifyPeer(role, { type: 'peer_left', role });
      if (role === 'device') {
        const roomId = await this.getRoomIdFromStorage();
        if (roomId) await this.registryRequest('DELETE', roomId, false, this.getAttachment(ws).tenant ?? null);
      }
    }
  }

  /** Get the role tag attached to a WebSocket */
  private getRole(ws: WebSocket): ClientRole | null {
    const tags = this.ctx.getTags(ws);
    if (tags.includes('device')) return 'device';
    if (tags.includes('admin')) return 'admin';
    return null;
  }

  /** attachment を読む。attachment の無い接続 (この変更より前に張られたもの) は dev でない。 */
  private getAttachment(ws: WebSocket): PeerAttachment {
    const att = ws.deserializeAttachment() as Partial<PeerAttachment> | null;
    return {
      dev: att?.dev === true,
      ...(att?.tenant ? { tenant: att.tenant } : {}),
      ...(att?.deviceId ? { deviceId: att.deviceId } : {}),
      ...(att?.kicked ? { kicked: true } : {}),
    };
  }

  /** その role の接続のうち、切られていないもの。 */
  private liveSockets(role: ClientRole): WebSocket[] {
    return this.ctx.getWebSockets(role).filter(ws => !this.getAttachment(ws).kicked);
  }

  /** Send a message to the peer (the other role) */
  private notifyPeer(senderRole: ClientRole, message: ServerMessage): void {
    const peerRole: ClientRole = senderRole === 'device' ? 'admin' : 'device';
    const peers = this.liveSockets(peerRole);
    for (const peer of peers) {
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

  /** Extract roomId from request URL path (/room/:roomId) */
  private getRoomId(urlStr: string): string {
    const url = new URL(urlStr);
    const match = url.pathname.match(/^\/room\/([^/?]+)/);
    return match ? match[1] : '';
  }

  /** Get stored roomId — ハイバネーション後もDOストレージから復元 */
  private async getRoomIdFromStorage(): Promise<string | null> {
    const cached = (this as unknown as { _roomId?: string })._roomId;
    if (cached) return cached;
    const stored = await this.ctx.storage.get<string>('roomId');
    return stored ?? null;
  }

  /** 部屋に受ける側 (admin) が入ったことを RoomRegistry へ知らせる */
  private async registryAnswered(roomId: string, dev: boolean, tenant: string | null): Promise<void> {
    if (!roomId) return;
    try {
      const id = this.env.ROOM_REGISTRY.idFromName('registry');
      const stub = this.env.ROOM_REGISTRY.get(id);
      await stub.fetch(`https://registry/rooms/${roomId}/answered`, {
        method: 'POST',
        headers: registryHeaders(dev, tenant),
      });
    } catch {
      // Registry への通知失敗は無視
    }
  }

  /** Call the RoomRegistry HTTP API */
  private async registryRequest(method: 'PUT' | 'DELETE', roomId: string, dev = false, tenant: string | null = null): Promise<void> {
    if (!roomId) return;
    // インスタンス変数キャッシュ + DO永続ストレージの両方に保存
    (this as unknown as { _roomId?: string })._roomId = roomId;
    if (method === 'PUT') {
      await this.ctx.storage.put('roomId', roomId);
    }
    try {
      const id = this.env.ROOM_REGISTRY.idFromName('registry');
      const stub = this.env.ROOM_REGISTRY.get(id);
      await stub.fetch(`https://registry/rooms/${roomId}`, {
        method,
        headers: registryHeaders(dev, tenant),
      });
    } catch {
      // Registry への通知失敗は無視 (RTC 接続には影響しない)
    }
  }
}
