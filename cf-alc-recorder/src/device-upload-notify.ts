/**
 * 端末の画面下の「ログ送信」「画面送信」を R2 に保存したあと、auth-worker に知らせる
 * (MCP events の `alc.device_upload`。auth-worker の `InternalEntrypoint.notifyDeviceUpload`)。
 *
 * 渡すのは「どのテナントのどの端末が、何を、どの R2 の key に保存したか」だけで、
 * 中身 (ログ本文・画像) は渡さない。知らせられなくても保存の応答は変えない
 * (binding が無い・RPC が失敗したら log に 1 行残して終わり)。
 */

/** 「ログ送信」ボタンから上げたときの `reason`。この reason の `/device-log` だけを知らせる */
export const DEVICE_LOG_BUTTON_REASON = "button";

export interface DeviceUploadNotice {
  tenant_id: string;
  device_id: string;
  kind: "log" | "screenshot";
  r2_key: string;
  dev: boolean;
  path?: string;
  size?: number;
}

/** auth-worker の `[[services]] entrypoint = "InternalEntrypoint"` のうち、ここで使う口だけ */
export interface AuthRpc {
  notifyDeviceUpload(notice: DeviceUploadNotice): Promise<unknown>;
}

export async function notifyDeviceUpload(rpc: AuthRpc | undefined, notice: DeviceUploadNotice): Promise<void> {
  if (!rpc) return;
  try {
    const r = (await rpc.notifyDeviceUpload(notice)) as { delivered?: unknown; reason?: unknown } | null;
    if (r && r.delivered === false && r.reason !== "no_subscriber") {
      console.log(`[device_upload_notify] not delivered reason=${String(r.reason)} kind=${notice.kind}`);
    }
  } catch (e) {
    console.log(`[device_upload_notify] rpc failed kind=${notice.kind}`, e);
  }
}

/** 応答を待たせないよう waitUntil に載せる (ctx が無い呼び出し = テストでは待つ) */
export async function scheduleNotify(ctx: ExecutionContext | undefined, task: Promise<void>): Promise<void> {
  if (ctx) ctx.waitUntil(task);
  else await task;
}
