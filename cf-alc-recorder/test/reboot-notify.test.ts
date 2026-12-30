import { beforeEach, describe, it, expect, vi } from "vitest";
import { env, SELF } from "cloudflare:test";
import { notifyReboots, parseBootReports, rebootStateKey, type RebootNotifyEnv } from "../src/reboot-notify";
import { SEAT_WATCH_CONFIG_KEY } from "../src/seat-watch";

/** 組み立てたメール。テストの workerd に mimetext が使う node:os が無いので、組み立てだけ差し替える */
const built = vi.hoisted(() => [] as { subject: string; body: string }[]);
vi.mock("mimetext", () => ({
  createMimeMessage: () => {
    const mail = { subject: "", body: "" };
    built.push(mail);
    return {
      setSender: () => {},
      setRecipient: () => {},
      setSubject: (s: string) => { mail.subject = s; },
      addMessage: (m: { data: string }) => { mail.body = m.data; },
      asRaw: () => "From: from@example.com\r\nTo: to@example.com\r\nMessage-ID: <1@example.com>\r\n\r\nx",
    };
  },
}));

const DEVICE = "alarm:0000000000000001";
const AT = Date.UTC(2026, 11, 29, 15, 8);
const line = (seq: number, reset = "sw", cause = "usb_silence") =>
  `EVT BOOT_REPORT seq=${seq} reset=${reset} cause=${cause}`;

/** 席の見張りの設定の中身。R2 はほかのテストのファイルと共有で並行に走るので、設定だけは R2 に書かない */
let seatConfig: string | null = null;
const bucket = {
  get: async (key: string) => {
    if (key !== SEAT_WATCH_CONFIG_KEY) return env.CRASH_LOGS.get(key);
    return seatConfig === null ? null : new Response(seatConfig);
  },
  put: (key: string, value: string) => env.CRASH_LOGS.put(key, value),
} as unknown as R2Bucket;

beforeEach(() => {
  built.length = 0;
  seatConfig = null;
});

function setup(tenant: string, over: Partial<RebootNotifyEnv> = {}) {
  const mails: { subject: string; body: string }[] = [];
  const notifyEnv = {
    CRASH_LOGS: bucket,
    CRASH_EMAIL: { send: async () => { mails.push(built.at(-1)!); } },
    NOTIFY_EMAIL_FROM: "from@example.com",
    NOTIFY_EMAIL_TO: "to@example.com",
    ...over,
  } as unknown as RebootNotifyEnv;
  const key = rebootStateKey(tenant, DEVICE);
  return {
    mails,
    post: (...lines: string[]) => notifyReboots(notifyEnv, tenant, DEVICE, lines.join("\n"), AT),
    save: (seq: number) => env.CRASH_LOGS.put(key, JSON.stringify({ seq })),
    saved: async () => (await (await env.CRASH_LOGS.get(key))?.json<{ seq: number }>())?.seq,
  };
}

