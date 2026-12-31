/**
 * admin (ブラウザ) 接続の認証ヘルパー。
 *
 * JWT の検証は auth-worker `POST /auth/introspect` に委譲する (JWT_SECRET を本
 * Worker に配布しない、cf-alc-recorder/src/auth.ts と同パターン)。
 *
 * introspect の認証は `Authorization: <INTERNAL_SHARED_SECRET>` (生の値、Bearer
 * prefix なし)。secret の値は log / response に一切出さない。
 */

/** auth-worker `/auth/introspect` 応答の必要 field。 */
export interface IntrospectResult {
  active: boolean;
  tenant_id?: string;
  role?: string;
  sub?: string;
  email?: string;
  exp?: number;
  /** 開発用の鍵 (dev端末) か。claim が無ければ応答に載らない = dev でない (Refs ippoan/auth-worker#593)。 */
  dev_device?: boolean;
}

/**
 * worker が introspect の結果から組み立てて DO へ渡すヘッダ ("1" = dev端末 / "0" = dev でない)。
 * client が同名のヘッダを付けてきても worker が必ず上書きするので、DO はこの値だけを信じてよい
 * (Refs ippoan/alc-app#387)。
 */
export const DEV_HEADER = "X-Alc-Signaling-Dev";

/** DO 側: worker が組み立てた DEV_HEADER を読む。無い / "1" 以外は dev でない。 */
export function isDevRequest(request: Request): boolean {
  return request.headers.get(DEV_HEADER) === "1";
}

/** client のヘッダを写したうえで DEV_HEADER を検証結果で上書きする (client の申告を捨てる)。 */
export function headersWithDev(request: Request, dev: boolean): Headers {
  const headers = new Headers(request.headers);
  headers.set(DEV_HEADER, dev ? "1" : "0");
  return headers;
}

/**
 * cam-room admin 接続を許可する role (JWT の role claim、Refs alc-app#129)。
 * `admin` = Google ログインの管理者、`device-tenko-manager` = 運行管理者席の鍵
 * (device JWT。遠隔点呼の画面はこちらで動く。運行管理者の user role は存在しない)。
 */
export const CAM_ADMIN_ROLES: readonly string[] = ["admin", "device-tenko-manager"];

/** Secrets Store binding (`.get()`) / 文字列 のいずれでも値を取り出す。 */
export async function resolveSecret(binding: unknown): Promise<string | null> {
  if (typeof binding === "string") return binding;
  if (binding && typeof (binding as { get?: unknown }).get === "function") {
    return (await (binding as { get(): Promise<string> }).get()) ?? null;
  }
  return null;
}

/**
 * auth-worker `/auth/introspect` を service binding 経由で叩く。
 * 応答が 200 以外 / JSON でない場合は null (設定不備扱い、caller が 503 を返す)。
 */
export async function introspectToken(
  authWorker: Fetcher,
  sharedSecret: string,
  token: string,
  origin: string,
): Promise<IntrospectResult | null> {
  try {
    const res = await authWorker.fetch("https://auth-worker.internal/auth/introspect", {
      method: "POST",
      headers: {
        Authorization: sharedSecret,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ token, origin }),
    });
    if (res.status !== 200) return null;
    return (await res.json()) as IntrospectResult;
  } catch {
    return null;
  }
}

/**
 * introspect 結果から admin WS ハンドシェイクの可否を決める (純粋関数)。
 * - `active` でない (署名不正 / exp 切れ / env 不一致) → 401
 * - role が "admin" / "device-tenko-manager" でない (viewer・他の device 鍵等) → 403
 */
export function decideCamAdminAuth(result: IntrospectResult | null | undefined): 401 | 403 | 101 {
  if (!result || result.active !== true) return 401;
  if (!result.role || !CAM_ADMIN_ROLES.includes(result.role)) return 403;
  return 101;
}

/**
 * 任意 token の introspect 結果から「dev端末の鍵か」を決める (純粋関数、Refs ippoan/alc-app#387)。
 * - `active` でない (署名不正 / exp 切れ / env 不一致 / introspect 失敗) → 401。
 *   「dev でない」に倒さない — 期限切れの token を付けた dev端末が本番側の部屋として
 *   登録されるのを防ぐ。
 * - dev かどうかは `dev_device === true` だけで決める (role や申告は見ない)。
 */
