/**
 * 席の警報 (Refs ippoan/alc-app#1340)。運行管理者席が止まったら、選んだ携帯で警報を鳴らし、直ったら止める。
 *
 * - きっかけは 2 つ: 席の画面の購読からの `{type:"seat_alarm", active}` と、席の見張り (`seat-watch.ts`) の結果
 * - RecorderHub (テナントごとの DO) の storage に「鳴らしたいか (`want`)」と「最後に送れたもの (`sent`)」を席ごとに持ち、
 *   違うあいだだけ alc-devices の `seat-alarm-notify` へ送る。同じ合図が何度来ても、鳴らし直さない
 * - **送る前に `sent` を `"unknown"` にして 1 分後の alarm を予約する。** 送信中に DO が落ちても、応答だけ失われても、
 *   次に必ず送り直す
 * - 携帯や管理者の画面で「止めた」ことはここに入れない。席はまだ壊れているので、同じ故障では鳴り直さない
 */
import type { Env } from "./index";
import { resolveSecret } from "./auth";

/** 席ごとの状態の storage key prefix */
export const SEAT_ALARM_PREFIX = "seatalarm:";
/** 送れなかったとき、送り直すまでの間隔 */
export const SEAT_ALARM_RETRY_MS = 60_000;
/** 送り直す回数の上限 (初めの 1 回は含まない)。新しい合図が来たら数え直す */
export const SEAT_ALARM_MAX_RETRIES = 10;
/** 送信と名前の問い合わせの上限。足しても {@link SEAT_ALARM_RETRY_MS} より短くする (送信中に送り直しの alarm を迎えない) */
const NOTIFY_TIMEOUT_MS = 30_000;
const LABEL_TIMEOUT_MS = 5_000;
/** 席の名前が引けないとき、携帯に出す名前 */
const DEFAULT_LABEL = "点呼の席";

export interface SeatAlarmState {
  tenant_id: string;
  /** 開発用の席か (名前の頭に付ける)。席の画面の合図でだけ分かる */
  dev: boolean;
  want: boolean;
  /** 最後に送れたもの。送っている途中・結果が分からないときは `"unknown"` */
  sent: boolean | "unknown";
  /**
   * 今の `want` に変わった時刻。携帯が順番を決め、画面にも出すので、変わるたびに必ず増やし、送り直しでは変えない
   * (送り直しの「鳴らす」が、その間に管理者が押した「全部止める」を追い越さないためでもある)
   */
  at: number;
  /** 最後に送り始めた時刻。送り直しの間隔を数える */
  tried_at: number;
  /** 「止まった」「直った」の合図の時刻 (見張りは確かめを始めた時刻)。まだ無ければ 0 */
  true_at: number;
  false_at: number;
  /** 今の合図になってから送った回数 */
  tries: number;
}

export interface SeatAlarmSignal {
  tenantId: string;
  /** 席の鍵の ID (`alarm:<指紋>` でも `alarm-<指紋>` でもよい) */
  seatId: string;
  active: boolean;
  /** 見張りの結果のとき、確かめを始めた時刻。これより新しい逆向きの合図があれば、結果の方を捨てる */
  checkedAt?: number;
  /** 席の画面の合図のとき、開発用の席か */
  dev?: boolean;
}

type SeatAlarmEnv = Pick<Env, "ALC_DEVICES" | "AUTH_WORKER" | "INTERNAL_SHARED_SECRET">;

/** まだ送れておらず、送り直しの回数が残っているか */
function isPending(state: SeatAlarmState): boolean {
  return state.want !== state.sent && state.tries <= SEAT_ALARM_MAX_RETRIES;
}

export class SeatAlarm {
  /** 席ごとに走っている送信 (席ごとに 1 本) */
  private readonly running = new Map<string, Promise<void>>();

  constructor(
    private readonly storage: DurableObjectStorage,
    private readonly env: SeatAlarmEnv,
    /** DO の alarm の予約 (命令の期限切れと共用。早い方に合わせる) */
    private readonly reserveAlarm: (atMs: number) => Promise<void>,
  ) {}

  /** 合図を受けて状態に書き、要れば送る */
  async set({ tenantId, seatId: rawSeatId, active, checkedAt, dev }: SeatAlarmSignal): Promise<void> {
    // 購読は `alarm:`、見張りの設定は `alarm-`。同じ席を 2 つに分けない
    const seatId = rawSeatId.replace(":", "-");
    if (!this.env.ALC_DEVICES) {
      console.log(`[seat_alarm] ALC_DEVICES not bound, skip active=${active}`);
      return;
    }
    const key = SEAT_ALARM_PREFIX + seatId;
    const prev = await this.storage.get<SeatAlarmState>(key);
    const signalAt = checkedAt ?? Date.now();
    const oppositeAt = (active ? prev?.false_at : prev?.true_at) ?? 0;
    if (checkedAt !== undefined && oppositeAt > checkedAt) {
      console.log(`[seat_alarm] stale check ignored active=${active}`);
      return;
    }
    const prevAt = prev?.at ?? 0;
    const state: SeatAlarmState = {
      tenant_id: tenantId,
      dev: dev ?? prev?.dev ?? false,
      want: active,
      sent: prev?.sent ?? false,
      at: active === (prev?.want ?? false) ? prevAt : Math.max(Date.now(), prevAt + 1),
      tried_at: prev?.tried_at ?? 0,
      true_at: active ? Math.max(signalAt, prev?.true_at ?? 0) : (prev?.true_at ?? 0),
      false_at: active ? (prev?.false_at ?? 0) : Math.max(signalAt, prev?.false_at ?? 0),
      tries: 0,
    };
    await this.storage.put(key, state);
    await this.flush(seatId);
  }

