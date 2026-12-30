import { DurableObject } from 'cloudflare:workers';
import type { Env } from './index';
import { DEVICE_TEST_ROOM_PREFIX, SCREEN_SHARE_ROOM_PREFIX, isDevRequest, isPhoneRoom, isSeatTestRoom, isSysAdminRequest, isSysAdminScreenRoom, resolveSecret, seatOf, seatOfTestRoom, tenantOf } from './auth';

interface CallSchedule {
  enabled: boolean;
  startHour: number;
  startMin: number;
  endHour: number;
  endMin: number;
  days: number[]; // 0=日, 1=月, ..., 6=土
}

/** `CallSchedule` のうち、時間帯を決める欄 */
const SCHEDULE_FIELDS = ['startHour', 'startMin', 'endHour', 'endMin', 'days'] as const;

/**
 * 部屋の登録値。旧形式は数値 (`Date.now()`) だけで、dev の属性を持たない —
 * デプロイをまたいで残っている部屋は dev でない部屋として読む (Refs ippoan/alc-app#387)。
 */
type RoomEntry = number | { ts: number; dev: boolean; tenant?: string };

function isDevRoom(entry: RoomEntry | undefined): boolean {
  return typeof entry === 'object' && entry !== null && entry.dev === true;
}

function tenantOfEntry(entry: RoomEntry | undefined): string | undefined {
  return typeof entry === 'object' && entry !== null ? entry.tenant : undefined;
}

/**
 * 受ける時間帯の行。書いた人のテナントと端末の組で持ち、購読のテナントが同じ組だけを読む — つながっていない端末の
 * テナントは分からないので、別のテナントから書かれても効かないようにする。`null` は「時間帯なし」
 */
function scheduleKey(tenant: string, deviceId: string): string {
  return `tenant-schedule:${tenant}:${deviceId}`;
}

/** 部屋の一覧を見る側 (dev の印以外)。tenant = 鍵のテナント、sysadmin = システム管理者の鍵か、seat = 名乗った席の端末 ID */
interface Viewer {
  tenant: string | null;
  sysadmin: boolean;
  seat: string | null;
}

/**
 * その見る側に部屋を見せるか (dev の印以外の条件)。部屋のテナントと見る側の鍵のテナントが一致するときだけ。
 * テナントの無い部屋は誰にも見せない。さらに:
 * - システム管理者に見せる画面共有の部屋 (`screen-sys-`) は、システム管理者の鍵だけ
 * - 運行管理者席へのテスト着信の部屋 (`seat-test-`) は、宛先の席を名乗った見る側だけ
 */
function visibleToViewer(roomId: string, entry: RoomEntry | undefined, viewer: Viewer): boolean {
  const roomTenant = tenantOfEntry(entry);
  if (!roomTenant || roomTenant !== viewer.tenant) return false;
  if (isSeatTestRoom(roomId)) {
    const seat = seatOfTestRoom(roomId);
    return seat !== null && seat === viewer.seat;
  }
  return !isSysAdminScreenRoom(roomId) || viewer.sysadmin;
}

/**
 * dev の軸を見ない部屋か。どちらも別の条件で見る側を絞っているので、dev の区別は要らない:
 * - テスト着信の部屋 (`seat-test-`) は宛先の席だけに出る — 発信するシステム管理者の画面は dev の鍵を
 *   持たないことが多く、dev の席にも届かせるため
 * - システム管理者に見せる画面共有の部屋 (`screen-sys-`) はテナントの一致するシステム管理者の鍵だけに出る —
 *   開発用の端末から出した共有も、dev / dev でない両方のシステム管理者の画面に出すため
 */
function ignoresDevAxis(roomId: string): boolean {
  return isSeatTestRoom(roomId) || isSysAdminScreenRoom(roomId);
}

/** dev の軸が見る側と合うか (`ignoresDevAxis` の部屋は常に合う) */
function sameDevAxis(roomId: string, entry: RoomEntry, viewerDev: boolean): boolean {
  return ignoresDevAxis(roomId) || isDevRoom(entry) === viewerDev;
}

/** 部屋の一覧の購読者の属性 (attachment。hibernation から復帰しても残る) */
interface WatcherAttachment {
  dev?: boolean;
  /** 購読した鍵のテナント */
  tenant?: string;
  /** システム管理者の鍵か */
  sysadmin?: boolean;
  /** 名乗った席の端末 ID (テスト着信の宛先) */
  seat?: string;
}

