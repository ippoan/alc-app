import { beforeEach, describe, it, expect, vi } from "vitest";
import { SELF, env } from "cloudflare:test";
import type { Env } from "../src/index";
import {
  ANONYMOUS_SENDER,
  attachmentHeaders,
  BUG_REPORT_FILE_EXTENSIONS,
  BUG_REPORT_MAX_FILES,
  BUG_REPORT_MAX_IMAGES,
  bugReportDestinations,
  bugReportMailBody,
  bugReportPrefix,
  formatJst,
  isLineworksSender,
  notifyBugReportByEmail,
  notifyBugReportByLineworks,
  safeBugReportFileName,
  senderFromIntrospect,
  toBase64,
  type BugReport,
} from "../src/bug-report";

/** 組み立てたメール。テストの workerd に mimetext が使う node:os が無いので、組み立てだけ差し替える */
interface FakeMail {
  body: string;
  attachments: { filename: string; contentType: string; data: string; headers: Record<string, string> }[];
}
const mails = vi.hoisted(() => [] as FakeMail[]);
vi.mock("mimetext", () => ({
  createMimeMessage: () => {
    const mail: FakeMail = { body: "", attachments: [] };
    mails.push(mail);
    return {
      envctx: { eol: "\n" },
      setSender: () => {},
      setRecipient: () => {},
      setSubject: () => {},
      addMessage: (m: { data: string }) => { mail.body = m.data; },
      addAttachment: (a: { filename: string; contentType: string; data: string }) => {
        const headers: Record<string, string> = {};
        mail.attachments.push({ ...a, headers });
        // 本物と同じく文字列を返す (続けて呼べない)
        return { setHeader: (k: string, v: string) => { headers[k] = v; return k; } };
      },
      asRaw: () => "From: from@example.com\r\nTo: to@example.com\r\nMessage-ID: <1@example.com>\r\n\r\nx",
    };
  },
}));
beforeEach(() => { mails.length = 0; });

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

