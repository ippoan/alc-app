import { resolveSecret } from './auth';

/**
 * 拠点カメラ (cam-room) と、システム管理者に見せる画面共有 (screen-sys-) の見る側に渡す TURN の中継
 * (Cloudflare Realtime TURN)。
 *
 * 拠点の回線の NAT が厳しいと、STUN だけでは見る側と拠点 PC の P2P が通らない (北九州で、同じ LAN では映るのに
 * よそからは繋がらなかった)。見る側が TURN の中継先 (relay 候補) を持てば、拠点 PC (alc-cam host。TURN を持たない)
 * は自分の回線から中継先へ送るだけで繋がる。中継になった接続だけ映像が Cloudflare を通り、P2P で通る拠点は今までどおり。
 *
 * 画面共有も同じ: 社員アプリの携帯は、同じ Wi-Fi でも直接つながらないことがある (Refs ippoan/alc-app#1250)。
 *
 * 認証情報は TURN キー (`TURN_KEY_ID` / `TURN_KEY_API_TOKEN`) から都度、短い期限で発行する
 * (`POST https://rtc.live.cloudflare.com/v1/turn/keys/{id}/credentials/generate-ice-servers`)。
 * キーが無い・発行に失敗したときは空 (= 見る側は今までどおり STUN だけで繋ぐ)。キーの値はログにも応答にも出さない。
 */

/** 発行する認証情報の有効期間 (秒)。見ているあいだに切れないよう 1 日 */
export const TURN_CREDENTIAL_TTL_SECONDS = 86_400;

export const TURN_GENERATE_URL = (keyId: string) =>
  `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`;

export interface IceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

/** ブラウザは 53 番 (DNS) への TURN を待たされることがあるので外す (Cloudflare の案内どおり) */
export function dropPort53(servers: IceServer[]): IceServer[] {
  return servers
    .map((s) => ({ ...s, urls: (Array.isArray(s.urls) ? s.urls : [s.urls]).filter((u) => !/:53(\?|$)/.test(u)) }))
    .filter((s) => s.urls.length > 0);
}

/** TURN の ICE サーバー (認証情報付き) を発行する。キーが無い・失敗は [] */
export async function fetchTurnIceServers(
  keyIdBinding: unknown,
  apiTokenBinding: unknown,
  fetcher: typeof fetch = fetch,
): Promise<IceServer[]> {
  try {
    // 正本 (GCP SM) に手で入れた値は末尾に改行が付いていることがある。URL とヘッダーが壊れるので落とす
    const keyId = (await resolveSecret(keyIdBinding))?.trim();
    const apiToken = (await resolveSecret(apiTokenBinding))?.trim();
    if (!keyId || !apiToken) {
      console.warn('[turn] TURN key not configured');
      return [];
    }
    const res = await fetcher(TURN_GENERATE_URL(keyId), {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl: TURN_CREDENTIAL_TTL_SECONDS }),
    });
    if (!res.ok) {
      // 値は出さない (状態コードだけ)
      console.warn(`[turn] generate-ice-servers failed status=${res.status}`);
      return [];
    }
    const body = (await res.json()) as { iceServers?: unknown };
    if (!Array.isArray(body.iceServers)) {
      console.warn('[turn] generate-ice-servers: no iceServers in response');
      return [];
    }
    return dropPort53(body.iceServers as IceServer[]);
  } catch (e) {
    console.warn(`[turn] generate-ice-servers error ${e instanceof Error ? e.name : typeof e}`);
    return [];
  }
}