const PHONE_MAC = /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/;
const ISO_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{3})?Z$/;
const PHONE_READ_STATES = ['reading', 'done', 'failed', 'busy'];

/** `phone_history` を決まった欄だけに組み立て直す。形が違えば null */
export function phoneHistoryMessage(data: Record<string, unknown>): string | null {
  if (data.action === 'read') {
    const mac = data.mac ?? null;
    if (mac !== null && !(typeof mac === 'string' && PHONE_MAC.test(mac))) return null;
    return JSON.stringify({ type: 'phone_history', action: 'read', mac });
  }
  if (data.action === 'list') return JSON.stringify({ type: 'phone_history', action: 'list' });
  if (data.action === 'phones' && Array.isArray(data.phones)) {
    const byte = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 && (v as number) < 256 ? v : null);
    const at = (v: unknown) => (typeof v === 'string' && ISO_TIME.test(v) ? v : null);
    const rows = (list: unknown, max: number) => (Array.isArray(list) ? list : []).slice(0, max)
      .filter((p) => typeof p?.mac === 'string' && PHONE_MAC.test(p.mac))
      .map((p) => ({ mac: p.mac, code: byte(p.code), count: byte(p.count) ?? 0, at: at(p.at) }));
    const log = (Array.isArray(data.log) ? data.log : []).slice(0, 30);
    return JSON.stringify({
      type: 'phone_history', action: 'phones', phones: rows(data.phones, 60),
      log: log.flatMap((p) => rows([p], 1).map((r) => ({ ...r, added: byte(p.added) ?? 0, auto: p.auto === true }))),
    });
  }
  if (data.action === 'state' && PHONE_READ_STATES.includes(data.state as string)) {
    const count = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 && (v as number) < 100 ? v : 0);
    return JSON.stringify({ type: 'phone_history', action: 'state', state: data.state, left: count(data.left), failed: count(data.failed) });
  }
  return null;
}

/**
 * RoomRegistry — singleton DO (name="registry")
 * Tracks which rooms currently have a device connected.
 * Admin clients can connect via WebSocket (/watch) to receive real-time updates.
 * Supports per-watcher schedule filtering (JST) using device_id tags + DO storage.
 */
export class RoomRegistry extends DurableObject<Env> {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    // GET /watch → WebSocket upgrade for real-time room list updates
    if (request.method === 'GET' && url.pathname === '/watch') {
      const upgradeHeader = request.headers.get('Upgrade');
      if (upgradeHeader !== 'websocket') {
        return new Response('Expected WebSocket upgrade', { status: 426 });
      }
      const deviceId = url.searchParams.get('device_id') || '';
      const pair = new WebSocketPair();
      // Tag with device_id for identification after hibernation
      const tags = deviceId ? [`device:${deviceId}`] : [];
      this.ctx.acceptWebSocket(pair[1], tags);
      // 購読者が dev端末の鍵か・鍵のテナントとシステム管理者かは attachment に持つ (hibernation から復帰しても残る)
      const dev = isDevRequest(request);
      const tenant = tenantOf(request);
      const seat = seatOf(request);
      const sysadmin = isSysAdminRequest(request);
      pair[1].serializeAttachment({ dev, sysadmin, ...(tenant ? { tenant } : {}), ...(seat ? { seat } : {}) } satisfies WatcherAttachment);
      // Send current state immediately on connect
      const rooms = await this.getActiveRooms(dev, { tenant, sysadmin, seat });
      pair[1].send(JSON.stringify({ type: 'rooms_updated', rooms }));
      console.log(`[WS] device=${deviceId || '(none)'} connected, active_rooms=${rooms.length}, total_ws=${this.ctx.getWebSockets().length}`);
      return new Response(null, { status: 101, webSocket: pair[0] });
    }