  /** DO の alarm から呼ぶ。時間の来た席へ送り直し、まだの席は予約し直す */
  async resume(): Promise<void> {
    const now = Date.now();
    const entries = await this.storage.list<SeatAlarmState>({ prefix: SEAT_ALARM_PREFIX });
    await Promise.all(
      [...entries].filter(([, state]) => isPending(state)).map(([key, state]) => {
        const retryAt = state.tried_at + SEAT_ALARM_RETRY_MS;
        return retryAt <= now ? this.flush(key.slice(SEAT_ALARM_PREFIX.length)) : this.reserveAlarm(retryAt);
      }),
    );
  }

  /** 送る必要があれば送る。走っていればそれに任せる (送り終えたときに読み直すので、途中の合図も拾う) */
  private flush(seatId: string): Promise<void> {
    const running = this.running.get(seatId);
    if (running) return running;
    const started = this.send(seatId).finally(() => this.running.delete(seatId));
    this.running.set(seatId, started);
    return started;
  }

  private async send(seatId: string): Promise<void> {
    const key = SEAT_ALARM_PREFIX + seatId;
    for (;;) {
      const state = await this.storage.get<SeatAlarmState>(key);
      if (!state || !isPending(state)) return;
      const { want } = state;
      const now = Date.now();
      await this.storage.put(key, { ...state, sent: "unknown", tried_at: now, tries: state.tries + 1 } satisfies SeatAlarmState);
      await this.reserveAlarm(now + SEAT_ALARM_RETRY_MS);
      const ok = await this.notify(seatId, state);
      console.log(`[seat_alarm] active=${want} sent=${ok} tries=${state.tries + 1}`);
      // 送っているあいだに入った合図を消さないよう、読み直して `sent` だけ書く
      const latest = (await this.storage.get<SeatAlarmState>(key))!;
      if (ok) await this.storage.put(key, { ...latest, sent: want } satisfies SeatAlarmState);
      // 失敗は alarm に任せる。ただし途中で逆の合図が入っていたら、待たずにそちらを送る
      else if (latest.want === want) return;
    }
  }

  /** alc-devices へ送る。HTTP の失敗と、1 台も届かず失敗だけがあったときは false (送る相手が居ないのは成功) */
  private async notify(seatId: string, state: SeatAlarmState): Promise<boolean> {
    try {
      const secret = await resolveSecret(this.env.INTERNAL_SHARED_SECRET);
      const label = state.want ? await this.label(seatId, state, secret) : "";
      const res = await this.env.ALC_DEVICES!.fetch("https://alc-devices/api/devices/seat-alarm-notify", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(secret ? { "X-Internal-Secret": secret } : {}) },
        body: JSON.stringify({ tenant_id: state.tenant_id, seat_id: seatId, label, active: state.want, at: state.at }),
        signal: AbortSignal.timeout(NOTIFY_TIMEOUT_MS),
      });
      if (!res.ok) {
        await res.body?.cancel();
        console.log(`[seat_alarm] notify status=${res.status}`);
        return false;
      }
      const { sent, errors } = (await res.json()) as { sent: number; errors: number };
      return sent > 0 || errors === 0;
    } catch (e) {
      console.log("[seat_alarm] notify failed", e);
      return false;
    }
  }

  /** 携帯に出す席の名前。引けなくても警報は送る */
  private async label(seatId: string, state: SeatAlarmState, secret: string | null): Promise<string> {
    let label: string | null = null;
    try {
      const query = new URLSearchParams({ tenant_id: state.tenant_id, fingerprint: seatId.replace(/^alarm-/, "") });
      const res = await this.env.AUTH_WORKER.fetch(`https://auth-worker.internal/internal/alarm-keys/label?${query}`, {
        headers: { Authorization: secret ?? "" },
        signal: AbortSignal.timeout(LABEL_TIMEOUT_MS),
      });
      if (res.ok) label = ((await res.json()) as { label: string | null }).label;
      else await res.body?.cancel();
    } catch (e) {
      console.log("[seat_alarm] label unreadable", e);
    }
    return `${state.dev ? "開発用 " : ""}${label || DEFAULT_LABEL}`;
  }
}
