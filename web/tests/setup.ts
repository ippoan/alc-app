import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'

// Set up fake-indexeddb as globals
globalThis.indexedDB = new IDBFactory()
globalThis.IDBKeyRange = IDBKeyRange

// 単体テストから外 (本番の auth-worker など) へ通信させない。fetch を差し替え忘れたテストが本番を呼び、
// 本番の記録に自分たちのテストが混ざっていた (2026-12-26、GET /device/alarm-nonce)。
// 手元のサーバー (localhost) を相手にするテストはそのまま通す。
const realFetch = globalThis.fetch
globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  const host = /^(?:https?:)?\/\/([^/:?#]+)/.exec(url)?.[1]
  if (host && !['localhost', '127.0.0.1', '0.0.0.0', 'test'].includes(host)) {
    return Promise.reject(new TypeError(`単体テストから外へは通信しない: ${url}`))
  }
  return realFetch(input, init)
}) as typeof fetch
