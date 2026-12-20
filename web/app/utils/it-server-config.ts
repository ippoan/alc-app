import { openIdb } from '~/utils/idb'

/**
 * IT点呼 (`IT_Server`) の設定ファイルを、その PC のブラウザから控えを取る・入れ替える部品 (File System Access API。
 * PC の Chrome・Edge だけ)。**ファイルはサーバーに送らない** — 読み書きは選んだフォルダの中だけ。
 *
 * - 控えは選んだフォルダの中の `alc-backup/<日時>[_名前]/` に置く (ブラウザの記憶が消えても、エクスプローラーで戻せる)
 * - 入れ替える前に、今の設定の控えを必ず自動で取る
 * - ini は cp932。文字に直して書き戻すと壊れうるので、**バイトのまま**扱う (文字にするのは表示だけ)
 * - 選んだフォルダの位置は IndexedDB に覚える。読み書きの許可はブラウザを開き直すたびに要ることがある
 */
export const CONFIG_FILES = ['server.ini', 'master.dat', 'tenko.dat', 'hokoku.dat'] as const
export const BACKUP_DIR = 'alc-backup'
/** 席の声をこの PC のマイクに渡す機器 (ESP32-S3) のファームの書き込みページ */
export const VOICE_BRIDGE_INSTALLER_URL = 'https://ippoan.github.io/voice-bridge-fw/'

const MAIN_FILE = CONFIG_FILES[0]
const DB_NAME = 'alc-it-server'
const STORE = 'handles'
const DIR_KEY = 'config-dir'

type Bytes = Uint8Array<ArrayBuffer>
type Mode = 'read' | 'readwrite'
/** 許可を確かめられるハンドル (ファイルかフォルダ) */
export interface PermissionHandle {
  queryPermission(o: { mode: Mode }): Promise<PermissionState>
  requestPermission(o: { mode: Mode }): Promise<PermissionState>
}
export type ConfigDir = FileSystemDirectoryHandle & PermissionHandle & {
  keys(): AsyncIterable<string>
}
type Picker = (o: { id: string, mode: Mode }) => Promise<ConfigDir>

// --- ini (バイトのまま) ---

const toRaw = (b: Uint8Array) => Array.from(b, c => String.fromCharCode(c)).join('')
const fromRaw = (s: string): Bytes => Uint8Array.from(s, c => c.charCodeAt(0))

/** `[section]` の `key=` の値の位置。大文字小文字は Windows と同じく区別しない */
function findValue(raw: string, section: string, key: string): { start: number, end: number } | null {
  let inSection = false
  for (const m of raw.matchAll(/[^\r\n]+/g)) {
    const line = m[0]
    const head = /^\s*\[([^\]]*)\]/.exec(line)
    if (head) {
      inSection = head[1]!.trim().toLowerCase() === section.toLowerCase()
      continue
    }
    const eq = line.indexOf('=')
    if (inSection && eq >= 0 && line.slice(0, eq).trim().toLowerCase() === key.toLowerCase()) {
      return { start: m.index + eq + 1, end: m.index + line.length }
    }
  }
  return null
}

/** 表示用に値を読む。無ければ null */
export function iniValue(ini: Uint8Array, section: string, key: string): string | null {
  const raw = toRaw(ini)
  const at = findValue(raw, section, key)
  return at && new TextDecoder('shift_jis').decode(fromRaw(raw.slice(at.start, at.end))).trim()
}

/** `to` の 1 つの値だけを `from` の値にしたもの。ほかのバイトは変えない。どちらかに無ければ null */
export function copyIniValue(to: Uint8Array, from: Uint8Array, section: string, key: string): Bytes | null {
  const a = toRaw(to)
  const b = toRaw(from)
  const at = findValue(a, section, key)
  const src = findValue(b, section, key)
  if (!at || !src) return null
  return fromRaw(a.slice(0, at.start) + b.slice(src.start, src.end) + a.slice(at.end))
}

export const micOf = (ini: Uint8Array) => iniValue(ini, 'DEVICE', 'MIC_DEVICE')

// --- フォルダ ---

const picker = () => (window as unknown as { showDirectoryPicker?: Picker }).showDirectoryPicker
export const canPickConfigDir = () => typeof picker() === 'function'

async function withStore<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openIdb(DB_NAME, 1, d => d.createObjectStore(STORE))
  try {
    return await new Promise((resolve, reject) => {
      const r = f(db.transaction(STORE, mode).objectStore(STORE))
      r.onsuccess = () => resolve(r.result)
      r.onerror = () => reject(r.error)
    })
  } finally {
    db.close()
  }
}

/** ハンドル (かその配列) を、鍵を付けてブラウザに覚える。点呼簿の Excel の登録 (`tenko-sheet.ts`) も使う */
export const loadHandle = <T>(key: string) => withStore<T | undefined>('readonly', s => s.get(key))
export const saveHandle = (value: unknown, key: string) => withStore('readwrite', s => s.put(value, key))
export const loadConfigDir = () => loadHandle<ConfigDir>(DIR_KEY)
export const saveConfigDir = (dir: ConfigDir) => saveHandle(dir, DIR_KEY)

