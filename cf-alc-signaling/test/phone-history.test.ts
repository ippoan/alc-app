import { describe, it, expect, afterEach } from "vitest";
import { SELF } from "cloudflare:test";
import { phoneHistoryMessage } from "../src/room-registry";

/** 携帯の着信履歴の「今すぐ取得」: 同じ会社の購読者の間だけで、読む依頼と進み具合を渡す */

const MAC = "02:00:00:00:00:0a";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const opened: WebSocket[] = [];

async function watcher(token: string) {
  const res = await SELF.fetch(`https://alc-signaling.test/watch-rooms?token=${token}`, { headers: { Upgrade: "websocket" } });
  const socket = res.webSocket!;
  opened.push(socket);
  const got: unknown[] = [];
  socket.addEventListener("message", (e) => {
    const m = JSON.parse((e as MessageEvent).data as string);
    if (m.type === "phone_history") got.push(m);
  });
  socket.accept();
  return { got, send: (m: unknown) => socket.send(JSON.stringify(m)) };
}

afterEach(async () => {
  for (const s of opened.splice(0)) s.close(1000, "done");
  await sleep(50);
});

describe("phone_history", () => {
  it("★ 同じ会社のほかの購読者にだけ渡す (送った本人・別の会社には渡さない)", async () => {
    const desk = await watcher("seat-token");
    const atom = await watcher("kiosk-token");
    const other = await watcher("other-seat-token");
    desk.send({ type: "phone_history", action: "read", mac: MAC, number: "0300000000" });
    await sleep(100);
    expect(atom.got).toEqual([{ type: "phone_history", action: "read", mac: MAC }]);
    atom.send({ type: "phone_history", action: "state", state: "reading", left: 2 });
    await sleep(100);
    expect(desk.got).toEqual([{ type: "phone_history", action: "state", state: "reading", left: 2, failed: 0 }]);
    expect(other.got).toEqual([]);
  });

  it("決まった欄だけに組み立て直し、形が違えば捨てる", () => {
    expect(phoneHistoryMessage({ action: "read" })).toBe('{"type":"phone_history","action":"read","mac":null}');
    expect(phoneHistoryMessage({ action: "state", state: "done", left: -1, failed: "1" }))
      .toBe('{"type":"phone_history","action":"state","state":"done","left":0,"failed":0}');
    expect(phoneHistoryMessage({ action: "list", x: 1 })).toBe('{"type":"phone_history","action":"list"}');
    expect(JSON.parse(phoneHistoryMessage({ action: "phones", phones: [
      { mac: MAC, code: 0, count: 54, number: "0300000000" }, { mac: MAC, code: 999 }, { mac: "x" }, null,
    ] })!).phones).toEqual([{ mac: MAC, code: 0, count: 54, at: null }, { mac: MAC, code: null, count: 0, at: null }]);
    const at = "2026-12-20T09:45:00.000Z";
    const entry = { mac: MAC, code: 0, count: 54, at, added: 2, auto: true };
    expect(JSON.parse(phoneHistoryMessage({ action: "phones", phones: [], log: [{ ...entry, x: 1 }, { mac: "x" }, { ...entry, at: "x", auto: 1 }] })!).log)
      .toEqual([entry, { ...entry, at: null, auto: false }]);
    for (const bad of [{}, { action: "phones" }, { action: "read", mac: "x" }, { action: "read", mac: 1 }, { action: "state", state: "x" }]) {
      expect(phoneHistoryMessage(bad)).toBeNull();
    }
  });
});
