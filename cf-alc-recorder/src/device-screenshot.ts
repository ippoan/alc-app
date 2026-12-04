/**
 * 開発用の端末の画面の写しの受け口 `POST /device-screenshot`。
 *
 * 開発用の端末 (キオスク・運行管理者席) の画面の下の「画面送信」が、いま映っている画面を画像にして上げる。
 * 開発の側はそれを R2 から読み、遠隔操作でつながなくても画面を見て指示できる。
 * 保存先は `/device-log` と同じ R2 (`CRASH_LOGS`) の `device-screenshot/` の下で、backend へは転送しない。
 *
 * **開発用の鍵の端末だけ** 受け付ける。本番の端末の画面には乗務員の氏名などが映るため、
 * 本番の鍵では 403 にする (画面のボタンも開発用の端末にしか出さない)。
 * tenant / 端末の ID は introspect 済みの JWT からだけ取り、本文には名乗らせない。
 */

/** 受け付ける画像の形式 (Content-Type → 拡張子) */
export const DEVICE_SCREENSHOT_TYPES: ReadonlyMap<string, string> = new Map([
  ["image/png", "png"],
  ["image/jpeg", "jpg"],
  ["image/webp", "webp"],
]);

/** 画像の上限 (バイト)。1920×1080 の PNG に余裕を見た値 */
export const DEVICE_SCREENSHOT_MAX_BYTES = 8 * 1024 * 1024;

/** `path` (どの画面か。URL の path と query) の上限 (文字数) */
const PATH_MAX = 300;

export type ParseScreenshotResult =
  | { ok: true; ext: string; contentType: string; path: string }
  | { ok: false; error: "invalid_content_type" | "invalid_path" };

/** Content-Type と `?path=` を検査する */
export function parseScreenshotRequest(contentType: string | null, url: URL): ParseScreenshotResult {
  const type = (contentType ?? "").split(";")[0]!.trim().toLowerCase();
  const ext = DEVICE_SCREENSHOT_TYPES.get(type);
  if (!ext) return { ok: false, error: "invalid_content_type" };
  const path = url.searchParams.get("path") ?? "";
  if (path.length > PATH_MAX || !(path === "" || path.startsWith("/"))) return { ok: false, error: "invalid_path" };
  return { ok: true, ext, contentType: type, path };
}

/** R2 の key。`device-screenshot/<tenant>/<端末>/<受けた時刻 13 桁>.<拡張子>` (prefix 一覧が古い順に並ぶ) */
export function deviceScreenshotKey(tenantId: string, deviceId: string, receivedAtMs: number, ext: string): string {
  return `device-screenshot/${tenantId}/${deviceId}/${String(receivedAtMs).padStart(13, "0")}.${ext}`;
}

/** 1 枚を R2 へ保存して key を返す */
export async function storeDeviceScreenshot(
  bucket: R2Bucket,
  tenantId: string,
  deviceId: string,
  image: ArrayBuffer,
  meta: { contentType: string; ext: string; path: string },
  receivedAtMs: number,
): Promise<string> {
  const key = deviceScreenshotKey(tenantId, deviceId, receivedAtMs, meta.ext);
  await bucket.put(key, image, {
    httpMetadata: { contentType: meta.contentType },
    customMetadata: { tenant_id: tenantId, device_id: deviceId, path: meta.path, received_at_ms: String(receivedAtMs) },
  });
  console.log(`[device_screenshot] stored key=${key} bytes=${image.byteLength} path=${meta.path}`);
  return key;
}
