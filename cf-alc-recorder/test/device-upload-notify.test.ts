import { describe, it, expect, vi } from "vitest";
import { notifyDeviceUpload, scheduleNotify } from "../src/device-upload-notify";

const N = { tenant_id: "t", device_id: "d", kind: "log" as const, r2_key: "device-log/t/d/1-kiosk.json", dev: false };

describe("device-upload-notify", () => {
  it("binding が無ければ何もしない", async () => {
    await expect(notifyDeviceUpload(undefined, N)).resolves.toBeUndefined();
  });

  it("応答が null でも落ちない", async () => {
    await expect(notifyDeviceUpload({ notifyDeviceUpload: async () => null }, N)).resolves.toBeUndefined();
  });

  it("ctx があれば waitUntil に載せ、無ければ待つ", async () => {
    const waitUntil = vi.fn();
    const task = Promise.resolve();
    await scheduleNotify({ waitUntil } as unknown as ExecutionContext, task);
    expect(waitUntil).toHaveBeenCalledWith(task);
    await expect(scheduleNotify(undefined, Promise.resolve())).resolves.toBeUndefined();
  });
});