describe("POST /bug-report の file (画像のほかのファイル)", () => {
  const withFiles = (files: [string, string | Uint8Array][], channel: string | null = "mail", images: Blob[] = []) => {
    const f = form({ text: "x", ...(channel ? { channel } : {}) }, images);
    for (const [name, data] of files) f.append("file", new File([data], name, { type: "text/html" }));
    return f;
  };

  it("★ 連番の名前で octet-stream として置き、元の名前と大きさは report.json に残す", async () => {
    const res = await post(withFiles([["記録 1.log", "abc"], ["表.CSV", "a,b"]], "mail", [new Blob([PNG], { type: "image/png" })]));
    expect(res.status).toBe(200);
    const { stored } = (await res.json()) as { stored: string };
    const log = (await env.CRASH_LOGS.get(`${stored}file1.log`))!;
    expect(log.httpMetadata?.contentType).toBe("application/octet-stream");
    expect(await log.text()).toBe("abc");
    expect(await (await env.CRASH_LOGS.get(`${stored}file2.csv`))!.text()).toBe("a,b");
    const json = JSON.parse(await (await env.CRASH_LOGS.get(`${stored}report.json`))!.text());
    expect(json.images).toEqual(["1.png"]);
    expect(json.files).toEqual([
      { name: "file1.log", original_name: "記録 1.log", size: 3 },
      { name: "file2.csv", original_name: "表.CSV", size: 3 },
    ]);
  });

  it("★ 許可していない拡張子・拡張子なし・0 バイト・文字だけの欄は 400 invalid_file", async () => {
    for (const name of ["a.exe", "a.txt.exe", "a.zip", "a.html", "txt", "a."]) {
      const res = await post(withFiles([[name, "x"]]));
      expect(res.status, name).toBe(400);
      expect(await res.json(), name).toEqual({ error: "invalid_file" });
    }
    expect(await (await post(withFiles([["a.txt", ""]]))).json()).toEqual({ error: "invalid_file" });
    const f = form({ text: "x", channel: "mail" });
    f.append("file", "文字");
    expect(await (await post(f)).json()).toEqual({ error: "invalid_file" });
  });

  it("個数は 5 個まで。大きさは画像と合わせて数える (413)", async () => {
    const many = Array.from({ length: BUG_REPORT_MAX_FILES + 1 }, (): [string, string | Uint8Array] => ["a.txt", "x"]);
    expect((await post(withFiles(many.slice(1)))).status).toBe(200);
    expect(await (await post(withFiles(many))).json()).toEqual({ error: "too_many_files" });
    const big = new Uint8Array(7 * 1024 * 1024);
    const res = await post(withFiles([["a.log", big]], "mail", [new Blob([big], { type: "image/jpeg" })]));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: "images_too_large" });
  });

  it("★ channel が mail でなければ 400 files_not_allowed", async () => {
    for (const channel of ["lineworks", null]) {
      const res = await post(withFiles([["a.txt", "x"]], channel), "lineworks-user-token");
      expect(res.status, String(channel)).toBe(400);
      expect(await res.json(), String(channel)).toEqual({ error: "files_not_allowed" });
    }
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
    files: [],
  };
  const file = { name: "file1.log", originalName: "記録 (1).log", data: new Uint8Array(1234).buffer };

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
    const sent = { n: 0 };
    const ng = await notifyBugReportByEmail(mailEnv(async () => { sent.n++; throw new Error("boom"); }), { ...report, images: [] }, ANONYMOUS_SENDER, "p/", 0);
    expect(ng).toBe(false);
    // 添付が無ければ送り直さない
    expect(sent.n).toBe(1);
  });

  const mailEnv = (send: () => Promise<void>) => ({
    CRASH_EMAIL: { send } as unknown as SendEmail,
    NOTIFY_EMAIL_FROM: "from@example.com",
    NOTIFY_EMAIL_TO: "to@example.com",
  });

  it("★ 画像とファイルを添付し、本文に元の名前と大きさを並べる", async () => {
    expect(await notifyBugReportByEmail(mailEnv(async () => {}), { ...report, files: [file] }, ANONYMOUS_SENDER, "p/", 0)).toBe(true);
    expect(mails).toHaveLength(1);
    expect(mails[0]!.attachments.map((a) => [a.filename, a.contentType])).toEqual([
      ["1.png", "image/png"],
      ["file1.log", "application/octet-stream"],
    ]);
    const headers = attachmentHeaders(file.originalName, "\n");
    expect(mails[0]!.attachments[1]!.headers).toEqual({
      "Content-Disposition": headers.disposition,
      "Content-Type": headers.contentType,
    });
    expect(mails[0]!.attachments[1]!.data).toBe(toBase64(file.data));
    expect(mails[0]!.body).toContain("ファイル: 1 個 (添付)\n  - 記録 (1).log (1,234 バイト)");
    expect(mails[0]!.body).not.toContain("付けられませんでした");
  });

  it("★ 添付つきで送れなければ、添付なしでもう 1 度送って R2 の場所を書く。それも失敗なら false", async () => {
    let n = 0;
    const r = { ...report, files: [file] };
    expect(await notifyBugReportByEmail(mailEnv(async () => { if (n++ === 0) throw new Error("too big"); }), r, ANONYMOUS_SENDER, "p/", 0)).toBe(true);
    expect(mails).toHaveLength(2);
    expect(mails[1]!.attachments).toEqual([]);
    expect(mails[1]!.body).toContain("添付は付けられませんでした。R2 の alc-crash-logs/p/ にあります。");
    expect(mails[1]!.body).toContain("記録 (1).log");
    expect(mails[1]!.body).not.toContain("(添付)");
    expect(await notifyBugReportByEmail(mailEnv(async () => { throw new Error("down"); }), r, ANONYMOUS_SENDER, "p/", 0)).toBe(false);
  });

  it("safeBugReportFileName: 区切り・制御文字・向きを変える文字・引用符を除き、100 文字に切って拡張子は残す", () => {
    for (const ext of BUG_REPORT_FILE_EXTENSIONS) expect(safeBugReportFileName(`a.${ext}`)).toEqual({ name: `a.${ext}`, ext });
    expect(safeBugReportFileName('..\\x/"a\r\n\u202Eb\u2066.TXT ')).toEqual({ name: "..xab.TXT", ext: "txt" });
    // 向きを変えて .txt に見せた実行ファイル
    expect(safeBugReportFileName("a\u202Etxt.exe")).toBeNull();
    expect(safeBugReportFileName('/".log')).toEqual({ name: "file.log", ext: "log" });
    const long = safeBugReportFileName(`${"あ".repeat(200)}.xlsx`)!.name;
    expect([...long]).toHaveLength(100);
    expect(long.endsWith("あ.xlsx")).toBe(true);
  });

  describe("attachmentHeaders (添付の名前)", () => {
    /** 折り返しをほどき、encoded-word を元の文字に戻す */
    const decodeWords = (header: string, param: string) => {
      const quoted = header.match(new RegExp(`[; \\r\\n]${param}="([^"]*)"`))![1]!;
      return quoted
        .split(/\r?\n /)
        .map((w) => new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
          Uint8Array.from(atob(w.match(/^=\?UTF-8\?B\?([A-Za-z0-9+/=]+)\?=$/)![1]!), (c) => c.charCodeAt(0)),
        ))
        .join("");
    };
    /** `filename*` (分かれていれば `filename*0*` から) を元の文字に戻す */
    const decodeExt = (header: string) =>
      decodeURIComponent([...header.matchAll(/filename\*(?:\d+\*)?=(?:UTF-8'')?([^;\r\n]+)/g)].map((m) => m[1]).join(""));

    it("ASCII だけの名前は、そのまま両方のヘッダーに入れる", () => {
      expect(attachmentHeaders("app log (1).txt", "\n")).toEqual({
        disposition: 'attachment;\n filename="app log (1).txt"',
        contentType: 'application/octet-stream;\n name="app log (1).txt"',
      });
    });

    it("★ 日本語の名前は encoded-word と filename* に入れ、戻すと元の名前になる", () => {
      const { disposition, contentType } = attachmentHeaders("記録 (1).log", "\r\n");
      expect(disposition).toBe(
        "attachment;\r\n filename=\"=?UTF-8?B?6KiY6YyyICgxKS5sb2c=?=\";\r\n filename*=UTF-8''%E8%A8%98%E9%8C%B2%20%281%29.log",
      );
      expect(contentType).toBe('application/octet-stream;\r\n name="=?UTF-8?B?6KiY6YyyICgxKS5sb2c=?="');
    });

    it("★ 100 文字の名前でも、文字の途中で切らず、encoded-word は 75 文字・行は 998 文字に収まる", () => {
      for (const name of [`${"あ".repeat(96)}.log`, `a${"🚚".repeat(95)}.log`, "=?UTF-8?B?YQ==?=.log"]) {
        const { disposition, contentType } = attachmentHeaders(name, "\r\n");
        expect(decodeWords(disposition, "filename")).toBe(name);
        expect(decodeWords(contentType, "name")).toBe(name);
        expect(decodeExt(disposition)).toBe(name);
        for (const header of [disposition, contentType]) {
          for (const line of header.split("\r\n")) expect(line.length).toBeLessThan(960);
          for (const word of header.match(/=\?UTF-8\?B\?[^?]*\?=/g)!) expect(word.length).toBeLessThanOrEqual(75);
          expect(header).toMatch(/^[\x20-\x7e\r\n]*$/);
        }
      }
    });

    it("★ 本物の mimetext で組み立てたメールに、両方のヘッダーがそのまま出る", async () => {
      const { createMimeMessage } = await import("mimetext/browser");
      const msg = createMimeMessage();
      msg.setSender("from@example.com");
      msg.setRecipient("to@example.com");
      msg.setSubject("x");
      msg.addMessage({ contentType: "text/plain", data: "x" });
      const part = msg.addAttachment({ filename: "file1.log", contentType: "application/octet-stream", data: "eA==" });
      const headers = attachmentHeaders(file.originalName, msg.envctx.eol);
      part.setHeader("Content-Disposition", headers.disposition);
      part.setHeader("Content-Type", headers.contentType);
      const raw = msg.asRaw();
      expect(raw).toContain(`Content-Type: ${headers.contentType}\r\n`);
      expect(raw).toContain(`Content-Disposition: ${headers.disposition}\r\n`);
      expect(raw).not.toContain("file1.log");
    });
  });
});