export function decideDevDevice(result: IntrospectResult | null | undefined): 401 | boolean {
  if (!result || result.active !== true) return 401;
  return result.dev_device === true;
}

/**
 * cam-room の device (拠点 PC の拡張 alc-cam) が持つ鍵の role。auth-worker `/device/alarm-token`
 * の usage=`cam-host` で CoreS3 の署名から発行される (kiosk の鍵は拡張に渡さない)。
 */
export const CAM_DEVICE_ROLE = "device-cam-host";

/**
 * cam-room の device に token を必須にするか。拠点の拡張は token 付きの版へ入れ替え済みなので true。
 * token 無しの device は 401。付けて来た device は検証する (落ちたら 401/403)。
 */
export const CAM_DEVICE_TOKEN_REQUIRED: boolean = true;

/** token を付けずに来た cam-room の device の可否 (純粋関数。既定は `CAM_DEVICE_TOKEN_REQUIRED`)。 */
export function decideCamDeviceWithoutToken(required: boolean = CAM_DEVICE_TOKEN_REQUIRED): 401 | 101 {
  return required ? 401 : 101;
}

/**
 * token を付けて来た cam-room の device の introspect 結果から可否を決める (純粋関数)。
 * - `active` でない → 401
 * - role が `device-cam-host` でない (kiosk の鍵・admin 等) → 403
 */
export function decideCamDeviceAuth(result: IntrospectResult | null | undefined): 401 | 403 | 101 {
  if (!result || result.active !== true) return 401;
  if (result.role !== CAM_DEVICE_ROLE) return 403;
  return 101;
}

/** 拠点 PC の担当カメラ (auth-worker の端末用 proxy 経由で alc-cam ingest の `GET /cameras/mine`) */
export const CAM_MINE_PATH = "/device-data-proxy/api/cam-clips/cameras/mine";

/**
 * 拠点 PC の鍵 (`device-cam-host`) で**見る側** (role=admin) として来たとき、その部屋がその拠点 PC の
 * 担当カメラ (配信担当に入っているカメラ) かを確かめる。点呼の画面 (キオスク) の ≡「この拠点のカメラ」が、
 * 管理者ログインなしで自分の拠点のカメラだけを見るための口。他の拠点のカメラ・一覧には入れない。
 *
 * 担当は拡張と同じ `/cameras/mine` を同じ鍵で引いて決める (鍵の sub = `alarm:<fp>` が配信担当に入っているカメラ)。
 * 応答には RTSP の資格情報も載るが、ここでは id だけを見て捨てる。引けない・読めないときは入れない。
 */
export async function camHostStreamsRoom(authWorker: Fetcher, token: string, roomId: string): Promise<boolean> {
  return cameraListHasRoom(authWorker, CAM_MINE_PATH, { Authorization: `Bearer ${token}` }, roomId);
}

/** 見る側の鍵で引くカメラの一覧 (alc-cam ingest の `GET /cameras`)。管理者ログインの JWT は画面用の proxy、席の鍵は端末用の proxy */
export const CAM_LIST_BROWSER_PATH = "/alc-proxy/api/cam-clips/cameras";
export const CAM_LIST_DEVICE_PATH = "/device-data-proxy/api/cam-clips/cameras";

/**
 * 見る側 (admin・運行管理者席の鍵) が入ろうとしている部屋が、**その鍵のテナントのカメラ**かを確かめる。
 * role だけでは、他のテナントの admin でもカメラの id (= 部屋の名前) を知っていれば入れてしまうため。
 *
 * 一覧は見る人の鍵そのもので引く。テナントは auth-worker が鍵から付け直し、ingest の RLS が絞るので、
 * ここにテナントの id を書かずに済む (拠点 PC の鍵の `camHostStreamsRoom` と同じ形)。
 * 管理者ログインの JWT は `/alc-proxy` (consumer の証明に INTERNAL_SHARED_SECRET を `X-Alc-Proxy-Secret` に載せ、
 * ACL 用の origin を `X-Alc-Proxy-Origin` で渡す)、device の鍵 (`device-` で始まる role) は `/device-data-proxy` で引く。
 * 引けない・読めないときは入れない。
 */
