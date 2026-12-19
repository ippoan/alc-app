/** File System Access API のフォルダの代わり (メモリ上)。中身は `files` と `dirs` でそのまま見られる */
export class FakeDir {
  kind = 'directory' as const
  files = new Map<string, Uint8Array>()
  dirs = new Map<string, FakeDir>()
  /** 書いた中身を壊す (書き損じの再現) */
  corrupt = false
  /** 読むと投げる例外の名前 */
  failRead: string | null = null
  permission: PermissionState = 'granted'
  afterRequest: PermissionState = 'granted'

  constructor(public name: string, files: Record<string, string | Uint8Array> = {}) {
    for (const [k, v] of Object.entries(files)) this.files.set(k, typeof v === 'string' ? bytes(v) : v)
  }

  async queryPermission() { return this.permission }
  async requestPermission() { return this.permission = this.afterRequest }

  async* keys() { yield* [...this.dirs.keys(), ...this.files.keys()] }

  async getDirectoryHandle(name: string, o: { create?: boolean } = {}) {
    if (!this.dirs.has(name)) {
      if (!o.create) throw new DOMException('no dir', 'NotFoundError')
      this.dirs.set(name, new FakeDir(name))
    }
    return this.dirs.get(name)!
  }

  async getFileHandle(name: string, o: { create?: boolean } = {}) {
    if (this.failRead) throw new DOMException('fail', this.failRead)
    if (!this.files.has(name)) {
      if (!o.create) throw new DOMException('no file', 'NotFoundError')
      this.files.set(name, new Uint8Array())
    }
    return {
      getFile: async () => new Blob([this.files.get(name)! as Uint8Array<ArrayBuffer>]),
      createWritable: async () => {
        let data = new Uint8Array()
        return {
          write: async (d: Uint8Array) => { data = new Uint8Array(d) },
          close: async () => { this.files.set(name, this.corrupt ? data.slice(1) : data) },
        }
      },
    }
  }
}

/** 1 文字 = 1 バイト (cp932 の文字は `\x83}` のように書く) */
export const bytes = (s: string) => Uint8Array.from(s, c => c.charCodeAt(0))
export const text = (b: Uint8Array) => Array.from(b, c => String.fromCharCode(c)).join('')