/** 選ぶ窓を開く。やめたら null */
export async function orNullIfAborted<T>(pick: () => Promise<T>): Promise<T | null> {
  try {
    return await pick()
  } catch (e) {
    if ((e as Error).name === 'AbortError') return null
    throw e
  }
}

/** フォルダを選ぶ。やめたら null。`id` はブラウザが前に開いた場所を覚える単位 */
export const pickConfigDir = (id = 'it-server', mode: Mode = 'readwrite') => orNullIfAborted(() => picker()!({ id, mode }))

export const isConfigDirAllowed = async (dir: PermissionHandle, mode: Mode = 'readwrite') =>
  await dir.queryPermission({ mode }) === 'granted'

/** 許可を求める。ブラウザはボタンを押した直後にしか確認を出せないので、押したら最初に呼ぶ */
export const allowConfigDir = async (dir: PermissionHandle, mode: Mode = 'readwrite') =>
  await isConfigDirAllowed(dir, mode) || await dir.requestPermission({ mode }) === 'granted'

async function read(dir: FileSystemDirectoryHandle, name: string): Promise<Bytes | null> {
  try {
    const file = await (await dir.getFileHandle(name)).getFile()
    return new Uint8Array(await file.arrayBuffer())
  } catch (e) {
    if ((e as Error).name === 'NotFoundError') return null
    throw e
  }
}

/** 書いて、読み直して同じかを確かめる */
async function write(dir: FileSystemDirectoryHandle, name: string, data: Bytes): Promise<void> {
  const out = await (await dir.getFileHandle(name, { create: true })).createWritable()
  await out.write(data)
  await out.close()
  const back = await read(dir, name)
  if (!back || toRaw(back) !== toRaw(data)) throw new Error(`${name} を正しく書けませんでした`)
}

/** 今の `server.ini`。無ければ null (違うフォルダ) */
export const readServerIni = (dir: ConfigDir) => read(dir, MAIN_FILE)

async function readAll(dir: FileSystemDirectoryHandle): Promise<{ name: string, data: Bytes }[]> {
  const files = await Promise.all(CONFIG_FILES.map(async name => ({ name, data: await read(dir, name) })))
  if (!files[0]!.data) throw new Error(`${MAIN_FILE} がありません`)
  return files.filter((f): f is { name: typeof f.name, data: Bytes } => f.data !== null)
}

// --- 控え ---

const pad = (n: number) => String(n).padStart(2, '0')

/** 控えのフォルダ名。名前に Windows で使えない字があれば除く */
export function backupName(label: string, now: Date): string {
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  // eslint-disable-next-line no-control-regex
  const safe = label.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim().replace(/\.+$/, '').slice(0, 40)
  return safe ? `${stamp}_${safe}` : stamp
}

const backupRoot = (dir: ConfigDir) => dir.getDirectoryHandle(BACKUP_DIR, { create: true }) as Promise<ConfigDir>

/** 今の設定の控えを取る。控えの名前を返す */
export async function createBackup(dir: ConfigDir, label: string, now = new Date()): Promise<string> {
  const files = await readAll(dir)
  const name = backupName(label, now)
  const to = await (await backupRoot(dir)).getDirectoryHandle(name, { create: true })
  // server.ini を最後に書く: 一覧は server.ini の在る控えだけを出すので、途中で失敗した控えは出ない
  for (const f of files.reverse()) await write(to, f.name, f.data)
  return name
}

export interface Backup { name: string, mic: string | null }

/** 控えの一覧 (新しい順) */
export async function listBackups(dir: ConfigDir): Promise<Backup[]> {
  const root = await backupRoot(dir)
  const names: string[] = []
  for await (const name of root.keys()) names.push(name)
  const list = await Promise.all(names.map(async (name) => {
    try {
      const ini = await read(await root.getDirectoryHandle(name), MAIN_FILE)
      return ini && { name, mic: micOf(ini) }
    } catch {
      return null // フォルダでない物など
    }
  }))
  return list.filter(b => b !== null).sort((a, b) => b.name.localeCompare(a.name))
}

const openBackup = async (dir: ConfigDir, name: string) => (await backupRoot(dir)).getDirectoryHandle(name)

/** 控えの中身で全部入れ替える。先に今の設定の控えを取り、その名前を返す */
export async function restoreBackup(dir: ConfigDir, name: string, now = new Date()): Promise<string> {
  const files = await readAll(await openBackup(dir, name))
  const before = await createBackup(dir, '入れ替え前', now)
  for (const f of files) await write(dir, f.name, f.data)
  return before
}

/** マイクの設定だけを控えの値に入れ替える。先に今の設定の控えを取り、その名前を返す */
export async function swapMic(dir: ConfigDir, name: string, now = new Date()): Promise<string> {
  const [current, from] = [await read(dir, MAIN_FILE), await read(await openBackup(dir, name), MAIN_FILE)]
  const next = current && from && copyIniValue(current, from, 'DEVICE', 'MIC_DEVICE')
  if (!next) throw new Error('マイクの設定 (MIC_DEVICE) が見つかりません')
  const before = await createBackup(dir, '入れ替え前', now)
  await write(dir, MAIN_FILE, next)
  return before
}