    // GET /rooms → list active room IDs
    if (request.method === 'GET' && url.pathname === '/rooms') {
      const rooms = await this.getActiveRooms(isDevRequest(request), { tenant: tenantOf(request), sysadmin: isSysAdminRequest(request), seat: seatOf(request) });
      return new Response(JSON.stringify({ rooms }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // PUT /rooms/:roomId → register room
    const putMatch = url.pathname.match(/^\/rooms\/([^/]+)$/);
    if (request.method === 'PUT' && putMatch) {
      const roomId = putMatch[1];
      const tenant = tenantOf(request);
      const entry: RoomEntry = { ts: Date.now(), dev: isDevRequest(request), ...(tenant ? { tenant } : {}) };
      await this.ctx.storage.put(`room:${roomId}`, entry);
      await this.broadcastRooms(roomId);
      return new Response(null, { status: 204 });
    }

    // POST /rooms/:roomId/answered → broadcast that room was answered
    const answeredMatch = url.pathname.match(/^\/rooms\/([^/]+)\/answered$/);
    if (request.method === 'POST' && answeredMatch) {
      const roomId = answeredMatch[1];
      await this.broadcastRoomAnswered(roomId, isDevRequest(request));
      return new Response(null, { status: 204 });
    }

    // DELETE /rooms/:roomId → unregister room
    const delMatch = url.pathname.match(/^\/rooms\/([^/]+)$/);
    if (request.method === 'DELETE' && delMatch) {
      const roomId = delMatch[1];
      const entry = await this.ctx.storage.get<RoomEntry>(`room:${roomId}`);
      const roomTenant = tenantOfEntry(entry);
      if (roomTenant && roomTenant !== tenantOf(request)) return new Response('Forbidden', { status: 403 });
      await this.ctx.storage.delete(`room:${roomId}`);
      await this.broadcastRooms();
      return new Response(null, { status: 204 });
    }

    // PUT /schedule/:deviceId → 外部からスケジュール更新
    const scheduleMatch = url.pathname.match(/^\/schedule\/([^/]+)$/);
    if (request.method === 'PUT' && scheduleMatch) {
      const deviceId = scheduleMatch[1];
      const tenant = tenantOf(request);
      if (!tenant || this.isOtherTenantDevice(deviceId, tenant)) return new Response('Not Found', { status: 404 });
      try {
        const body = await request.json<CallSchedule>();
        const schedule: CallSchedule = {
          enabled: !!body.enabled,
          startHour: body.startHour ?? 8,
          startMin: body.startMin ?? 0,
          endHour: body.endHour ?? 17,
          endMin: body.endMin ?? 0,
          days: Array.isArray(body.days) ? body.days : [1, 2, 3, 4, 5],
        };
        await this.ctx.storage.put(scheduleKey(tenant, deviceId), schedule);
        console.log(`Schedule updated via HTTP for ${deviceId}: ${JSON.stringify(schedule)}`);
        return new Response(null, { status: 204 });
      } catch {
        return new Response('Invalid JSON', { status: 400 });
      }
    }

    // DELETE /schedule/:deviceId → スケジュール削除
    if (request.method === 'DELETE' && scheduleMatch) {
      const deviceId = scheduleMatch[1];
      const tenant = tenantOf(request);
      if (!tenant || this.isOtherTenantDevice(deviceId, tenant)) return new Response('Not Found', { status: 404 });
      // 行を消さずに「無し」と書く (消すと、会社の付いていない古い行をまた読んでしまう)
      await this.ctx.storage.put(scheduleKey(tenant, deviceId), null);
      console.log(`Schedule deleted for ${deviceId}`);
      return new Response(null, { status: 204 });
    }

    // GET /watchers → つながっている端末 (鍵のテナントの分だけ)
    if (request.method === 'GET' && url.pathname === '/watchers') {
      const allSockets = this.tenantSockets(tenantOf(request));
      const watchers = allSockets.map(ws => {
        const deviceId = this.getDeviceId(ws);
        return { deviceId: deviceId || '(no tag)' };
      });
      return new Response(JSON.stringify({ count: watchers.length, watchers }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // POST /test-call-all → 鍵のテナントの、つながっている端末すべてへ (時間帯に従う)
    if (request.method === 'POST' && url.pathname === '/test-call-all') {
      const allSockets = this.tenantSockets(tenantOf(request));
      if (allSockets.length === 0) {
        return new Response(JSON.stringify({ ok: true, results: [] }), {
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const messageFor = await this.testCallMessages();

      const results: { device_id: string; sent: boolean; blocked: boolean; reason: string }[] = [];
      // Group sockets by device_id
      const deviceSockets = new Map<string, WebSocket[]>();
      for (const ws of allSockets) {
        const deviceId = this.getDeviceId(ws);
        if (!deviceId) continue;
        const arr = deviceSockets.get(deviceId) || [];
        arr.push(ws);
        deviceSockets.set(deviceId, arr);
      }

      for (const [deviceId, sockets] of deviceSockets) {
        const shouldSend = await this.shouldNotify(sockets[0]);
        if (shouldSend) {
          let sent = false;
          for (const s of sockets) {
            try { s.send(messageFor(s)); sent = true; } catch { /* ignore closed */ }
          }
          results.push({ device_id: deviceId, sent, blocked: false, reason: '' });
        } else {
          let reason = '';
          const schedule = await this.getSchedule(sockets[0]);
          if (schedule) {
            if (!schedule.enabled) {
              reason = '着信OFFです';
            } else {
              const now = new Date();
              const jstOffset = 9 * 60;
              const utcMinutes = now.getUTCHours() * 60 + now.getUTCMinutes();
              const jstMinutes = (utcMinutes + jstOffset) % 1440;
              const jstHour = Math.floor(jstMinutes / 60);
              const jstMin = jstMinutes % 60;
              const jstTotalMinutes = now.getTime() + jstOffset * 60 * 1000;
              const jstDay = new Date(jstTotalMinutes).getUTCDay();
              const dayNames = ['日', '月', '火', '水', '木', '金', '土'];
              if (!schedule.days.includes(jstDay)) {
                reason = `${dayNames[jstDay]}曜日はスケジュール外です`;
              } else {
                const pad = (n: number) => String(n).padStart(2, '0');
                reason = `現在${pad(jstHour)}:${pad(jstMin)} — スケジュール${pad(schedule.startHour)}:${pad(schedule.startMin)}〜${pad(schedule.endHour)}:${pad(schedule.endMin)}外です`;
              }
            }
          }
          results.push({ device_id: deviceId, sent: false, blocked: true, reason });
        }
      }

      console.log(`Test call all: ${results.length} device(s), sent=${results.filter(r => r.sent).length}, blocked=${results.filter(r => r.blocked).length}`);
      return new Response(JSON.stringify({ ok: true, results }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // POST /test-call/:deviceId → send test call respecting schedule (verifies settings work correctly)
    const testCallMatch = url.pathname.match(/^\/test-call\/([^/]+)$/);
    if (request.method === 'POST' && testCallMatch) {
      const deviceId = testCallMatch[1];
      // その端末の購読のうち、鍵のテナントのもの。別のテナントの端末は、つながっていないのと同じ 404
      const allSockets = this.tenantSockets(tenantOf(request), deviceId);
      if (allSockets.length === 0) {
        // 接続中の device_id を一覧して mismatch を診断可能にする (app が別 id で接続 or 全く未接続かを判別)
        const connected = this.ctx.getWebSockets()
          .map(s => (this.ctx.getTags(s).find(t => t.startsWith('device:')) || 'device:(none)').slice(7))
          .filter((v, i, a) => a.indexOf(v) === i);
        console.log(`[test-call] device=${deviceId} NOT connected. connected device_ids=[${connected.join(', ')}] total_ws=${this.ctx.getWebSockets().length}`);
        return new Response(JSON.stringify({ error: 'device_not_connected' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      // Check schedule — test call respects schedule to verify settings
      const ws = allSockets[0];
      const shouldSend = await this.shouldNotify(ws);

      if (shouldSend) {
        // Schedule allows → send test call
        const messageFor = await this.testCallMessages();
        let sent = 0;
        for (const s of allSockets) {
          try {
            s.send(messageFor(s));
            sent++;
          } catch { /* ignore closed */ }
        }
        console.log(`Test call sent to device ${deviceId}: ${sent} watcher(s)`);
        return new Response(JSON.stringify({ ok: true, sent, blocked: false }), {
          headers: { 'Content-Type': 'application/json' },
        });
      } else {
        // Schedule blocks → report reason without sending
        let reason = '';
        const schedule = await this.getSchedule(ws);
        if (schedule) {
          if (!schedule.enabled) {
            reason = '着信OFFです';
          } else {
            const now = new Date();
            const jstOffset = 9 * 60;
            const utcMinutes = now.getUTCHours() * 60 + now.getUTCMinutes();
            const jstMinutes = (utcMinutes + jstOffset) % 1440;
            const jstHour = Math.floor(jstMinutes / 60);
            const jstMin = jstMinutes % 60;
            const jstTotalMinutes = now.getTime() + jstOffset * 60 * 1000;
            const jstDay = new Date(jstTotalMinutes).getUTCDay();
            const dayNames = ['日', '月', '火', '水', '木', '金', '土'];
            if (!schedule.days.includes(jstDay)) {
              reason = `${dayNames[jstDay]}曜日はスケジュール外です`;
            } else {
              const pad = (n: number) => String(n).padStart(2, '0');
              reason = `現在${pad(jstHour)}:${pad(jstMin)} — スケジュール${pad(schedule.startHour)}:${pad(schedule.startMin)}〜${pad(schedule.endHour)}:${pad(schedule.endMin)}外です`;
            }
          }
        }
        console.log(`Test call blocked for device ${deviceId}: ${reason}`);
        return new Response(JSON.stringify({ ok: true, sent: 0, blocked: true, reason }), {
          headers: { 'Content-Type': 'application/json' },
        });
      }
    }

    return new Response('Not Found', { status: 404 });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    if (message === 'ping') {
      ws.send('pong');
      return;
    }
    if (typeof message !== 'string') return;
    try {
      const data = JSON.parse(message);
      if (data.type === 'call_answered' && data.roomId) {
        await this.broadcastRoomAnswered(data.roomId, this.isDevWatcher(ws));
        return;
      }
      if (data.type === 'phone_history') {
        this.relayPhoneHistory(ws, data);
        return;
      }
      if (data.type === 'set_schedule') {
        const deviceId = this.getDeviceId(ws);
        // アプリは、時間帯を決めていない携帯では `{ enabled: true }` だけを送る = いつでも受ける (時間帯なし)
        const anytime = !!data.schedule?.enabled
          && SCHEDULE_FIELDS.every(key => (data.schedule[key] ?? null) === null);
        const schedule: CallSchedule | null = anytime ? null : {
          enabled: !!data.schedule?.enabled,
          startHour: data.schedule?.startHour ?? 8,
          startMin: data.schedule?.startMin ?? 0,
          endHour: data.schedule?.endHour ?? 17,
          endMin: data.schedule?.endMin ?? 0,
          days: Array.isArray(data.schedule?.days) ? data.schedule.days : [1, 2, 3, 4, 5],
        };
        const { tenant } = this.watcherViewer(ws);
        if (deviceId && tenant) {
          // Persist schedule in DO storage (survives hibernation)
          await this.ctx.storage.put(scheduleKey(tenant, deviceId), schedule);
          console.log(`Schedule saved for ${deviceId}: ${JSON.stringify(schedule)}`);
        }
        ws.send(JSON.stringify({ type: 'schedule_saved', schedule }));
      }
    } catch { /* ignore parse errors */ }
  }

  /**
   * 携帯の着信履歴の「今すぐ取得」を、同じ会社・同じ dev のほかの購読者へ渡す (保存はしない)。
   * 席の画面が `list`・`read` を送り、携帯の橋渡し (ATOM) をつないだ PC が `phones` (登録済みの携帯と最後の結果、取得の記録)・`state`
   * (進み具合) を返す。電話番号・名前は載せない。
   * 決まった欄だけを組み立て直すので、知らない欄は落ちる。
   */
  private relayPhoneHistory(from: WebSocket, data: Record<string, unknown>) {
    const { tenant } = this.watcherViewer(from);
    const message = phoneHistoryMessage(data);
    if (!tenant || !message) return;
    const dev = this.isDevWatcher(from);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === from || this.watcherViewer(ws).tenant !== tenant || this.isDevWatcher(ws) !== dev) continue;
      try {
        ws.send(message);
      } catch { /* 閉じかけの接続 */ }
    }
  }

  async webSocketClose(ws: WebSocket) {
    const deviceId = this.getDeviceId(ws);
    console.log(`[WS] device=${deviceId || '(none)'} disconnected, remaining_ws=${this.ctx.getWebSockets().length - 1}`);
    ws.close();
  }

  async webSocketError(ws: WebSocket) {
    const deviceId = this.getDeviceId(ws);
    console.log(`[WS] device=${deviceId || '(none)'} error`);
    ws.close();
  }

  private getDeviceId(ws: WebSocket): string | null {
    const tags = this.ctx.getTags(ws);
    const deviceTag = tags.find(t => t.startsWith('device:'));
    return deviceTag ? deviceTag.replace('device:', '') : null;
  }

  private async getSchedule(ws: WebSocket): Promise<CallSchedule | null> {
    const deviceId = this.getDeviceId(ws);
    if (!deviceId) return null;
    const { tenant } = this.watcherViewer(ws);
    const own = tenant ? await this.ctx.storage.get<CallSchedule | null>(scheduleKey(tenant, deviceId)) : undefined;
    // 会社の付いていない古い行は、新しい行が書かれるまで読む
    return (own === undefined ? await this.ctx.storage.get<CallSchedule>(`schedule:${deviceId}`) : own) ?? null;
  }

  /** 鍵がそのテナントの購読。`deviceId` を渡せばその端末の分だけ */
  private tenantSockets(tenant: string | null, deviceId?: string): WebSocket[] {
    const sockets = this.ctx.getWebSockets(deviceId === undefined ? undefined : `device:${deviceId}`);
    return sockets.filter(ws => tenant !== null && this.watcherViewer(ws).tenant === tenant);
  }

  /** つながっているのが別のテナントの端末だけか (つながっていなければ、テナントは分からないので false) */
  private isOtherTenantDevice(deviceId: string, tenant: string): boolean {
    return this.ctx.getWebSockets(`device:${deviceId}`).length > 0 && this.tenantSockets(tenant, deviceId).length === 0;
  }

  /**
   * テスト着信の `rooms_updated` を購読者ごとに組み立てる。部屋の一覧は実際の着信と同じくその購読者に
   * 見せてよいものだけで、テスト部屋の id は全員に足す。
   */
  private async testCallMessages(): Promise<(ws: WebSocket) => string> {
    const testRoomId = `test-call-${Date.now()}`;
    const messages = new Map<WebSocket, string>();
    for (const ws of this.ctx.getWebSockets()) {
      const rooms = await this.getActiveRooms(this.isDevWatcher(ws), this.watcherViewer(ws));
      messages.set(ws, JSON.stringify({ type: 'rooms_updated', rooms: [...rooms, testRoomId] }));
    }
    return ws => messages.get(ws)!;
  }

  /** 購読者が dev端末の鍵か。attachment の無い接続は dev でない。 */
  private isDevWatcher(ws: WebSocket): boolean {
    return (ws.deserializeAttachment() as WatcherAttachment | null)?.dev === true;
  }

  /** 購読者の鍵のテナント・システム管理者か・名乗った席 */
  private watcherViewer(ws: WebSocket): Viewer {
    const a = ws.deserializeAttachment() as WatcherAttachment | null;
    return { tenant: a?.tenant ?? null, sysadmin: a?.sysadmin === true, seat: a?.seat ?? null };
  }

  /**
   * その部屋の dev と一致する購読者にだけ送る。登録の無い部屋 (既に抜けた部屋 /
   * テスト着信) は、言ってきた側の dev (`fallbackDev`) の購読者に送る。
   */
  private async broadcastRoomAnswered(roomId: string, fallbackDev: boolean) {
    const entry = await this.ctx.storage.get<RoomEntry>(`room:${roomId}`);
    const roomDev = entry === undefined ? fallbackDev : isDevRoom(entry);
    const msg = JSON.stringify({ type: 'room_answered', roomId });
    for (const ws of this.ctx.getWebSockets()) {
      if (!ignoresDevAxis(roomId) && this.isDevWatcher(ws) !== roomDev) continue;
      if (!visibleToViewer(roomId, entry, this.watcherViewer(ws))) continue;
      try {
        ws.send(msg);
      } catch { /* ignore closed */ }
    }
    console.log(`Broadcast room_answered: ${roomId}`);
  }

  /**
   * 見せてよい部屋の一覧を、購読者と FCM の両方へ送る。`registeredRoomId` は端末が入って登録した部屋
   * (部屋が消えたときの送り直しでは渡さない)。
   */
  private async broadcastRooms(registeredRoomId?: string) {
    // 購読者ごとに、その購読者に見せてよい部屋だけを送る
    const viewerMsgs = new Map<string, string>();
    const messageFor = async (ws: WebSocket): Promise<string> => {
      const viewer = this.watcherViewer(ws);
      const dev = this.isDevWatcher(ws);
      const key = JSON.stringify([dev, viewer.tenant, viewer.sysadmin, viewer.seat]);
      let m = viewerMsgs.get(key);
      if (m === undefined) {
        m = JSON.stringify({ type: 'rooms_updated', rooms: await this.getActiveRooms(dev, viewer) });
        viewerMsgs.set(key, m);
      }
      return m;
    };
    const allWs = this.ctx.getWebSockets();
    const rooms = await this.fcmRooms();
    console.log(`[broadcast] fcm_rooms=${JSON.stringify(rooms)}, ws_count=${allWs.length}`);

    // WS broadcast (works when connection is healthy)
    let wsSent = 0;
    let wsBlocked = 0;
    for (const ws of allWs) {
      const deviceId = this.getDeviceId(ws);
      try {
        const shouldSend = await this.shouldNotify(ws);
        if (shouldSend) {
          ws.send(await messageFor(ws));
          wsSent++;
          console.log(`[broadcast] WS sent to device=${deviceId}`);
        } else {
          wsBlocked++;
          const reason = await this.getBlockReason(ws);
          console.log(`[broadcast] WS blocked device=${deviceId} reason=${reason}`);
        }
      } catch (e) {
        console.log(`[broadcast] WS error device=${deviceId}: ${e}`);
      }
    }
    console.log(`[broadcast] WS total: sent=${wsSent}, blocked=${wsBlocked}`);

    // Always send FCM to all eligible devices (Android-side dedup handles overlap)
    // ws.send() can silently succeed on stale connections, so we cannot rely on
    // WS delivery to exclude devices from FCM.
    if (rooms.length > 0 && this.env.ALC_DEVICES) {
      // 呼び出しの記録 (送った・届いた・結果) を残す部屋。FCM で知らせない部屋と画面共有では残さない
      const newRoomId = rooms.find(r => r.room_id === registeredRoomId && !r.room_id.startsWith(SCREEN_SHARE_ROOM_PREFIX))?.room_id;
      console.log('[broadcast] FCM requesting to alc-devices');
      this.ctx.waitUntil(
        this.devicesPost('fcm-notify-call', { rooms, exclude_device_ids: [], ...(newRoomId ? { new_room_id: newRoomId } : {}) })
          .then(res => console.log(`[broadcast] FCM response: ${res.status}`))
          .catch(e => console.log(`[broadcast] FCM failed: ${e}`))
      );
    } else {
      console.log(`[broadcast] FCM skipped: rooms=${rooms.length}, devices=${!!this.env.ALC_DEVICES}`);
    }
  }

  /**
   * FCM で知らせる部屋とそのテナント。FCM は部屋と同じテナントの本番の端末すべてへ届くので、dev の部屋と、見る側を絞っている部屋
   * (画面共有の screen-sys-・テスト着信・携帯への電話)・端末からのテスト発信は渡さない。
   * テナントの無い古い部屋は、届ける相手が分からないので渡さずログに残す。
   */
  private async fcmRooms(): Promise<{ room_id: string; tenant_id: string }[]> {
    const entries = await this.ctx.storage.list<RoomEntry>({ prefix: 'room:' });
    return [...entries]
      .map(([k, entry]) => [k.replace('room:', ''), entry] as const)
      .filter(([id, entry]) => !isDevRoom(entry) && !isSysAdminScreenRoom(id) && !isSeatTestRoom(id) && !isPhoneRoom(id)
        && !id.startsWith(DEVICE_TEST_ROOM_PREFIX))
      .flatMap(([id, entry]) => {
        const tenant = tenantOfEntry(entry);
        if (tenant) return [{ room_id: id, tenant_id: tenant }];
        console.log(`[broadcast] FCM skipped room without tenant: ${id}`);
        return [];
      });
  }

  /**
   * alc-devices-worker の FCM の口 (`/api/devices/<path>`) を Service Binding で POST する。
   * `X-Internal-Secret` には INTERNAL_SHARED_SECRET (Secrets Store、introspect と同じ entry) を載せる。
   * 呼ぶ前に `this.env.ALC_DEVICES` が在ることを確かめること。
   */
  private async devicesPost(path: string, body: unknown): Promise<Response> {
    const secret = await resolveSecret(this.env.INTERNAL_SHARED_SECRET);
    return this.env.ALC_DEVICES!.fetch(`https://alc-devices/api/devices/${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(secret ? { 'X-Internal-Secret': secret } : {}),
      },
      body: JSON.stringify(body),
    });
  }

  private async shouldNotify(ws: WebSocket): Promise<boolean> {
    const deviceId = this.getDeviceId(ws);
    const schedule = await this.getSchedule(ws);
    if (!schedule) {
      console.log(`[shouldNotify] device=${deviceId} no_schedule → allow`);
      return true;
    }
    if (!schedule.enabled) {
      console.log(`[shouldNotify] device=${deviceId} schedule.enabled=false → block`);
      return false;
    }

    // JST = UTC+9
    const now = new Date();
    const jstOffset = 9 * 60;
    const utcMinutes = now.getUTCHours() * 60 + now.getUTCMinutes();
    const jstMinutes = (utcMinutes + jstOffset) % 1440;
    const jstHour = Math.floor(jstMinutes / 60);
    const jstMin = jstMinutes % 60;

    // JST day of week (0=日, 1=月, ..., 6=土)
    const jstTotalMinutes = now.getTime() + jstOffset * 60 * 1000;
    const jstDay = new Date(jstTotalMinutes).getUTCDay();

    // Day check
    if (!schedule.days.includes(jstDay)) {
      console.log(`Blocked: device=${this.getDeviceId(ws)} day=${jstDay} not in ${schedule.days}`);
      return false;
    }

    // Time check
    const current = jstHour * 60 + jstMin;
    const start = schedule.startHour * 60 + schedule.startMin;
    const end = schedule.endHour * 60 + schedule.endMin;

    let inRange: boolean;
    if (start <= end) {
      inRange = current >= start && current < end;
    } else {
      inRange = current >= start || current < end;
    }

    if (!inRange) {
      console.log(`Blocked: device=${this.getDeviceId(ws)} time=${jstHour}:${jstMin} not in ${schedule.startHour}:${schedule.startMin}-${schedule.endHour}:${schedule.endMin}`);
    }
    return inRange;
  }

  private async getBlockReason(ws: WebSocket): Promise<string> {
    const schedule = await this.getSchedule(ws);
    if (!schedule) return '';
    if (!schedule.enabled) return '着信OFFです';
    const now = new Date();
    const jstOffset = 9 * 60;
    const utcMinutes = now.getUTCHours() * 60 + now.getUTCMinutes();
    const jstMinutes = (utcMinutes + jstOffset) % 1440;
    const jstHour = Math.floor(jstMinutes / 60);
    const jstMin = jstMinutes % 60;
    const jstTotalMinutes = now.getTime() + jstOffset * 60 * 1000;
    const jstDay = new Date(jstTotalMinutes).getUTCDay();
    const dayNames = ['日', '月', '火', '水', '木', '金', '土'];
    if (!schedule.days.includes(jstDay)) {
      return `${dayNames[jstDay]}曜日はスケジュール外です`;
    }
    const pad = (n: number) => String(n).padStart(2, '0');
    return `現在${pad(jstHour)}:${pad(jstMin)} — スケジュール${pad(schedule.startHour)}:${pad(schedule.startMin)}〜${pad(schedule.endHour)}:${pad(schedule.endMin)}外です`;
  }

  /**
   * 見る側の dev と一致する部屋だけを返す — dev の購読者には dev の部屋だけ、dev でない
   * 購読者には dev でない部屋だけ。部屋の id を外へ出す経路は必ずここを通す
   * (絞り点はこの 1 か所、Refs ippoan/alc-app#387)。
   */
  private async getActiveRooms(viewerDev: boolean, viewer: Viewer): Promise<string[]> {
    const entries = await this.ctx.storage.list<RoomEntry>({ prefix: 'room:' });
    return [...entries]
      .map(([k, entry]) => [k.replace('room:', ''), entry] as const)
      .filter(([roomId, entry]) => sameDevAxis(roomId, entry, viewerDev) && visibleToViewer(roomId, entry, viewer))
      .map(([roomId]) => roomId);
  }
}
