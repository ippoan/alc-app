import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IDBFactory } from 'fake-indexeddb'
import { openIdb } from '~/utils/idb'
import { FakeDir, bytes, text } from '../helpers/fake-fs'
import {
  allowConfigDir, backupName, canPickConfigDir, copyIniValue, createBackup, iniValue, listBackups, loadConfigDir,
  micOf, pickConfigDir, readServerIni, restoreBackup, saveConfigDir, swapMic, type ConfigDir,
} from '~/utils/it-server-config'

// 「マイク」の cp932。2 バイト目に `}` (0x7D) や `C` が混ざる
const MIC_JA = '\x83}\x83C\x83N (Voice Bridge)'
const ini = (mic: string, place = '\x96{\x8e\xd0') =>
  `[PORT]\r\nMIC_DEVICE=other\r\n\r\n[DEVICE]\r\nMIC_DEVICE=${mic}\r\nCAM_DEVICE=cam,MJPG\r\n\r\n[TENKO]\r\nPLACE=${place}\r\n`
const asDir = (d: FakeDir) => d as unknown as ConfigDir
const openStore = async () =>
  (await openIdb('alc-it-server', 1, () => {})).transaction('handles').objectStore('handles')
const at = (s: number) => new Date(2026, 11, 19, 9, 5, s)

describe('ini', () => {
  it('節と名前が合う値だけを cp932 で読む (大文字小文字は見ない)', () => {
    expect(micOf(bytes(ini(MIC_JA)))).toBe('マイク (Voice Bridge)')
    expect(iniValue(bytes(ini('a')), 'tenko', 'place')).toBe('本社')
    expect(iniValue(bytes(ini('a')), 'PORT', 'CAM_DEVICE')).toBeNull()
    expect(iniValue(bytes('comment\r\n[DEVICE]\r\nnothing\r\n'), 'DEVICE', 'nothing')).toBeNull()
  })

  it('1 つの値だけを移し、ほかのバイトは変えない', () => {
    const out = copyIniValue(bytes(ini('Realtek')), bytes(ini(MIC_JA, 'x')), 'DEVICE', 'MIC_DEVICE')!
    expect(text(out)).toBe(ini(MIC_JA))
  })

  it('どちらかに値が無ければ何も作らない', () => {
    const empty = bytes('[DEVICE]\r\n')
    expect(copyIniValue(empty, bytes(ini('a')), 'DEVICE', 'MIC_DEVICE')).toBeNull()
    expect(copyIniValue(bytes(ini('a')), empty, 'DEVICE', 'MIC_DEVICE')).toBeNull()
  })
})

describe('フォルダ', () => {
  const w = window as unknown as { showDirectoryPicker?: unknown }
  beforeEach(() => { globalThis.indexedDB = new IDBFactory() })
  afterEach(() => { delete w.showDirectoryPicker })

  it('対応しているブラウザかを見分ける', () => {
    expect(canPickConfigDir()).toBe(false)
    w.showDirectoryPicker = vi.fn()
    expect(canPickConfigDir()).toBe(true)
  })

  it('選んだフォルダを返す。やめたら null、ほかの失敗はそのまま投げる', async () => {
    const dir = new FakeDir('Server')
    w.showDirectoryPicker = vi.fn(async () => dir)
    expect(await pickConfigDir()).toBe(dir)
    w.showDirectoryPicker = vi.fn(async () => { throw new DOMException('x', 'AbortError') })
    expect(await pickConfigDir()).toBeNull()
    w.showDirectoryPicker = vi.fn(async () => { throw new DOMException('だめ', 'SecurityError') })
    await expect(pickConfigDir()).rejects.toThrow('だめ')
  })

  it('読み取りだけで選び、読み取りの許可だけを求められる (点呼簿の Excel)', async () => {
    const dir = new FakeDir('x')
    const pick = w.showDirectoryPicker = vi.fn(async () => dir)
    await pickConfigDir()
    await pickConfigDir('other', 'read')
    expect(pick.mock.calls).toEqual([[{ id: 'it-server', mode: 'readwrite' }], [{ id: 'other', mode: 'read' }]])
    const query = vi.spyOn(dir, 'queryPermission').mockResolvedValue('prompt')
    const request = vi.spyOn(dir, 'requestPermission')
    expect(await allowConfigDir(asDir(dir), 'read')).toBe(true)
    expect([query.mock.calls, request.mock.calls]).toEqual([[[{ mode: 'read' }]], [[{ mode: 'read' }]]])
  })

  it('選んだフォルダを覚える', async () => {
    expect(await loadConfigDir()).toBeUndefined()
    await saveConfigDir({ name: 'Server' } as ConfigDir)
    expect(await loadConfigDir()).toEqual({ name: 'Server' })
  })

  it('覚えられない物は失敗にする', async () => {
    await expect(saveConfigDir((() => {}) as unknown as ConfigDir)).rejects.toThrow()
  })

  it('覚えた場所を読めなければ失敗にする', async () => {
    await saveConfigDir({ name: 'Server' } as ConfigDir)
    const proto = Object.getPrototypeOf(await openStore())
    const spy = vi.spyOn(proto, 'get').mockImplementation(() => {
      const r = { error: new Error('読めない') } as unknown as IDBRequest
      setTimeout(() => r.onerror!(new Event('error')))
      return r
    })
    await expect(loadConfigDir()).rejects.toThrow('読めない')
    spy.mockRestore()
  })

  it('許可が無ければ求める', async () => {
    const dir = new FakeDir('Server')
    dir.permission = 'prompt'
    expect(await allowConfigDir(asDir(dir))).toBe(true)
    expect(await allowConfigDir(asDir(dir))).toBe(true)
    dir.permission = 'prompt'
    dir.afterRequest = 'denied'
    expect(await allowConfigDir(asDir(dir))).toBe(false)
  })

  it('server.ini が無ければ null、読めないときは投げる', async () => {
    const dir = new FakeDir('x')
    expect(await readServerIni(asDir(dir))).toBeNull()
    dir.failRead = 'NotAllowedError'
    await expect(readServerIni(asDir(dir))).rejects.toThrow('fail')
  })
})