export async function viewerSeesRoom(
  authWorker: Fetcher,
  sharedSecret: string,
  token: string,
  role: string,
  roomId: string,
  origin: string,
): Promise<boolean> {
  if (role.startsWith("device-")) {
    return cameraListHasRoom(authWorker, CAM_LIST_DEVICE_PATH, { Authorization: `Bearer ${token}` }, roomId);
  }
  return cameraListHasRoom(
    authWorker,
    CAM_LIST_BROWSER_PATH,
    { Authorization: `Bearer ${token}`, "X-Alc-Proxy-Secret": sharedSecret, "X-Alc-Proxy-Origin": origin },
    roomId,
  );
}

/** auth-worker 経由でカメラの一覧 (`{ cameras: [{ id }] }`) を引き、`roomId` が含まれるか。資格情報などは id 以外読まずに捨てる */
async function cameraListHasRoom(
  authWorker: Fetcher,
  path: string,
  headers: Record<string, string>,
  roomId: string,
): Promise<boolean> {
  try {
    const res = await authWorker.fetch(`https://auth-worker.internal${path}`, { headers });
    if (res.status !== 200) return false;
    const body = (await res.json()) as { cameras?: Array<{ id?: unknown }> };
    return (body.cameras ?? []).some((c) => c.id === roomId);
  } catch {
    return false;
  }
}

/**
 * worker が `/room` と `/cam-room` の device の鍵から取り出した sub を DO へ渡すヘッダ。DEV_HEADER と同じく
 * client が付けてきた同名のヘッダは worker が必ず消す / 上書きするので、DO はこの値だけを信じてよい。
 */
export const DEVICE_SUB_HEADER = "X-Alc-Signaling-Device-Sub";

/**
 * 画面共有の部屋の id の接頭辞。web 側の定数 `SCREEN_SHARE_ROOM_PREFIX`
 * (`web/app/utils/it-tenko.ts`) と同じ値 — 別 package で import できないので、変えるときは両方。
 */
export const SCREEN_SHARE_ROOM_PREFIX = 'screen-';

/**
 * システム管理者に見せる画面共有の部屋の id の接頭辞。web の `SYSADMIN_SCREEN_SHARE_ROOM_PREFIX`
 * (`web/app/utils/it-tenko.ts`) と同じ値 — 別 package で import できないので、変えるときは両方。
 *
 * どの部屋も鍵とテナントの一致を求める (`decideMemberAuth`) が、この部屋はさらに鍵の種類も絞る: 送る側 (device) は端末の鍵 (`device-` で始まる role)、
 * 見る側 (admin・部屋の一覧) はシステム管理者の鍵 (`admin`)。
 */
export const SYSADMIN_SCREEN_ROOM_PREFIX = "screen-sys-";

export function isSysAdminScreenRoom(roomId: string): boolean {
  return roomId.startsWith(SYSADMIN_SCREEN_ROOM_PREFIX);
}

/**
 * worker が introspect の結果から組み立てて DO へ渡す、鍵のテナント (部屋に入る側も、一覧を見る側も)。
 * client が同名のヘッダを付けてきても worker が必ず消す / 上書きするので、DO はこの値だけを信じてよい。
 */
export const TENANT_HEADER = "X-Alc-Signaling-Tenant";

/** DO 側: worker が組み立てた TENANT_HEADER を読む (無ければ null)。 */
export function tenantOf(request: Request): string | null {
  return request.headers.get(TENANT_HEADER) || null;
}

/**
 * 携帯への電話の部屋の id の接頭辞。web の `PHONE_ROOM_PREFIX` (`web/app/utils/it-tenko.ts`) と同じ値 — 変えるときは両方。
 */
export const PHONE_ROOM_PREFIX = "phone-";

export function isPhoneRoom(roomId: string): boolean {
  return roomId.startsWith(PHONE_ROOM_PREFIX);
}

/**
 * 運行者の端末からのテスト発信の部屋の id の接頭辞。web の `DEVICE_TEST_ROOM_PREFIX` (`web/app/utils/test-call-stream.ts`) と
 * 同じ値 — 変えるときは両方。見える相手は点呼の部屋と同じで、FCM にだけ載せない
 */
export const DEVICE_TEST_ROOM_PREFIX = "device-test_";

/** システム管理者に見せる画面共有を見る鍵の role */
export const SYSADMIN_ROLE = "admin";

