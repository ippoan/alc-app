import { describe, it, expect } from "vitest";
import { SELF, env } from "cloudflare:test";
import type { Env } from "../src/index";
import {
  ANONYMOUS_SENDER,
  BUG_REPORT_MAX_IMAGES,
  bugReportDestinations,
  bugReportMailBody,
  bugReportPrefix,
  formatJst,
  isLineworksSender,
  notifyBugReportByEmail,
  notifyBugReportByLineworks,
  senderFromIntrospect,
  toBase64,
  type BugReport,
} from "../src/bug-report";

declare module "cloudflare:test" {
  interface ProvidedEnv extends Env {}
}

const BASE = "https://alc-recorder.test";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

function form(fields: Record<string, string>, images: Blob[] = []): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.append(k, v);
  images.forEach((b, i) => f.append("image", b, `shot${i}.png`));
  return f;
}

async function post(body: FormData | string, token?: string, origin?: string): Promise<Response> {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (origin) headers.Origin = origin;
  if (typeof body === "string") headers["Content-Type"] = "text/plain";
  return SELF.fetch(`${BASE}/bug-report`, { method: "POST", headers, body });
}

describe("POST /bug-report (不具合の報告)", () => {
  it("★ 鍵なしでも受け、R2 の bug-report/anonymous/ に本文と画像を残す", async () => {
    const res = await post(
      form({ text: "ボタンが押せない\n2 行目", path: "/?tab=bp", version: "0.0.999", user_agent: "UA", reporter: "山田" }, [
        new Blob([PNG], { type: "image/png" }),
      ]),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { stored: string; mailed: boolean };
    expect(body.stored).toMatch(/^bug-report\/anonymous\/\d{13}\/$/);
    // テストには send_email binding が無いので送らない
    expect(body.mailed).toBe(false);
    const img = await env.CRASH_LOGS.get(`${body.stored}1.png`);
    expect(new Uint8Array(await img!.arrayBuffer())).toEqual(PNG);
    const json = JSON.parse(await (await env.CRASH_LOGS.get(`${body.stored}report.json`))!.text());
    expect(json).toMatchObject({
      text: "ボタンが押せない\n2 行目",
      path: "/?tab=bp",
      version: "0.0.999",
      user_agent: "UA",
      reporter: "山田",
      images: ["1.png"],
      channel: null,
      sender: ANONYMOUS_SENDER,
    });
  });

  it("鍵が通れば tenant の下に置き、送り主を残す。無効な鍵は匿名", async () => {
    const res = await post(form({ text: "x" }), "kiosk-token-dev");
    const body = (await res.json()) as { stored: string };
    expect(body.stored).toMatch(/^bug-report\/tenant-dev\/\d{13}\/$/);
    const json = JSON.parse(await (await env.CRASH_LOGS.get(`${body.stored}report.json`))!.text());
    expect(json.sender).toEqual({ tenantId: "tenant-dev", sub: "device-kiosk-dev", role: "device-kiosk", email: null, idp: null });
    expect(json.images).toEqual([]);

    const anon = (await (await post(form({ text: "y" }), "expired-token")).json()) as { stored: string };
    expect(anon.stored).toMatch(/^bug-report\/anonymous\//);
  });

  it("本文の検査: form でない 400 / 文字が空 400 / 長すぎ 400", async () => {
    expect(await (await post("text")).json()).toEqual({ error: "invalid_form" });
    const empty = await post(form({ text: "   " }));
    expect(empty.status).toBe(400);
    expect(await empty.json()).toEqual({ error: "empty_text" });
    expect(await (await post(form({ text: "a".repeat(4001) }))).json()).toEqual({ error: "text_too_long" });
  });

  it("画像の検査: 枚数超過 / 画像でない / 空 / 合計が大きすぎ (413)", async () => {
    const png = () => new Blob([PNG], { type: "image/png" });
    const many = await post(form({ text: "x" }, Array.from({ length: BUG_REPORT_MAX_IMAGES + 1 }, png)));
    expect(await many.json()).toEqual({ error: "too_many_images" });
    expect(await (await post(form({ text: "x" }, [new Blob(["a"], { type: "text/plain" })]))).json()).toEqual({
      error: "invalid_image",
    });
    expect(await (await post(form({ text: "x" }, [new Blob([], { type: "image/png" })]))).json()).toEqual({
      error: "invalid_image",
    });
    const f = form({ text: "x" });
    f.append("image", "文字");
    expect(await (await post(f)).json()).toEqual({ error: "invalid_image" });
    const big = new Blob([new Uint8Array(7 * 1024 * 1024)], { type: "image/jpeg" });
    const tooBig = await post(form({ text: "x" }, [big, big]));
    expect(tooBig.status).toBe(413);
    expect(await tooBig.json()).toEqual({ error: "images_too_large" });
  });

  it("CORS: ippoan.org の画面から送れる (OPTIONS 204 + 許可ヘッダー)", async () => {
    const pre = await SELF.fetch(`${BASE}/bug-report`, { method: "OPTIONS", headers: { Origin: "https://alc.ippoan.org" } });
    expect(pre.status).toBe(204);
    expect(pre.headers.get("Access-Control-Allow-Origin")).toBe("https://alc.ippoan.org");
    const res = await post(form({ text: "x" }), undefined, "https://alc.ippoan.org");
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("https://alc.ippoan.org");
  });
});

describe("POST /bug-report → LINE WORKS のグループ (alc-notify の内部口)", () => {
  const spy = async () =>
    (await (await env.ALC_NOTIFY!.fetch("https://alc-notify.internal/__spy/bug-report")).json()) as Array<{
      tenantId: string | null;
      body: Record<string, unknown>;
    }>;
  const reset = () => env.ALC_NOTIFY!.fetch("https://alc-notify.internal/__spy/reset", { method: "POST" });

  it("★ LINE WORKS のログインなら、tenant と送り主・名乗り・文字・画面・画像を渡し、lineworks: true", async () => {
    await reset();
    const res = await post(
      form({ text: "表示が崩れる", path: "/?tab=tenko", reporter: "山田" }, [new Blob([PNG], { type: "image/png" })]),
      "lineworks-user-token",
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { stored: string; lineworks: boolean };
    expect(body.lineworks).toBe(true);
    expect(body.stored).toMatch(/^bug-report\/tenant-bug\//);
    expect(await spy()).toEqual([
      {
        tenantId: "tenant-bug",
        body: {
          reporter_user_id: "user-lw-1",
          reporter_name: "山田",
          text: "表示が崩れる",
          path: "/?tab=tenko",
          images: [{ content_type: "image/png", data_base64: toBase64(PNG.buffer) }],
        },
      },
    ]);
    const json = JSON.parse(await (await env.CRASH_LOGS.get(`${body.stored}report.json`))!.text());
    expect(json.sender.idp).toBe("lineworks");
  });

  it("★ Google のログイン・端末の鍵・鍵なし・無効な鍵では渡さない (lineworks: false)", async () => {
    await reset();
    for (const token of ["google-user-token", "kiosk-token", undefined, "expired-token"]) {
      const res = await post(form({ text: "x" }), token);
      expect(res.status, String(token)).toBe(200);
      expect(((await res.json()) as { lineworks: boolean }).lineworks, String(token)).toBe(false);
    }
    expect(await spy()).toEqual([]);
  });

  it("★ channel=mail はメールだけ: LINE WORKS のログインでも alc-notify へ渡さず、report.json に channel を残す", async () => {
    await reset();
    const res = await post(form({ text: "x", channel: "mail" }), "lineworks-user-token");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { stored: string; mailed: boolean; lineworks: boolean };
    expect(body.lineworks).toBe(false);
    expect(await spy()).toEqual([]);
    const json = JSON.parse(await (await env.CRASH_LOGS.get(`${body.stored}report.json`))!.text());
    expect(json.channel).toBe("mail");
    // 鍵なしでも受ける (ログイン前の画面・端末から)
    const anon = await post(form({ text: "y", channel: "mail" }));
    expect(anon.status).toBe(200);
    expect(((await anon.json()) as { stored: string }).stored).toMatch(/^bug-report\/anonymous\//);
  });

  it("★ channel=lineworks は LINE WORKS だけ: alc-notify へ渡し、mailed: false。report.json に channel を残す", async () => {
    await reset();
    const res = await post(form({ text: "x", channel: "lineworks" }), "lineworks-user-token");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { stored: string; mailed: boolean; lineworks: boolean };
    expect(body).toMatchObject({ mailed: false, lineworks: true });
    expect((await spy()).length).toBe(1);
    const json = JSON.parse(await (await env.CRASH_LOGS.get(`${body.stored}report.json`))!.text());
    expect(json.channel).toBe("lineworks");
  });

  it("★ channel=lineworks で LINE WORKS のログインでなければ 400 lineworks_login_required (R2 にも残さない)", async () => {
    await reset();
    for (const token of ["google-user-token", "kiosk-token", undefined, "expired-token"]) {
      const res = await post(form({ text: "x", channel: "lineworks" }), token);
      expect(res.status, String(token)).toBe(400);
      expect(await res.json(), String(token)).toEqual({ error: "lineworks_login_required" });
    }
    expect(await spy()).toEqual([]);
  });

  it("★ channel が mail / lineworks / 無し 以外は 400 invalid_channel", async () => {
    for (const channel of ["both", "MAIL", "line"]) {
      const res = await post(form({ text: "x", channel }), "lineworks-user-token");
      expect(res.status, channel).toBe(400);
      expect(await res.json(), channel).toEqual({ error: "invalid_channel" });
    }
  });

  it("★ alc-notify が失敗しても受付は 200 のまま", async () => {
    await reset();
    const res = await post(form({ text: "notify-500" }), "lineworks-user-token");
    expect(res.status).toBe(200);
    expect(((await res.json()) as { lineworks: boolean }).lineworks).toBe(true);
    expect((await spy()).length).toBe(1);
  });
});

describe("bug-report の部品", () => {
  const report: BugReport = {
    channel: null,
    text: "一行目\n二行目",
    path: "/x",
    version: "1",
    userAgent: "UA",
    reporter: "",
    images: [{ name: "1.png", contentType: "image/png", ext: "png", data: PNG.buffer }],
  };

  it("senderFromIntrospect: 無効・tenant なしは匿名、欄が無ければ null", () => {
    expect(senderFromIntrospect(null)).toBe(ANONYMOUS_SENDER);
    expect(senderFromIntrospect({ active: false })).toBe(ANONYMOUS_SENDER);
    expect(senderFromIntrospect({ active: true })).toBe(ANONYMOUS_SENDER);
    expect(senderFromIntrospect({ active: true, tenant_id: "t", email: "a@b" })).toEqual({
      tenantId: "t",
      sub: null,
      role: null,
      email: "a@b",
      idp: null,
    });
    expect(senderFromIntrospect({ active: true, tenant_id: "t", sub: "u", idp: "lineworks" }).idp).toBe("lineworks");
  });

  it("bugReportDestinations: mail はメールだけ・lineworks は LINE WORKS だけ・指定なしは両方", () => {
    expect(bugReportDestinations("mail")).toEqual({ mail: true, lineworks: false });
    expect(bugReportDestinations("lineworks")).toEqual({ mail: false, lineworks: true });
    expect(bugReportDestinations(null)).toEqual({ mail: true, lineworks: true });
  });

  it("isLineworksSender: LINE WORKS のログインで tenant と sub があるときだけ", () => {
    const lw = { tenantId: "t", sub: "u", role: "viewer", email: null, idp: "lineworks" };
    expect(isLineworksSender(lw)).toBe(true);
    expect(isLineworksSender({ ...lw, idp: "google" })).toBe(false);
    expect(isLineworksSender({ ...lw, idp: null })).toBe(false);
    expect(isLineworksSender({ ...lw, sub: null })).toBe(false);
    expect(isLineworksSender({ ...lw, sub: "" })).toBe(false);
    expect(isLineworksSender({ ...lw, tenantId: null })).toBe(false);
  });

  it("notifyBugReportByLineworks: 投げても false (受付は止めない)", async () => {
    const boom = { fetch: async () => { throw new Error("down"); } } as unknown as Fetcher;
    expect(await notifyBugReportByLineworks(boom, report, { tenantId: "t", sub: "u", role: null, email: null, idp: "lineworks" })).toBe(false);
  });

  it("prefix・日本時間・本文", () => {
    expect(bugReportPrefix(ANONYMOUS_SENDER, 5)).toBe("bug-report/anonymous/0000000000005/");
    expect(formatJst(Date.UTC(2026, 11, 21, 15, 0, 0))).toBe("2026-12-22 00:00:00");
    const body = bugReportMailBody(report, ANONYMOUS_SENDER, "p/", 0);
    expect(body).toContain("報告者:   (名乗りなし)");
    expect(body).toContain("テナント: (鍵なし)");
    expect(body).toContain("鍵:       -");
    expect(body).toContain("画像:     1 枚 (添付)");
    expect(body.endsWith("一行目\n二行目")).toBe(true);
    const named = bugReportMailBody(
      { ...report, path: "", version: "", userAgent: "", reporter: "田中" },
      { tenantId: "t", sub: "s", role: "admin", email: "e@x", idp: null },
      "p/",
      0,
    );
    expect(named).toContain("報告者:   田中");
    expect(named).toContain("鍵:       admin s e@x");
    expect(named).toContain("画面:     ?");
  });

  it("toBase64 は btoa と一致する (大きい画像も分割して変換)", () => {
    expect(toBase64(new Uint8Array([97, 98, 99]).buffer)).toBe("YWJj");
    const big = new Uint8Array(0x8000 * 2 + 3).fill(65);
    expect(toBase64(big.buffer)).toBe(btoa("A".repeat(big.length)));
  });

  it("notifyBugReportByEmail: 設定が無ければ送らない・失敗は false (受付は止めない)", async () => {
    expect(await notifyBugReportByEmail({}, report, ANONYMOUS_SENDER, "p/", 0)).toBe(false);
    // 送れた側はテストの workerd に mimetext が使う node:os が無いので確かめられない (本番は crash_log と同じ作り)
    const ng = await notifyBugReportByEmail(
      {
        CRASH_EMAIL: { send: async () => { throw new Error("boom"); } } as unknown as SendEmail,
        NOTIFY_EMAIL_FROM: "from@mtamaramu.com",
        NOTIFY_EMAIL_TO: "to@example.com",
      },
      report,
      ANONYMOUS_SENDER,
      "p/",
      0,
    );
    expect(ng).toBe(false);
  });
});