describe("reboot-notify", () => {
  it.each([
    ["sw", "usb_silence", "PC からの合図が途切れたため"],
    ["sw", "nfc_stall", "カードの読み取りが止まったため"],
    ["sw", "new_cause", "機械の判断 (new_cause)"],
    ["panic", "-", "プログラムの異常のため"],
    ["int_wdt", "-", "機械の処理が止まったため"],
    ["task_wdt", "-", "機械の処理が止まったため"],
    ["wdt", "-", "機械の処理が止まったため"],
    ["cpu_lockup", "-", "機械の処理が止まったため"],
    ["brownout", "-", "電源の電圧が下がったため"],
    ["pwr_glitch", "-", "電源の電圧が下がったため"],
  ])("メールする: reset=%s cause=%s", async (reset, cause, reason) => {
    const { mails, post, saved } = setup(`reboot-mail-${reset}-${cause}`);
    await post(line(3, reset, cause));
    expect(mails).toHaveLength(1);
    expect(mails[0]!.subject).toBe(`[alc] 自動再起動: ${DEVICE}`);
    expect(mails[0]!.body).toContain(`理由: ${reason}\n記録: ${line(3, reset, cause)}`);
    expect(mails[0]!.body).toContain("届いた時刻: 12/30 00:08 (日本時間)");
    expect(await saved()).toBe(3);
  });

  it.each(["poweron", "usb", "sw", "ext", "jtag", "unknown"])(
    "メールしないが、番号は進める: reset=%s cause=-",
    async (reset) => {
      const { mails, post, saved } = setup(`reboot-quiet-${reset}`);
      await post(line(3, reset, "-"));
      expect(mails).toHaveLength(0);
      expect(await saved()).toBe(3);
    },
  );

  it("新しい行が複数あれば 1 通にまとめ、知らせない種類は載せない", async () => {
    const { mails, post, saved } = setup("reboot-many");
    await post(line(1), "10:00:00.000 EVT OTHER", line(2, "poweron", "-"), line(3, "panic", "-"));
    expect(mails).toHaveLength(1);
    expect(mails[0]!.body).toContain(line(1));
    expect(mails[0]!.body).not.toContain("poweron");
    expect(mails[0]!.body).toContain(line(3, "panic", "-"));
    expect(await saved()).toBe(3);
  });

  it("★ 本文に 5 と 6 があり保存値が 6 なら、何もしない", async () => {
    const { mails, post, save, saved } = setup("reboot-dup");
    await save(6);
    await post(line(5), line(6));
    expect(mails).toHaveLength(0);
    expect(await saved()).toBe(6);
  });

  it("同じ行が何度届いても 1 通で、増えた行だけを次に知らせる", async () => {
    const { mails, post } = setup("reboot-repeat");
    await post(line(5));
    await post(line(5));
    expect(mails).toHaveLength(1);
    await post(line(5), line(6));
    expect(mails).toHaveLength(2);
    expect(mails[1]!.body).not.toContain("seq=5");
    expect(mails[1]!.body).toContain("seq=6");
  });

  it("番号が初期化された機体は、下がった所から後ろだけを新しいとみなし、古い番号が残ったまま届いても知らせ直さない", async () => {
    const { mails, post, save, saved } = setup("reboot-reset");
    await save(6);
    await post(line(5), line(6), line(1));
    expect(mails).toHaveLength(1);
    expect(mails[0]!.body).not.toMatch(/seq=[56]/);
    expect(await saved()).toBe(1);
    await post(line(5), line(6), line(1));
    expect(mails).toHaveLength(1);
    await post(line(5), line(6), line(1), line(2));
    expect(mails).toHaveLength(2);
    expect(mails[1]!.body).not.toMatch(/seq=[156]/);
    expect(await saved()).toBe(2);
  });

  it("番号が保存値より小さく、本文の中で下がっていなければ、全部を新しいとみなす", async () => {
    const { mails, post, save, saved } = setup("reboot-reset-only-new");
    await save(9);
    await post(line(1), line(2));
    expect(mails).toHaveLength(1);
    expect(mails[0]!.body).toMatch(/seq=1[^]*seq=2/);
    expect(await saved()).toBe(2);
  });

  it("seq=0 はメールせず、ほかの行の判定にも番号にも使わない", async () => {
    const { mails, post, save, saved } = setup("reboot-zero");
    await save(4);
    await post(line(0));
    await post(line(4), line(0));
    expect(mails).toHaveLength(0);
    expect(await saved()).toBe(4);
  });

  it("ほかの行の途中に連結されていても見つけ、合った部分だけを載せる", async () => {
    const { mails, post } = setup("reboot-joined");
    await post(`10:00:00.000 I (12) nfc: idle_beforeEVT BOOT_REPORT seq=7 reset=sw cause=usb_silenceafter=1`);
    expect(mails[0]!.body).toContain(`記録: ${line(7)}`);
    expect(mails[0]!.body).not.toMatch(/before|after/);
    expect(parseBootReports(`x${line(8, "poweron", "-")}EVT NEXT ${line(9)}EVT NEXT`).map((r) => r.line)).toEqual([
      line(8, "poweron", "-"),
      line(9),
    ]);
  });

  it("形の違う行・起動の行が無い本文では何もしない", async () => {
    const { mails, post, saved } = setup("reboot-none");
    await post("EVT BOOT_REPORT seq= reset=sw cause=usb_silence", "EVT BOOT reset=sw", "EVT BOOT_REPORT seq=1 reset=sw");
    expect(mails).toHaveLength(0);
    expect(await saved()).toBeUndefined();
  });

  it("メールを送れなければ番号を進めず、次に届いたときに送り直す", async () => {
    const failing = setup("reboot-fail", {
      CRASH_EMAIL: { send: async () => { throw new Error("boom"); } } as unknown as SendEmail,
    });
    await failing.post(line(2));
    expect(await failing.saved()).toBeUndefined();
    const { mails, post, saved } = setup("reboot-fail");
    await post(line(2));
    expect(mails).toHaveLength(1);
    expect(await saved()).toBe(2);
  });

  it("席の見張りの設定に在れば名前を添える (設定は alarm-、端末は alarm:)。別のテナントの名前は使わない", async () => {
    const seat = { device_id: "alarm-0000000000000001" };
    seatConfig = JSON.stringify({ seats: [
      { ...seat, tenant_id: "reboot-other", label: "other-seat" },
      { ...seat, tenant_id: "reboot-label", label: "test-seat" },
    ] });
    const { mails, post } = setup("reboot-label");
    await post(line(1));
    expect(mails[0]!.subject).toBe("[alc] 自動再起動: test-seat");
    expect(mails[0]!.body).toContain(`端末: test-seat (${DEVICE})`);
  });

  it("設定が壊れていても、端末の ID でメールする", async () => {
    seatConfig = "{broken";
    const { mails, post } = setup("reboot-config-broken");
    await post(line(1));
    expect(mails.map((m) => m.subject)).toEqual([`[alc] 自動再起動: ${DEVICE}`]);
  });

  it("R2 の失敗を投げない", async () => {
    const { mails, post } = setup("reboot-r2-fail", {
      CRASH_LOGS: { get: async () => { throw new Error("boom"); } } as unknown as R2Bucket,
    });
    await post(line(1));
    expect(mails).toHaveLength(0);
  });
});

describe("POST /device-log からの呼び出し", () => {
  const DEVICE_KIOSK = rebootStateKey("tenant-1", "device-kiosk-1");
  const upload = async (token: string, source: string, seq: number) => {
    const res = await SELF.fetch("https://recorder.test/device-log", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ source, reason: "periodic", text: line(seq, "poweron", "-") }),
    });
    expect(res.status).toBe(200);
    await res.text();
  };

  it("本番の端末の vein-station だけを見る", async () => {
    const before = (await env.CRASH_LOGS.list({ prefix: "reboot-notify/tenant-1/" })).objects.map((o) => o.key);
    expect(before).toEqual([]);
    await upload("kiosk-token", "kiosk", 1);
    await upload("kiosk-token-dev", "vein-station", 2);
    await upload("kiosk-token", "vein-station", 3);
    await vi.waitFor(async () => {
      expect(await (await env.CRASH_LOGS.get(DEVICE_KIOSK))?.json()).toEqual({ seq: 3 });
    });
    const after = (await env.CRASH_LOGS.list({ prefix: "reboot-notify/" })).objects.map((o) => o.key);
    expect(after.filter((k) => k.includes("kiosk"))).toEqual([DEVICE_KIOSK]);
  });
});