/**
 * システム管理者に見せる画面共有の部屋に入れる鍵か (純粋関数)。入れるならその鍵のテナントを返す。
 * - introspect が落ちた / active でない → 401
 * - テナントが無い・role が合わない → 403
 *   (device = 端末の鍵 `device-…`、admin = システム管理者の鍵 `admin`)
 */
export function decideSysScreenAuth(
  result: IntrospectResult | null | undefined,
  role: "device" | "admin",
): 401 | 403 | string {
  if (!result || !result.active) return 401;
  if (!result.tenant_id || !result.role) return 403;
  const ok = role === "device" ? result.role.startsWith("device-") : result.role === SYSADMIN_ROLE;
  return ok ? result.tenant_id : 403;
}

/**
 * 部屋・部屋の一覧に入れる鍵か (純粋関数)。登録済みの端末でもログイン済みの人でもよい。入れるならその鍵のテナントを返す。
 * 鍵が無い・検証に落ちた → 401、テナントの無い鍵 → 403
 */
export function decideMemberAuth(result: IntrospectResult | null | undefined): 401 | 403 | string {
  if (!result || !result.active) return 401;
  return result.tenant_id || 403;
}

/**
 * 呼び出しの試し・受ける時間帯・つながっている端末の一覧に使える鍵か (純粋関数)。ログインした人の鍵だけを通し、そのテナントを返す。
 * 運行管理者の鍵も role は viewer なので、人の role では絞らない (同じ画面の `/api/devices` と同じ範囲)。
 * 鍵が無い・検証に落ちた → 401、端末の鍵 (`device-…`)・role の無い鍵・テナントの無い鍵 → 403
 */
export function decideLoginAuth(result: IntrospectResult | null | undefined): 401 | 403 | string {
  const tenant = decideMemberAuth(result);
  if (typeof tenant !== "string") return tenant;
  const role = result?.role;
  return role && !role.startsWith("device-") ? tenant : 403;
}

/** 一覧を見る側がシステム管理者の鍵か ("1")。screen-sys- の部屋を見せるかに使う。TENANT_HEADER と同じく worker だけが書く */
export const SYSADMIN_HEADER = "X-Alc-Signaling-Sysadmin";

/** DO 側: worker が組み立てた SYSADMIN_HEADER を読む */
export function isSysAdminRequest(request: Request): boolean {
  return request.headers.get(SYSADMIN_HEADER) === "1";
}

/**
 * 運行管理者席へのテスト着信の部屋 (`seat-test-<席の端末 ID>_<乱数>`)。システム管理者のタブ「テスト着信」が
 * 乗務員の端末の代わりに入る。部屋の一覧には、その端末 ID を名乗った見る側 (`?seat=`) にだけ出す —
 * ほかの席 (古い版も) を鳴らさないため。名乗りは鍵で確かめない (出るのはテスト着信だけ)。
 */
export const SEAT_TEST_ROOM_PREFIX = "seat-test-";

/** テスト着信の部屋か (宛先の形が崩れていても true。そういう部屋は誰にも見せない) */
export function isSeatTestRoom(roomId: string): boolean {
  return roomId.startsWith(SEAT_TEST_ROOM_PREFIX);
}

/** テスト着信の部屋の宛先の席の端末 ID。テスト着信の部屋でない・形が崩れていれば null */
export function seatOfTestRoom(roomId: string): string | null {
  if (!isSeatTestRoom(roomId)) return null;
  const rest = roomId.slice(SEAT_TEST_ROOM_PREFIX.length);
  const i = rest.lastIndexOf("_");
  return i > 0 ? rest.slice(0, i) : null;
}

/**
 * worker が `?seat=` から写す、見る側の席の端末 ID。client が同名のヘッダを付けてきても worker が消す /
 * 上書きするので、DO はこの値だけを読む。
 */
export const SEAT_HEADER = "X-Alc-Signaling-Seat";

/** DO 側: worker が写した SEAT_HEADER を読む (無ければ null)。 */
export function seatOf(request: Request): string | null {
  return request.headers.get(SEAT_HEADER) || null;
}

/** client のヘッダを写したうえで DEV_HEADER と TENANT_HEADER を worker の決めた値で上書きする。 */
export function headersFor(request: Request, dev: boolean, tenant: string | null): Headers {
  const headers = headersWithDev(request, dev);
  headers.delete(TENANT_HEADER);
  if (tenant) headers.set(TENANT_HEADER, tenant);
  return headers;
}