describe('控え', () => {
  let dir: FakeDir
  const saved = (name: string) => dir.dirs.get('alc-backup')!.dirs.get(name)!
  beforeEach(() => {
    dir = new FakeDir('Server', { 'server.ini': ini('Realtek'), 'master.dat': 'A\r\n', 'IT_Server.exe': 'MZ' })
  })

  it('名前は日時。使えない字は除く', () => {
    expect(backupName('', at(7))).toBe('20261219-090507')
    expect(backupName(' 席/で:受ける. ', at(7))).toBe('20261219-090507_席で受ける')
  })

  it('在る設定ファイルだけを、中身を変えずに写す', async () => {
    const name = await createBackup(asDir(dir), '元')
    expect([...saved(name).files.keys()].sort()).toEqual(['master.dat', 'server.ini'])
    expect(text(saved(name).files.get('server.ini')!)).toBe(ini('Realtek'))
  })

  it('server.ini が無いフォルダでは取らない', async () => {
    dir.files.delete('server.ini')
    await expect(createBackup(asDir(dir), '')).rejects.toThrow('server.ini がありません')
    expect(dir.dirs.size).toBe(0)
  })

  it('新しい順に並べ、控えでない物は出さない', async () => {
    await createBackup(asDir(dir), 'a', at(1))
    dir.files.set('server.ini', bytes(ini(MIC_JA)))
    await createBackup(asDir(dir), 'b', at(2))
    const root = dir.dirs.get('alc-backup')!
    root.files.set('memo.txt', bytes('x'))
    root.dirs.set('empty', new FakeDir('empty'))
    expect(await listBackups(asDir(dir))).toEqual([
      { name: '20261219-090502_b', mic: 'マイク (Voice Bridge)' },
      { name: '20261219-090501_a', mic: 'Realtek' },
    ])
  })

  it('全部を控えに戻し、その前の設定も控えに残す', async () => {
    const name = await createBackup(asDir(dir), '元', at(1))
    dir.files.set('server.ini', bytes(ini(MIC_JA)))
    dir.files.set('master.dat', bytes('B\r\n'))
    const before = await restoreBackup(asDir(dir), name, at(2))
    expect(text(dir.files.get('server.ini')!)).toBe(ini('Realtek'))
    expect(text(dir.files.get('master.dat')!)).toBe('A\r\n')
    expect(before).toBe('20261219-090502_入れ替え前')
    expect(text(saved(before).files.get('master.dat')!)).toBe('B\r\n')
  })

  it('マイクだけを入れ替え、ほかの設定は今のまま', async () => {
    const name = await createBackup(asDir(dir), '元', at(1))
    dir.files.set('server.ini', bytes(ini(MIC_JA, 'new')))
    const before = await swapMic(asDir(dir), name, at(2))
    expect(text(dir.files.get('server.ini')!)).toBe(ini('Realtek', 'new'))
    expect(text(saved(before).files.get('server.ini')!)).toBe(ini(MIC_JA, 'new'))
  })

  it('マイクの設定が無ければ何も書かない', async () => {
    const name = await createBackup(asDir(dir), '元', at(1))
    dir.files.set('server.ini', bytes('[DEVICE]\r\n'))
    await expect(swapMic(asDir(dir), name)).rejects.toThrow('MIC_DEVICE')
    dir.files.delete('server.ini')
    await expect(swapMic(asDir(dir), name)).rejects.toThrow('MIC_DEVICE')
    expect(dir.dirs.get('alc-backup')!.dirs.size).toBe(1)
  })

  it('控えを正しく書けなければ、設定には触らない', async () => {
    const name = await createBackup(asDir(dir), '元', at(1))
    dir.files.set('server.ini', bytes(ini(MIC_JA)))
    const broken = new FakeDir('20261219-090502_入れ替え前')
    broken.corrupt = true
    dir.dirs.get('alc-backup')!.dirs.set(broken.name, broken)
    await expect(restoreBackup(asDir(dir), name, at(2))).rejects.toThrow('正しく書けませんでした')
    expect(text(dir.files.get('server.ini')!)).toBe(ini(MIC_JA))
  })
})
