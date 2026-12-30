// 開発用の遠隔操作 (Refs ippoan/alc-app-s3#352): 設定・宛先の見分け・命令の実行
import { registerSeatManagerScreen } from '~/utils/seat-manager-logout'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { effectScope, ref } from 'vue'
import { readReloadContext, resetReloadContext, useKioskScreen } from '~/composables/useKioskScreen'

const prep = vi.hoisted(() => ({ prepare: vi.fn(), identify: vi.fn(), study: vi.fn(), relearn: vi.fn(), match: vi.fn(), prune: vi.fn(), screen: vi.fn() }))
const { answerLegacyAlcRead, isOwnLegacyAlcRequest } = vi.hoisted(() => ({ answerLegacyAlcRead: vi.fn(), isOwnLegacyAlcRequest: vi.fn(async (_id: string) => false) }))
vi.mock('~/utils/legacy-alc-request', () => ({ isOwnLegacyAlcRequest }))
vi.mock('~/utils/legacy-alc-source', async importOriginal => ({
  ...(await importOriginal<typeof import('~/utils/legacy-alc-source')>()),
  answerLegacyAlcRead,
}))
vi.mock('~/utils/vein-module', () => ({
  prepareVeinModuleRecord: prep.prepare,
  matchVeinModuleEmployee: prep.match,
  identifyVeinModuleEmployee: prep.identify,
  readVeinModuleStudy: prep.study,
  relearnVeinModuleSlot: prep.relearn,
  relearnOnHit: prep.prune,
  setVeinMatchScreen: prep.screen,
}))
const api = vi.hoisted(() => ({ check: vi.fn(), printer: vi.fn() }))
vi.mock('~/utils/api', () => ({ checkVeinModuleStudy: api.check, getDevicePrinter: api.printer }))
const printSend = vi.hoisted(() => ({ attempt: vi.fn() }))
vi.mock('~/utils/print-send', () => ({ attemptPrintDoc: printSend.attempt }))
const ext = vi.hoisted(() => ({ ask: vi.fn(), version: vi.fn(async (): Promise<string | null> => null), update: vi.fn() }))
vi.mock('~/utils/alc-cam-extension', () => ({ askExtension: ext.ask, readExtensionVersion: ext.version, startExtensionUpdate: ext.update }))
const winLog = { run: vi.fn() }
const db = vi.hoisted(() => ({ load: vi.fn(), remove: vi.fn(async (_employeeId: string) => {}) }))
vi.mock('~/utils/vein-db', () => ({ loadVeinModuleEntries: db.load, deleteVeinModuleEntry: db.remove }))
const add = vi.hoisted(() => ({ fn: vi.fn() }))
vi.mock('~/composables/useVeinAddDevice', () => ({ addThisDeviceFinger: add.fn }))
const lines = vi.hoisted(() => ({ snapshot: vi.fn(() => '') }))
vi.mock('~/utils/vein-line-log', () => ({
  redactVeinLine: (l: string) => l.replace(/[0-9A-F]{32,}/g, '<hex>'),
  snapshotVeinLines: lines.snapshot,
  // plugins/page-log.client.ts (テストの Nuxt app にも載る) が PC PAGE を書く
  recordVeinLine: () => {},
}))

import {
  KIOSK_OP_MIN_VERSION,
  KIOSK_PRINT_DOC_OP,
  KIOSK_PRINTER_INFO_OP,
  PRINTER_INFO_TIMEOUT_MS,
  KIOSK_REMOTE_KEY,
  kioskAppVersion,
  kioskVersionAtLeast,
  kioskDeviceIdFromJwt,
  kioskDeviceIdFromSub,
  parseKioskCommand,
  readKioskRemoteEnabled,
  respondToKioskCommand,
  runKioskCommand,
  writeKioskRemoteEnabled,
  type KioskCommand,
  type KioskRemotePort,
} from '~/utils/kiosk-remote'
import type { VeinMatchResult } from '~/composables/useVeinSerial'
import type { AppUpdateApplyNowResult } from '~/utils/app-update-gate'

const EMP = '0f8fad5b-d9cb-469f-a165-70867728950e'

function jwt(payload: Record<string, unknown>): string {
  const seg = (v: unknown) => btoa(JSON.stringify(v)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return `${seg({ alg: 'HS256' })}.${seg(payload)}.sig`
}

function makePort(over: Partial<KioskRemotePort> = {}) {
  const lastMatch = ref<VeinMatchResult | null>(null)
  const port = {
    isConnected: ref(true),
    syncWrite: vi.fn(async () => {}),
    syncClear: vi.fn(async () => {}),
    say: vi.fn(async () => {}),
    enroll: vi.fn(async () => new Uint8Array()),
    verify: vi.fn(async () => true),
    identify: vi.fn(async () => 12),
    syncInfo: vi.fn(async () => ({ users: 1, max: 100 })),
    request: vi.fn(async () => 'VEIN RECORD 10 0 ' + 'AB'.repeat(20)),
    lastMatch,
    ...over,
  }
  return { port, lastMatch }
}

function cmd(op: string, args: Record<string, unknown> = {}): KioskCommand {
  return { id: 'c1', device_id: 'alarm-k1', op, args }
}

/** 照合の命令を実行する (遠隔の試験の照合中は画面の AUTO を止める: その間の held を記録する) */
async function runMatch(c: KioskCommand, p: ReturnType<typeof makePort>, progress = vi.fn(async () => {})) {
  const vein = (await import('~/composables/useVeinSerial')).useVeinSerial()
  const held: boolean[] = []
  p.port.say.mockImplementation(async () => { held.push(vein.auto.held()) })
  const r = await runKioskCommand(c, { port: p.port, deviceId: 'alarm-k1', progress })
  expect(held.length).toBeGreaterThan(0)
  expect(held.every(Boolean)).toBe(true)
  expect(vein.auto.held()).toBe(false)
  return r
}

beforeEach(() => {
  localStorage.clear()
  prep.prepare.mockReset()
  prep.identify.mockReset()
  prep.study.mockReset()
  api.check.mockReset()
  db.load.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('設定', () => {
  it('既定はオフ。書くと読める・消せる', () => {
    expect(readKioskRemoteEnabled()).toBe(false)
    writeKioskRemoteEnabled(true)
    expect(localStorage.getItem(KIOSK_REMOTE_KEY)).toBe('1')
    expect(readKioskRemoteEnabled()).toBe(true)
    writeKioskRemoteEnabled(false)
    expect(readKioskRemoteEnabled()).toBe(false)
  })

  it('localStorage が使えなければオフ (書きは黙る)', () => {
    const get = vi.spyOn(localStorage, 'getItem').mockImplementation(() => { throw new Error('denied') })
    const set = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('denied') })
    expect(readKioskRemoteEnabled()).toBe(false)
    expect(() => writeKioskRemoteEnabled(true)).not.toThrow()
    get.mockRestore()
    set.mockRestore()
  })
})

describe('端末の id', () => {
  it('鍵で取った token は alarm-<指紋>、それ以外は sub のまま、無ければ null', () => {
    expect(kioskDeviceIdFromSub('alarm:0123456789abcdef')).toBe('alarm-0123456789abcdef')
    expect(kioskDeviceIdFromSub('k1')).toBe('k1')
    expect(kioskDeviceIdFromSub('')).toBeNull()
    expect(kioskDeviceIdFromSub(1)).toBeNull()
  })

  it('JWT の payload から作る。壊れた JWT は null', () => {
    expect(kioskDeviceIdFromJwt(jwt({ sub: 'alarm:0123456789abcdef' }))).toBe('alarm-0123456789abcdef')
    expect(kioskDeviceIdFromJwt(null)).toBeNull()
    expect(kioskDeviceIdFromJwt('nodot')).toBeNull()
    expect(kioskDeviceIdFromJwt('a.!!!.c')).toBeNull()
  })
})

describe('画面の版 (Refs ippoan/alc-app#813)', () => {
  it('この画面の版は runtimeConfig の appVersion (テストでは dev)', () => {
    expect(kioskAppVersion()).toBe('dev')
  })

  it('命令ごとに要る版を持つ', () => {
    expect(KIOSK_PRINT_DOC_OP).toBe('print_doc')
    expect(KIOSK_OP_MIN_VERSION).toEqual({ vein_study_check: 'v0.0.637', vein_relearn_reset: 'v0.0.639', vein_study_prune: 'v0.0.686', page_update: 'v0.0.646', page_reload: 'v0.0.1064' })
  })

  it('★ タグの形の版を数で比べる (版が無い・形の外れた版は足りない扱い)', () => {
    expect(kioskVersionAtLeast('v0.0.639', 'v0.0.639')).toBe(true)
    expect(kioskVersionAtLeast('v0.0.640', 'v0.0.639')).toBe(true)
    expect(kioskVersionAtLeast('v0.1.0', 'v0.0.639')).toBe(true)
    expect(kioskVersionAtLeast('0.0.1000', 'v0.0.639')).toBe(true)
    expect(kioskVersionAtLeast('v0.0.638', 'v0.0.639')).toBe(false)
    expect(kioskVersionAtLeast('v0.0.99', 'v0.0.637')).toBe(false)
    expect(kioskVersionAtLeast(undefined, 'v0.0.637')).toBe(false)
    expect(kioskVersionAtLeast(null, 'v0.0.637')).toBe(false)
    expect(kioskVersionAtLeast('', 'v0.0.637')).toBe(false)
    expect(kioskVersionAtLeast('nightly', 'v0.0.637')).toBe(false)
  })

  it('開発中の画面 (dev・staging の commit SHA) は比べずに足りる扱い', () => {
    expect(kioskVersionAtLeast('dev', 'v0.0.639')).toBe(true)
    expect(kioskVersionAtLeast('027fa94f956cfae4b333a4c9fb22a7f44e6bdb14', 'v0.0.639')).toBe(true)
  })
})

describe('parseKioskCommand', () => {
  it('形の合う命令を読み、args が外れていれば {}', () => {
    expect(parseKioskCommand({ type: 'kiosk_command', id: 'c1', device_id: 'k', op: 'hello', args: { a: 1 } }))
      .toEqual({ id: 'c1', device_id: 'k', op: 'hello', args: { a: 1 } })
    expect(parseKioskCommand({ id: 'c1', device_id: 'k', op: 'hello', args: [1] })?.args).toEqual({})
  })

  it('id・宛先・op が外れていれば null', () => {
    expect(parseKioskCommand(null)).toBeNull()
    expect(parseKioskCommand('x')).toBeNull()
    expect(parseKioskCommand({ id: '', device_id: 'k', op: 'hello' })).toBeNull()
    expect(parseKioskCommand({ id: 'c', device_id: 1, op: 'hello' })).toBeNull()
    expect(parseKioskCommand({ id: 'c', device_id: 'k' })).toBeNull()
  })
})

describe('runKioskCommand', () => {
  it('hello / vein_info / vein_clear', async () => {
    const p = makePort()
    const deps = { port: p.port, deviceId: 'alarm-k1', progress: vi.fn(async () => {}) }
    expect(await runKioskCommand(cmd('hello'), deps)).toEqual({
      done: true, ok: true, op: 'hello', result: { device_id: 'alarm-k1', vein_connected: true },
    })
    expect((await runKioskCommand(cmd('vein_info'), deps)).result).toEqual({ users: 1, max: 100 })
    db.load.mockResolvedValue([
      { employeeId: EMP, moduleId: 10, updatedAt: 'v1', approved: true },
      { employeeId: 'e2', moduleId: 11, updatedAt: 'v1', approved: true },
    ])
    expect((await runKioskCommand(cmd('vein_clear', { id: 10 }), deps)).result).toEqual({ cleared: 10, module: 'cleared', entries_removed: 1 })
    expect(p.port.syncClear).toHaveBeenCalledWith(10)
    // 対応表のその ID の行も消す (ほかの ID の行は残す)
    expect(db.remove).toHaveBeenCalledTimes(1)
    expect(db.remove).toHaveBeenCalledWith(EMP)
    // モジュールが既に空 (未登録) でも、対応表の行は消す
    p.port.syncClear.mockRejectedValueOnce(new Error('RC=07'))
    expect((await runKioskCommand(cmd('vein_clear', { id: 10 }), deps)).result).toEqual({ cleared: 10, module: 'RC=07', entries_removed: 1 })
    expect(db.remove).toHaveBeenCalledTimes(2)
    expect(await runKioskCommand(cmd('vein_clear', { id: 9 }), deps)).toMatchObject({ ok: false, error: 'id は 10〜100 で指定してください' })
  })

  describe('vein_study_check (Refs ippoan/alc-app#817)', () => {
    const owner = { employeeId: EMP, moduleId: 12, updatedAt: 'v1', approved: true }

    it('持ち主の覚えを読んでサーバーに照らし、結果だけ返す (記録の中身・枠の書き換えは無い)', async () => {
      const p = makePort()
      db.remove.mockClear()
      db.load.mockResolvedValue([{ ...owner, employeeId: 'other', moduleId: 13 }, owner])
      const study = new Uint8Array([0xDE, 0xAD])
      prep.study.mockResolvedValue({ kind: 'ok', study })
      const entries = [{ index: 0, owner_pass: true, others: [] }, { index: 1, owner_pass: false, others: ['e2'] }]
      api.check.mockResolvedValue({ learned: 2, entries })
      const r = await runKioskCommand(cmd('vein_study_check', { id: 12 }), { port: p.port, deviceId: 'k', progress: vi.fn(), scope: 'manager-device' })
      expect(r).toEqual({ done: true, ok: true, op: 'vein_study_check', result: { id: 12, employee_id: EMP, learned: 2, entries } })
      expect(prep.study).toHaveBeenCalledWith(p.port, 12)
      expect(api.check).toHaveBeenCalledWith(EMP, study, 'manager-device', { slot: 12 })
      expect(p.port.syncWrite).not.toHaveBeenCalled()
      expect(p.port.syncClear).not.toHaveBeenCalled()
      expect(db.remove).not.toHaveBeenCalled()
    })

    it('持ち主が居なければ no_owner (読まない)', async () => {
      db.load.mockResolvedValue([{ ...owner, moduleId: 13 }])
      const r = await runKioskCommand(cmd('vein_study_check', { id: 12 }), { port: makePort().port, deviceId: 'k', progress: vi.fn() })
      expect(r).toMatchObject({ ok: true, result: { id: 12, error: 'no_owner' } })
      expect(prep.study).not.toHaveBeenCalled()
      expect(api.check).not.toHaveBeenCalled()
    })

    it('覚えを読めない (古いファーム) なら study_unsupported (照らさない)', async () => {
      db.load.mockResolvedValue([owner])
      prep.study.mockResolvedValue({ kind: 'unsupported' })
      const r = await runKioskCommand(cmd('vein_study_check', { id: 12 }), { port: makePort().port, deviceId: 'k', progress: vi.fn() })
      expect(r).toMatchObject({ ok: true, result: { id: 12, employee_id: EMP, error: 'study_unsupported' } })
      expect(api.check).not.toHaveBeenCalled()
    })

    it('★ 読み取りに失敗した (TIMEOUT 等) なら study_unsupported ではなく study_failed と理由 (照らさない、Refs ippoan/alc-app#813)', async () => {
      db.load.mockResolvedValue([owner])
      prep.study.mockResolvedValue({ kind: 'failed', reason: 'TIMEOUT' })
      const r = await runKioskCommand(cmd('vein_study_check', { id: 12 }), { port: makePort().port, deviceId: 'k', progress: vi.fn() })
      expect(r).toEqual({ done: true, ok: true, op: 'vein_study_check', result: { id: 12, employee_id: EMP, error: 'study_failed', reason: 'TIMEOUT' } })
      expect(api.check).not.toHaveBeenCalled()
    })

    it('機体が使用中なら device_busy (読まない・照らさない)', async () => {
      db.load.mockResolvedValue([owner])
      const r = await runKioskCommand(cmd('vein_study_check', { id: 12 }), { port: makePort().port, deviceId: 'k', progress: vi.fn(), isBusy: () => true })
      expect(r).toEqual({ done: true, ok: true, op: 'vein_study_check', result: { id: 12, error: 'device_busy' } })
      expect(prep.study).not.toHaveBeenCalled()
      expect(api.check).not.toHaveBeenCalled()
    })

    it('照らす API が失敗したら ok: false と理由。id が範囲外も ok: false', async () => {
      db.load.mockResolvedValue([owner])
      prep.study.mockResolvedValue({ kind: 'ok', study: new Uint8Array([1]) })
      api.check.mockRejectedValue(new Error('invalid_study_record'))
      const deps = { port: makePort().port, deviceId: 'k', progress: vi.fn() }
      expect(await runKioskCommand(cmd('vein_study_check', { id: 12 }), deps)).toEqual({ done: true, ok: false, op: 'vein_study_check', error: 'invalid_study_record' })
      expect(await runKioskCommand(cmd('vein_study_check', { id: 5 }), deps)).toMatchObject({ ok: false, error: 'id は 10〜100 で指定してください' })
    })
  })

  describe('vein_relearn_reset (覚えを消す、Refs ippoan/alc-app#813)', () => {
    it('★ 枠の番号と鍵をそのまま渡して同じ枠に書き直させ、記録の中身を返さない (prepare・clear は呼ばない)', async () => {
      const p = makePort()
      db.remove.mockClear()
      prep.relearn.mockResolvedValue({ rewritten: true, employeeId: EMP })
      const r = await runKioskCommand(cmd('vein_relearn_reset', { id: 11 }), { port: p.port, deviceId: 'k', progress: vi.fn(), scope: 'manager-device' })
      expect(r).toEqual({ done: true, ok: true, op: 'vein_relearn_reset', result: { id: 11, employee_id: EMP, rewritten: true } })
      expect(prep.relearn).toHaveBeenCalledWith(p.port, 11, 'manager-device')
      expect(prep.prepare).not.toHaveBeenCalled()
      expect(p.port.syncClear).not.toHaveBeenCalled()
      expect(db.remove).not.toHaveBeenCalled()
    })

    it('持ち主なし no_owner・記録なし no_record をそのまま返す', async () => {
      const deps = { port: makePort().port, deviceId: 'k', progress: vi.fn() }
      prep.relearn.mockResolvedValueOnce({ rewritten: false, error: 'no_owner' })
      expect((await runKioskCommand(cmd('vein_relearn_reset', { id: 11 }), deps)).result).toEqual({ id: 11, error: 'no_owner' })
      prep.relearn.mockResolvedValueOnce({ rewritten: false, error: 'no_record', employeeId: EMP })
      expect((await runKioskCommand(cmd('vein_relearn_reset', { id: 11 }), deps)).result).toEqual({ id: 11, employee_id: EMP, error: 'no_record' })
      expect(prep.relearn).toHaveBeenLastCalledWith(deps.port, 11, 'default')
    })

    it('機体が使用中なら device_busy (書かない)。書き込みの失敗・範囲外の id は ok: false', async () => {
      const deps = { port: makePort().port, deviceId: 'k', progress: vi.fn() }
      prep.relearn.mockClear()
      expect(await runKioskCommand(cmd('vein_relearn_reset', { id: 11 }), { ...deps, isBusy: () => true }))
        .toEqual({ done: true, ok: true, op: 'vein_relearn_reset', result: { id: 11, error: 'device_busy' } })
      expect(prep.relearn).not.toHaveBeenCalled()
      prep.relearn.mockRejectedValueOnce(new Error('WRITE_SEQ'))
      expect(await runKioskCommand(cmd('vein_relearn_reset', { id: 11 }), deps)).toEqual({ done: true, ok: false, op: 'vein_relearn_reset', error: 'WRITE_SEQ' })
      expect(await runKioskCommand(cmd('vein_relearn_reset', { id: 101 }), deps)).toMatchObject({ ok: false, error: 'id は 10〜100 で指定してください' })
    })
  })

  describe('vein_study_prune (合わない覚えを消す、Refs ippoan/alc-app#813)', () => {
    it('★ 枠の持ち主を本人として照合の後の手入れと同じ処理を回し、結果だけを返す (記録の中身は返さない)', async () => {
      const p = makePort()
      db.load.mockResolvedValue([{ employeeId: EMP, moduleId: 12, updatedAt: 'v1', approved: true }])
      prep.prune.mockResolvedValue({ kind: 'rewrote', wrote: 'study', bad: 4, kept: 2 })
      const r = await runKioskCommand(cmd('vein_study_prune', { id: 12 }), { port: p.port, deviceId: 'k', progress: vi.fn(), scope: 'manager-device' })
      expect(r).toEqual({ done: true, ok: true, op: 'vein_study_prune', result: { id: 12, employee_id: EMP, kind: 'rewrote', wrote: 'study', bad: 4, kept: 2 } })
      expect(prep.prune).toHaveBeenCalledWith(p.port, 12, EMP, 'manager-device')
    })

    it('持ち主なし no_owner・使用中 device_busy は手入れを回さない。範囲外の id は ok: false', async () => {
      const deps = { port: makePort().port, deviceId: 'k', progress: vi.fn() }
      prep.prune.mockClear()
      db.load.mockResolvedValue([])
      expect((await runKioskCommand(cmd('vein_study_prune', { id: 12 }), deps)).result).toEqual({ id: 12, error: 'no_owner' })
      expect((await runKioskCommand(cmd('vein_study_prune', { id: 12 }), { ...deps, isBusy: () => true })).result).toEqual({ id: 12, error: 'device_busy' })
      expect(prep.prune).not.toHaveBeenCalled()
      expect(await runKioskCommand(cmd('vein_study_prune', { id: 101 }), deps)).toMatchObject({ ok: false, error: 'id は 10〜100 で指定してください' })
    })
  })

  it('vein_entries は対応表だけ (記録の中身は無い)', async () => {
    db.load.mockResolvedValue([
      { employeeId: EMP, moduleId: 10, updatedAt: 'v1', approved: true, native: true, registeredDeviceId: 'alarm:x', lastUsedAt: 5, source: 'other' },
      { employeeId: 'e2', moduleId: 11, updatedAt: 'v2', approved: false },
    ])
    const r = await runKioskCommand(cmd('vein_entries'), { port: makePort().port, deviceId: 'k', progress: vi.fn() })
    expect(r.result).toEqual([
      { employee_id: EMP, module_id: 10, version: 'v1', approved: true, native: true, registered_device_id: 'alarm:x', last_used_at: 5, source: 'other' },
      { employee_id: 'e2', module_id: 11, version: 'v2', approved: false, native: false, registered_device_id: null, last_used_at: null, source: null },
    ])
  })

  it('vein_prepare はキオスクと同じ手順を呼ぶ (scope は既定でキオスクの鍵)', async () => {
    prep.prepare.mockResolvedValue(10)
    const p = makePort()
    const r = await runKioskCommand(cmd('vein_prepare', { employee_id: EMP }), { port: p.port, deviceId: 'k', progress: vi.fn() })
    expect(r.result).toEqual({ module_id: 10 })
    expect(prep.prepare).toHaveBeenCalledWith(p.port, EMP, 'default')
    expect(await runKioskCommand(cmd('vein_prepare', { employee_id: 'x' }), { port: p.port, deviceId: 'k', progress: vi.fn() }))
      .toMatchObject({ ok: false, error: 'employee_id (UUID) が要ります' })
  })

  it('★ vein_verify は指を待たずに「指を置いて」の後すぐ 1:1 (点数も返す)、id が無ければ 1:N', async () => {
    const p = makePort()
    p.lastMatch.value = { kind: 'VERIFIED', id: 10, score: 73, threshold: 55, via: 'FV', thresholds: [62, 55, 79] }
    const progress = vi.fn(async () => {})
    const r = await runMatch(cmd('vein_verify', { id: 10 }), p, progress)
    expect(progress).toHaveBeenCalledWith({ done: false, stage: 'waiting_finger' })
    expect(p.port.say).toHaveBeenCalledWith('PLACE')
    expect(p.port.say.mock.invocationCallOrder[0]).toBeLessThan(p.port.verify.mock.invocationCallOrder[0]!)
    expect(p.port.verify).toHaveBeenCalledWith(10)
    expect(r.result).toEqual({ module_id: 10, match: { kind: 'VERIFIED', id: 10, score: 73, threshold: 55, via: 'FV', thresholds: [62, 55, 79] } })

    p.port.verify.mockResolvedValueOnce(false)
    p.lastMatch.value = null
    expect((await runMatch(cmd('vein_verify', { id: 10 }), p)).result).toEqual({ module_id: null, match: null })
    expect((await runMatch(cmd('vein_verify'), p)).result).toMatchObject({ module_id: 12 })
    expect(p.port.identify).toHaveBeenCalled()
  })

  it('照合の失敗は ok: false (案内の失敗と途中経過の失敗は無視)。失敗しても画面の AUTO の止めは戻す', async () => {
    const p = makePort({ say: vi.fn(async () => { throw new Error('busy') }), verify: vi.fn(async () => { throw new Error('TIMEOUT') }) })
    expect(await runKioskCommand(cmd('vein_verify', { id: 10 }), { port: p.port, deviceId: 'k', progress: vi.fn(async () => { throw new Error('net') }) }))
      .toMatchObject({ ok: false, error: 'TIMEOUT' })
    const vein = (await import('~/composables/useVeinSerial')).useVeinSerial()
    expect(vein.auto.held()).toBe(false)
  })

  it('★ kiosk_flow: 用意 → 「指を置いて」→ 本番と同じ matchVeinModuleEmployee → 乗務員の照会 (本人か)', async () => {
    prep.prepare.mockResolvedValue(10)
    prep.match.mockResolvedValue({ id: 10, record: null })
    prep.identify.mockResolvedValue({ kind: 'hit', employee: { id: EMP } })
    const p = makePort()
    const r = await runMatch(cmd('kiosk_flow', { employee_id: EMP }), p)
    expect(r.result).toEqual({ module_id: 10, verified: true, match: null, outcome: 'hit', expected: true })
    expect(prep.match).toHaveBeenCalledWith(p.port, EMP, undefined, expect.any(Function), 'default')
    // 照合の記録に遠隔試験の照合だと分かる印を付ける (Refs ippoan/alc-app#953)
    expect(prep.screen).toHaveBeenLastCalledWith('remote')
    expect(p.port.verify).not.toHaveBeenCalled()
    expect(prep.identify).toHaveBeenCalledWith(10, 'default')
    // やり直しの前は「もう一度」を鳴らす (鳴らせなくても続ける)
    const onRetry = prep.match.mock.calls[0]![3] as () => Promise<void>
    p.port.say.mockRejectedValueOnce(new Error('busy'))
    await onRetry()
    expect(p.port.say).toHaveBeenLastCalledWith('AGAIN')
  })

  it('kiosk_flow: 不一致は照会しない・承認済みの記録が無ければ照合しない', async () => {
    prep.prepare.mockResolvedValue(10)
    prep.match.mockResolvedValue(null)
    const p = makePort()
    expect((await runMatch(cmd('kiosk_flow', { employee_id: EMP }), p)).result)
      .toEqual({ module_id: 10, verified: false, match: null, outcome: 'miss' })
    expect(prep.identify).not.toHaveBeenCalled()

    prep.prepare.mockResolvedValue(null)
    const q = makePort()
    expect((await runKioskCommand(cmd('kiosk_flow', { employee_id: EMP }), { port: q.port, deviceId: 'k', progress: vi.fn() })).result)
      .toEqual({ module_id: null, reason: 'no_approved_record' })
    expect(q.port.say).not.toHaveBeenCalled()
  })

  it('serial は応答を伏せて返す。line と prefix が要る', async () => {
    const p = makePort()
    const deps = { port: p.port, deviceId: 'k', progress: vi.fn() }
    expect((await runKioskCommand(cmd('serial', { line: 'VEIN TEST READ 10', prefix: 'VEIN RECORD' }), deps)).result)
      .toEqual({ line: 'VEIN RECORD 10 0 <hex>' })
    expect(p.port.request).toHaveBeenCalledWith('VEIN TEST READ 10', 'VEIN RECORD', 10_000)
    await runKioskCommand(cmd('serial', { line: 'X', prefix: 'Y', timeout_ms: 999_999 }), deps)
    expect(p.port.request).toHaveBeenLastCalledWith('X', 'Y', 100_000)
    expect(await runKioskCommand(cmd('serial', { line: 'X' }), deps)).toMatchObject({ ok: false, error: 'line と prefix が要ります' })
  })

  it('lines は直近 n 行 (既定 50)', async () => {
    lines.snapshot.mockReturnValue(Array.from({ length: 60 }, (_, i) => `L${i}`).join('\n'))
    const deps = { port: makePort().port, deviceId: 'k', progress: vi.fn() }
    expect(((await runKioskCommand(cmd('lines', { n: 2 }), deps)).result as { lines: string[] }).lines).toEqual(['L58', 'L59'])
    expect(((await runKioskCommand(cmd('lines'), deps)).result as { lines: string[] }).lines).toHaveLength(50)
  })

  it('firmware_update は途中経過を返してから更新し、結果を返す。渡されていない画面では断る', async () => {
    const firmwareUpdate = vi.fn(async () => 'updated')
    const progress = vi.fn(async () => {})
    const r = await runKioskCommand(cmd('firmware_update'), { port: makePort().port, deviceId: 'k', progress, firmwareUpdate })
    expect(progress).toHaveBeenCalledWith({ done: false, stage: 'updating' })
    expect(r).toEqual({ done: true, ok: true, op: 'firmware_update', result: { outcome: 'updated' } })
    const failingProgress = vi.fn(async () => { throw new Error('net') })
    expect((await runKioskCommand(cmd('firmware_update'), { port: makePort().port, deviceId: 'k', progress: failingProgress, firmwareUpdate })).result)
      .toEqual({ outcome: 'updated' })
    expect(await runKioskCommand(cmd('firmware_update'), { port: makePort().port, deviceId: 'k', progress }))
      .toMatchObject({ ok: false, error: 'この画面ではファームを更新できません' })
  })

  it('log_upload は理由 on_demand で上げて結果を返す。渡されていない画面では断る', async () => {
    const logUpload = vi.fn(async () => true)
    const deps = { port: makePort().port, deviceId: 'k', progress: vi.fn(), logUpload }
    expect(await runKioskCommand(cmd('log_upload'), deps))
      .toEqual({ done: true, ok: true, op: 'log_upload', result: { uploaded: true } })
    expect(logUpload).toHaveBeenCalledWith('on_demand')
    logUpload.mockResolvedValueOnce(false)
    expect((await runKioskCommand(cmd('log_upload'), deps)).result).toEqual({ uploaded: false })
    expect(await runKioskCommand(cmd('log_upload'), { port: makePort().port, deviceId: 'k', progress: vi.fn() }))
      .toMatchObject({ ok: false, error: 'この画面ではログを上げられません' })
  })

  it('vein_add_finger は「この端末の指を足す」と同じ手順を呼び、置き直しを途中経過で返す。失敗は FAILED を鳴らして ok: false', async () => {
    const p = makePort()
    const progress = vi.fn(async () => {})
    add.fn.mockReset().mockImplementation(async (_port, _emp, _scope, onPlace: (n: number, total?: number) => void) => {
      onPlace(2, 6)
    })
    expect(await runKioskCommand(cmd('vein_add_finger', { employee_id: EMP }), { port: p.port, deviceId: 'k', progress, scope: 'manager-device' }))
      .toEqual({ done: true, ok: true, op: 'vein_add_finger', result: { added: true } })
    expect(add.fn).toHaveBeenCalledWith(p.port, EMP, 'manager-device', expect.any(Function))
    expect(progress).toHaveBeenCalledWith({ done: false, stage: 'waiting_finger' })
    expect(progress).toHaveBeenCalledWith({ done: false, stage: 'place_again', n: 2, total: 6 })
    expect(p.port.say).toHaveBeenLastCalledWith('ENROLLED')
    add.fn.mockRejectedValueOnce(new Error('RETAKE'))
    expect(await runKioskCommand(cmd('vein_add_finger', { employee_id: EMP }), { port: p.port, deviceId: 'k', progress: vi.fn(async () => { throw new Error('net') }) }))
      .toMatchObject({ ok: false, error: 'RETAKE' })
    expect(p.port.say).toHaveBeenLastCalledWith('FAILED')
    expect(await runKioskCommand(cmd('vein_add_finger'), { port: p.port, deviceId: 'k', progress }))
      .toMatchObject({ ok: false, error: 'employee_id (UUID) が要ります' })
  })

  it('知らない op は ok: false', async () => {
    expect(await runKioskCommand(cmd('nope'), { port: makePort().port, deviceId: 'k', progress: vi.fn() }))
      .toEqual({ done: true, ok: false, op: 'nope', error: '知らない op です: nope' })
  })
})

describe('respondToKioskCommand', () => {
  const SEAT_JWT = jwt({ sub: 'alarm:0123456789abcdef', dev_device: true })
  const frame = (deviceId: string, op = 'hello') => ({ type: 'kiosk_command', id: 'c1', device_id: deviceId, op, args: {} })
  const deps = (over: Partial<Parameters<typeof respondToKioskCommand>[1]> = {}) => ({
    jwt: vi.fn(async (): Promise<string | null> => SEAT_JWT),
    port: makePort().port,
    scope: 'manager-device' as const,
    report: vi.fn(async () => {}),
    pageUpdate: vi.fn((_dry: boolean): AppUpdateApplyNowResult => 'no_update'),
    checkUpdate: vi.fn(async () => false),
    reload: vi.fn(),
    windowsLog: winLog.run,
    ...over,
  })

  it('★ オンなら自分宛て・全キオスク宛ての命令に、渡された鍵の scope で答える', async () => {
    writeKioskRemoteEnabled(true)
    prep.prepare.mockResolvedValue(10)
    const d = deps()
    await respondToKioskCommand(frame('alarm-0123456789abcdef'), d)
    await respondToKioskCommand({ ...frame('*', 'vein_prepare'), args: { employee_id: EMP } }, d)
    expect(d.report.mock.calls).toEqual([
      ['c1', { done: true, ok: true, op: 'hello', result: { device_id: 'alarm-0123456789abcdef', vein_connected: true } }],
      ['c1', { done: true, ok: true, op: 'vein_prepare', result: { module_id: 10 } }],
    ])
    expect(prep.prepare).toHaveBeenCalledWith(d.port, EMP, 'manager-device')
  })

  it('開発用の端末でも端末設定がオフなら、自分宛ての命令は実行せず not_accepted で断る', async () => {
    const d = deps()
    await respondToKioskCommand(frame('alarm-0123456789abcdef'), d)
    expect(d.report).toHaveBeenCalledWith('c1', { done: true, ok: false, op: 'hello', error: 'not_accepted', app_version: 'dev' })
  })

  it('オフ・他の端末宛て・形が外れた命令・token が無いときは答えない', async () => {
    const d = deps()
    await respondToKioskCommand(frame('*'), d)
    writeKioskRemoteEnabled(true)
    await respondToKioskCommand(frame('alarm-ffffffffffffffff'), d)
    await respondToKioskCommand({ type: 'kiosk_command' }, d)
    await respondToKioskCommand(frame('*'), deps({ jwt: vi.fn(async () => null), report: d.report }))
    await respondToKioskCommand(frame('*'), deps({ jwt: vi.fn(async () => { throw new Error('no key') }), report: d.report }))
    expect(d.report).not.toHaveBeenCalled()
  })

  it('★ 開発用の鍵でない端末 (本番) は、設定がオンでも答えない', async () => {
    writeKioskRemoteEnabled(true)
    const d = deps()
    for (const payload of [{ sub: 'alarm:0123456789abcdef' }, { sub: 'alarm:0123456789abcdef', dev_device: false }]) {
      await respondToKioskCommand(frame('*'), deps({ jwt: vi.fn(async () => jwt(payload)), report: d.report }))
    }
    expect(d.report).not.toHaveBeenCalled()
    await respondToKioskCommand(frame('*'), d)
    expect(d.report).toHaveBeenCalledTimes(1)
  })

  it('ファームの更新の口を runKioskCommand へ渡す', async () => {
    writeKioskRemoteEnabled(true)
    const firmwareUpdate = vi.fn(async () => 'up_to_date')
    const d = deps({ firmwareUpdate })
    await respondToKioskCommand(frame('*', 'firmware_update'), d)
    expect(d.report).toHaveBeenLastCalledWith('c1', { done: true, ok: true, op: 'firmware_update', result: { outcome: 'up_to_date' } })
  })

  it('ログを上げる口を runKioskCommand へ渡す', async () => {
    writeKioskRemoteEnabled(true)
    const logUpload = vi.fn(async () => true)
    const d = deps({ logUpload })
    await respondToKioskCommand(frame('*', 'log_upload'), d)
    expect(d.report).toHaveBeenLastCalledWith('c1', { done: true, ok: true, op: 'log_upload', result: { uploaded: true } })
  })

  it('★ 実行してから返事を送り終えるまで、新しい版への載せ替えを止める (Refs ippoan/alc-app#813)', async () => {
    resetReloadContext()
    writeKioskRemoteEnabled(true)
    const seen: number[] = []
    const d = deps({ report: vi.fn(async () => { seen.push(readReloadContext().blocked) }) })
    await respondToKioskCommand(frame('*'), d)
    expect(seen).toEqual([1])
    expect(readReloadContext().blocked).toBe(0)
    // 返事に失敗しても下ろす
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await respondToKioskCommand(frame('*'), deps({ report: vi.fn(async () => { throw new Error('net') }) }))
    expect(readReloadContext().blocked).toBe(0)
    warn.mockRestore()
  })

  it('受信・見送り・実行・返事を [kiosk-remote] で 1 行ずつ残す (記録の中身は載せない)', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const logged = () => log.mock.calls.map(c => String(c[0]))
    // 端末設定がオフ
    await respondToKioskCommand(frame('*'), deps())
    expect(logged()).toEqual([
      '[kiosk-remote] 受信 id=c1 op=hello to=* busy=false',
      '[kiosk-remote] 見送り id=c1 端末設定がオフ',
    ])
    writeKioskRemoteEnabled(true)
    log.mockClear()
    await respondToKioskCommand(frame('*'), deps({ jwt: vi.fn(async () => jwt({ sub: 'alarm:0123456789abcdef' })) }))
    expect(logged()).toContain('[kiosk-remote] 見送り id=c1 開発用の鍵でない')
    log.mockClear()
    await respondToKioskCommand(frame('*', 'vein_study_check'), deps({ jwt: vi.fn(async () => null) }))
    expect(logged()).toContain('[kiosk-remote] 見送り id=c1 端末の token が無い')
    log.mockClear()
    await respondToKioskCommand(frame('alarm-ffffffffffffffff'), deps())
    expect(logged()).toContain('[kiosk-remote] 宛先 id=c1 self=alarm-0123456789abcdef mine=false')
    log.mockClear()
    await respondToKioskCommand(frame('*'), deps())
    expect(logged()).toEqual([
      '[kiosk-remote] 受信 id=c1 op=hello to=* busy=false',
      '[kiosk-remote] 宛先 id=c1 self=alarm-0123456789abcdef mine=true',
      '[kiosk-remote] 実行開始 id=c1 op=hello',
      '[kiosk-remote] 実行終了 id=c1 op=hello ok=true',
      '[kiosk-remote] 返事 id=c1 op=hello sent=true',
    ])
    log.mockClear()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await respondToKioskCommand(frame('*', 'nope'), deps({ report: vi.fn(async () => { throw new Error('net') }) }))
    expect(logged()).toContain('[kiosk-remote] 実行終了 id=c1 op=nope ok=false error=知らない op です: nope')
    expect(logged()).toContain('[kiosk-remote] 返事 id=c1 op=nope sent=false')
    warn.mockRestore()
    log.mockRestore()
  })

  it('実行終了のログに結果の error (device_busy 等) を添える', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    await runKioskCommand(cmd('vein_study_check', { id: 12 }), { port: makePort().port, deviceId: 'k', progress: vi.fn(), isBusy: () => true })
    expect(log.mock.calls.map(c => String(c[0]))).toContain('[kiosk-remote] 実行終了 id=c1 op=vein_study_check ok=true error=device_busy')
    log.mockRestore()
  })

  it('返事の失敗は握る', async () => {
    writeKioskRemoteEnabled(true)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(respondToKioskCommand(frame('*'), deps({ report: vi.fn(async () => { throw new Error('net') }) }))).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalled()
  })

  describe('★ legacy_alc_read (旧アルコール検知機の記録。Refs ippoan/alc-app#1114)', () => {
    const OWN = 'alarm-0123456789abcdef'
    const PROD = jwt({ sub: 'alarm:0123456789abcdef' })
    const read = (to = '*') => ({ ...frame(to, 'legacy_alc_read'), args: { dir: 'Z:\\evil' } })
    const seat = (over: Partial<Parameters<typeof respondToKioskCommand>[1]> = {}) =>
      deps({ jwt: vi.fn(async () => PROD), legacyAlcDirs: () => ['', 'X:\\sample'] as const, ...over })
    beforeEach(() => {
      writeKioskRemoteEnabled(false)
      answerLegacyAlcRead.mockReset().mockResolvedValue({ done: true, ok: false, reason: '読めません' })
    })

    it('★ 本番の鍵・端末設定オフ・* 宛てでも、先に「読み始めた」を知らせてから答える。読むのは保存したフォルダ (args は見ない)', async () => {
      for (const to of ['*', OWN]) {
        answerLegacyAlcRead.mockClear()
        const d = seat()
        await respondToKioskCommand(read(to), d)
        expect(answerLegacyAlcRead.mock.calls).toEqual([[['', 'X:\\sample'], 'relay']])
        expect(d.report.mock.calls).toEqual([
          ['c1', { done: false, op: 'legacy_alc_read' }],
          ['c1', { op: 'legacy_alc_read', done: true, ok: false, reason: '読めません' }],
        ])
      }
    })

    it('★ この画面が出した依頼には答えない (自分の記録は直接読むので、二重に読まない)', async () => {
      isOwnLegacyAlcRequest.mockResolvedValueOnce(true)
      const d = seat()
      await respondToKioskCommand(read(), d)
      expect(isOwnLegacyAlcRequest).toHaveBeenLastCalledWith('c1')
      expect(answerLegacyAlcRead).not.toHaveBeenCalled()
      expect(d.report).not.toHaveBeenCalled()
    })

    it('「読み始めた」が送れなくても答える', async () => {
      const report = vi.fn(async () => {}).mockRejectedValueOnce(new Error('net'))
      await respondToKioskCommand(read(), seat({ report }))
      expect(report).toHaveBeenCalledTimes(2)
    })

    it('★ キオスク・フォルダ未設定の席・ほかの端末宛ては黙って捨てる (遠隔操作がオンの開発用の端末でも)', async () => {
      writeKioskRemoteEnabled(true)
      const report = vi.fn(async () => {})
      await respondToKioskCommand(read(), deps({ report }))
      await respondToKioskCommand(read(OWN), deps({ report }))
      await respondToKioskCommand(read(), seat({ report, legacyAlcDirs: () => ['', ''] as const }))
      await respondToKioskCommand(read('alarm-ffffffffffffffff'), seat({ report }))
      expect(report).not.toHaveBeenCalled()
      expect(answerLegacyAlcRead).not.toHaveBeenCalled()
    })
  })

  describe('★ print_doc (管理者の「拠点 PC で刷る」) は本番の端末でも端末設定がオフでも受ける (Refs ippoan/alc-app#1191)', () => {
    const PROD_JWT = jwt({ sub: 'alarm:0123456789abcdef' })
    const OWN = 'alarm-0123456789abcdef'
    const print = (deviceId: string, args: Record<string, unknown> = { unko_no: '123', kind: 'etc', label: '佐賀100あ1' }) =>
      ({ ...frame(deviceId, 'print_doc'), args })

    beforeEach(() => printSend.attempt.mockReset())

    it('★ 自分のプリンターの設定で刷り、宛先を返す (画面は問わない・確認しない)。theearth の 22 桁の運行NO も受ける', async () => {
      printSend.attempt.mockResolvedValueOnce({ target: '192.168.1.20:631', outcome: { ok: true } })
      const d = deps({ jwt: vi.fn(async () => PROD_JWT) })
      await respondToKioskCommand(print(OWN, { unko_no: '2612131033340000000264', kind: 'etc', label: '佐賀100あ1' }), d)
      expect(printSend.attempt).toHaveBeenCalledWith(api.printer, { unko_no: '2612131033340000000264', registration_number: null, vehicle_name: '佐賀100あ1' }, 'etc')
      expect(d.report).toHaveBeenCalledWith('c1', { done: true, ok: true, op: 'print_doc', target: '192.168.1.20:631' })
    })

    it('★ 拡張が送った形式があれば返事に format を添える', async () => {
      printSend.attempt.mockResolvedValueOnce({ target: '192.168.1.20:631', outcome: { ok: true, format: 'application/pdf' } })
      const d = deps({ jwt: vi.fn(async () => PROD_JWT) })
      await respondToKioskCommand(print(OWN), d)
      expect(d.report).toHaveBeenCalledWith('c1', { done: true, ok: true, op: 'print_doc', target: '192.168.1.20:631', format: 'application/pdf' })
    })

    it('★ 失敗は段・宛先・理由をそのまま返す。label が無ければ運行の番号を文書名に', async () => {
      printSend.attempt.mockResolvedValueOnce({ target: '192.168.1.20:631', outcome: { ok: false, stage: 'printer', reason: 'Connection refused' } })
      const d = deps({ jwt: vi.fn(async () => PROD_JWT) })
      await respondToKioskCommand(print(OWN, { unko_no: '9', kind: 'daily' }), d)
      expect(printSend.attempt.mock.calls[0]![1]).toMatchObject({ vehicle_name: '運行 9' })
      expect(d.report).toHaveBeenCalledWith('c1', {
        done: true, ok: false, op: 'print_doc', target: '192.168.1.20:631', stage: 'printer', reason: 'Connection refused',
      })
    })

    it('args の形が違えば刷らずに bad_args。全端末宛て (*)・他の端末宛ては黙って捨てる', async () => {
      const d = deps({ jwt: vi.fn(async () => PROD_JWT) })
      for (const args of [{ unko_no: '12a', kind: 'etc' }, { unko_no: 12, kind: 'etc' }, { unko_no: '9'.repeat(33), kind: 'etc' }, { unko_no: '1', kind: 'x' }, { unko_no: '1', kind: 'etc', label: 3 }, { unko_no: '1', kind: 'etc', label: 'x'.repeat(41) }]) {
        await respondToKioskCommand(print(OWN, args), d)
      }
      expect(d.report.mock.calls.map(c => c[1])).toEqual(Array(6).fill({ done: true, ok: false, op: 'print_doc', error: 'bad_args' }))
      await respondToKioskCommand(print('*'), d)
      await respondToKioskCommand(print('alarm-ffffffffffffffff'), d)
      expect(d.report).toHaveBeenCalledTimes(6)
      expect(printSend.attempt).not.toHaveBeenCalled()
    })
  })

  describe('★ printer_info (管理者の「機種を調べる」) は本番の端末でも端末設定がオフでも受ける (Refs ippoan/alc-app#1191)', () => {
    const PROD_JWT = jwt({ sub: 'alarm:0123456789abcdef' })
    const OWN = 'alarm-0123456789abcdef'
    const P = '192.168.1.20:631'
    const info = (deviceId: string) => frame(deviceId, 'printer_info')
    const run = async (reply: unknown) => {
      ext.ask.mockResolvedValueOnce(reply)
      const d = deps({ jwt: vi.fn(async () => PROD_JWT) })
      await respondToKioskCommand(info(OWN), d)
      return (d.report.mock.calls as unknown as [string, unknown][])[0]![1]
    }

    beforeEach(() => {
      ext.ask.mockReset()
      api.printer.mockReset()
      api.printer.mockResolvedValue({ printer: P, sides: 'one-sided', fit: true, auto: false, protocol: 'ipp' })
    })

    it('★ 端末の保存済みのプリンターを拡張に聞き、機種名と形式を返す (宛先は命令から運ばない)', async () => {
      expect(KIOSK_PRINTER_INFO_OP).toBe('printer_info')
      expect(await run({ kind: 'reply', reply: { ok: true, model: 'iR-ADV C3530', formats: ['application/pdf', 3] } }))
        .toEqual({ done: true, ok: true, op: 'printer_info', target: P, model: 'iR-ADV C3530', formats: ['application/pdf'] })
      expect(ext.ask).toHaveBeenCalledWith({ type: 'printer_info', printer: P }, PRINTER_INFO_TIMEOUT_MS)
      // 名乗らないプリンター・形式の欄が無い返事は null と空
      expect(await run({ kind: 'reply', reply: { ok: true, model: '' } }))
        .toEqual({ done: true, ok: true, op: 'printer_info', target: P, model: null, formats: [] })
    })

    it('★ 拡張が無い・時間切れ・古い拡張・拡張の失敗は段と理由で返す', async () => {
      expect(await run({ kind: 'absent' })).toEqual({ done: true, ok: false, op: 'printer_info', target: P, stage: 'extension', reason: '拠点カメラ拡張が見つかりません (absent)' })
      expect(await run({ kind: 'timeout' })).toMatchObject({ ok: false, stage: 'extension', reason: '20 秒待っても返事がありません (timeout)' })
      expect(await run({ kind: 'reply', reply: { error: 'unknown' } })).toMatchObject({ ok: false, stage: 'extension', reason: '拠点カメラ拡張を更新してください (unknown)' })
      expect(await run({ kind: 'reply', reply: { ok: false, error: 'Connection refused' } })).toMatchObject({ ok: false, target: P, stage: 'printer', reason: 'Connection refused' })
    })

    it('★ プリンターが未設定・設定が読めないときは拡張に聞かない', async () => {
      api.printer.mockResolvedValueOnce({ printer: null })
      expect(await run(undefined)).toEqual({ done: true, ok: false, op: 'printer_info', target: null, stage: 'setting', reason: 'この端末のプリンターが未設定です' })
      api.printer.mockRejectedValueOnce(new Error('端末の登録が必要です'))
      expect(await run(undefined)).toMatchObject({ ok: false, stage: 'setting', reason: '端末の登録が必要です' })
      expect(ext.ask).not.toHaveBeenCalled()
    })

    it('全端末宛て (*)・他の端末宛ては黙って捨てる', async () => {
      const d = deps({ jwt: vi.fn(async () => PROD_JWT) })
      await respondToKioskCommand(info('*'), d)
      await respondToKioskCommand(info('alarm-ffffffffffffffff'), d)
      expect(d.report).not.toHaveBeenCalled()
      expect(ext.ask).not.toHaveBeenCalled()
    })
  })

  describe('★ page_update (管理者の「画面を更新」) は本番の端末でも受ける (Refs ippoan/alc-app#813)', () => {
    const PROD_JWT = jwt({ sub: 'alarm:0123456789abcdef' })
    const OWN = 'alarm-0123456789abcdef'
    const pageUpdate = (deviceId: string) => frame(deviceId, 'page_update')

    beforeEach(() => resetReloadContext())

    it('★ 入れ替えられるなら from_version の返事を送り終えてから 1 回だけ入れ替える', async () => {
      const order: string[] = []
      const gate = vi.fn((dry: boolean): AppUpdateApplyNowResult => {
        order.push(dry ? 'dry' : 'apply')
        return dry ? 'ready' : 'applied'
      })
      const d = deps({ jwt: vi.fn(async () => PROD_JWT), pageUpdate: gate, report: vi.fn(async () => { order.push('report') }) })
      await respondToKioskCommand(pageUpdate(OWN), d)
      expect(order).toEqual(['dry', 'report', 'apply'])
      expect(d.report).toHaveBeenCalledWith('c1', { done: true, ok: true, op: 'page_update', result: { from_version: 'dev' } })
    })

    it('★ 判定は載せ替えの止め (holdReloadWhile) の外で行う (自分の止めを数えない)', async () => {
      const seen: number[] = []
      const gate = vi.fn((_dry: boolean): AppUpdateApplyNowResult => {
        seen.push(readReloadContext().blocked)
        return 'ready'
      })
      await respondToKioskCommand(pageUpdate(OWN), deps({ jwt: vi.fn(async () => PROD_JWT), pageUpdate: gate }))
      expect(seen).toEqual([0, 0])
    })

    it('新しい版が waiting でなければ no_update、使用中なら device_busy で断り、入れ替えない', async () => {
      for (const [verdict, error] of [['no_update', 'no_update'], ['not_safe', 'device_busy'], ['unsupported_screen', 'wrong_screen']] as const) {
        const gate = vi.fn((_dry: boolean): AppUpdateApplyNowResult => verdict)
        const d = deps({ jwt: vi.fn(async () => PROD_JWT), pageUpdate: gate })
        await respondToKioskCommand(pageUpdate(OWN), d)
        expect(d.report).toHaveBeenCalledWith('c1', { done: true, ok: false, op: 'page_update', error, app_version: 'dev' })
        // 新しい版が無いときだけ、その場で見に行って判定し直す
        expect(gate.mock.calls).toEqual(verdict === 'no_update' ? [[true], [true]] : [[true]])
        expect(d.checkUpdate).toHaveBeenCalledTimes(verdict === 'no_update' ? 1 : 0)
      }
    })

    it('★ 新しい版がまだ無ければ、定期の確認を待たずにその場で見に行き (その間は入れ替えを止める)、見つかれば入れ替える', async () => {
      const order: string[] = []
      let waiting = false
      const gate = vi.fn((dry: boolean): AppUpdateApplyNowResult => {
        order.push(dry ? 'dry' : 'apply')
        return !waiting ? 'no_update' : dry ? 'ready' : 'applied'
      })
      const checkUpdate = vi.fn(async () => {
        order.push(`check blocked=${readReloadContext().blocked}`)
        waiting = true
        return true
      })
      const d = deps({ jwt: vi.fn(async () => PROD_JWT), pageUpdate: gate, checkUpdate, report: vi.fn(async () => { order.push('report') }) })
      await respondToKioskCommand(pageUpdate(OWN), d)
      expect(order).toEqual(['dry', 'check blocked=1', 'dry', 'report', 'apply'])
      expect(d.report).toHaveBeenCalledWith('c1', { done: true, ok: true, op: 'page_update', result: { from_version: 'dev' } })
    })

    it('全端末宛て (*)・他の端末宛ては受けない', async () => {
      const d = deps({ jwt: vi.fn(async () => PROD_JWT) })
      await respondToKioskCommand(pageUpdate('*'), d)
      await respondToKioskCommand(pageUpdate('alarm-ffffffffffffffff'), d)
      expect(d.report).not.toHaveBeenCalled()
      expect(d.pageUpdate).not.toHaveBeenCalled()
    })
  })

  describe('★ page_reload (管理者の「強制で開き直す」) は本番の端末でも受ける', () => {
    const PROD_JWT = jwt({ sub: 'alarm:0123456789abcdef' })
    const OWN = 'alarm-0123456789abcdef'
    beforeEach(() => resetReloadContext())

    it('★ 入力途中でも、返事を送り終えてから 1 回だけ開き直す (新しい版の有無は見ない)', async () => {
      const scope = effectScope()
      scope.run(() => useKioskScreen().declareReloadBlocked(() => true))
      const order: string[] = []
      const d = deps({ jwt: vi.fn(async () => PROD_JWT), report: vi.fn(async () => { order.push('report') }), reload: vi.fn(() => { order.push('reload') }) })
      await respondToKioskCommand(frame(OWN, 'page_reload'), d)
      scope.stop()
      expect(order).toEqual(['report', 'reload'])
      expect(d.report).toHaveBeenCalledWith('c1', { done: true, ok: true, op: 'page_reload', result: { from_version: 'dev' } })
      expect(d.pageUpdate).not.toHaveBeenCalled()
    })

    it('★ 点呼・通話などの使用中は device_busy で断り、開き直さない。* 宛て・ほかの端末宛ては受けない', async () => {
      const scope = effectScope()
      scope.run(() => useKioskScreen().declareDeviceBusy(() => true))
      const d = deps({ jwt: vi.fn(async () => PROD_JWT) })
      await respondToKioskCommand(frame('*', 'page_reload'), d)
      await respondToKioskCommand(frame('alarm-ffffffffffffffff', 'page_reload'), d)
      expect(d.report).not.toHaveBeenCalled()
      await respondToKioskCommand(frame(OWN, 'page_reload'), d)
      scope.stop()
      expect(d.report).toHaveBeenCalledWith('c1', { done: true, ok: false, op: 'page_reload', error: 'device_busy' })
      expect(d.reload).not.toHaveBeenCalled()
    })
  })

  describe('★ seat_manager_logout (管理者の「相手の運行管理者をログアウト」) は本番の席でも受ける', () => {
    const PROD_JWT = jwt({ sub: 'alarm:0123456789abcdef' })
    const OWN = 'alarm-0123456789abcdef'
    const KEY = 'alc_it_tenko_manager_id'
    const logout = (deviceId: string) => frame(deviceId, 'seat_manager_logout')

    it('自分宛てなら登録を消して cleared を返す。登録が無ければ cleared: false', async () => {
      localStorage.setItem(KEY, EMP)
      const d = deps({ jwt: vi.fn(async () => PROD_JWT) })
      await respondToKioskCommand(logout(OWN), d)
      expect(localStorage.getItem(KEY)).toBeNull()
      expect(d.report).toHaveBeenLastCalledWith('c1', { done: true, ok: true, op: 'seat_manager_logout', result: { cleared: true } })
      await respondToKioskCommand(logout(OWN), d)
      expect(d.report).toHaveBeenLastCalledWith('c1', { done: true, ok: true, op: 'seat_manager_logout', result: { cleared: false } })
    })

    it('seat_manager_info: 登録されている社員の id (未登録は null) と拡張の版 (無ければ null) を返す。登録は変えない', async () => {
      const d = deps({ jwt: vi.fn(async () => PROD_JWT) })
      await respondToKioskCommand(frame(OWN, 'seat_manager_info'), d)
      expect(d.report).toHaveBeenLastCalledWith('c1', { done: true, ok: true, op: 'seat_manager_info', result: { employee_id: null, extension_version: null } })
      localStorage.setItem(KEY, EMP)
      ext.version.mockResolvedValueOnce('0.5.33')
      await respondToKioskCommand(frame(OWN, 'seat_manager_info'), d)
      expect(d.report).toHaveBeenLastCalledWith('c1', { done: true, ok: true, op: 'seat_manager_info', result: { employee_id: EMP, extension_version: '0.5.33' } })
      expect(localStorage.getItem(KEY)).toBe(EMP)
    })

    it('受け画面が使用中なら device_busy で断り、全端末宛て (*)・ほかの席宛ては受けない', async () => {
      localStorage.setItem(KEY, EMP)
      const d = deps({ jwt: vi.fn(async () => PROD_JWT) })
      await respondToKioskCommand(logout('*'), d)
      await respondToKioskCommand(logout('alarm-ffffffffffffffff'), d)
      expect(d.report).not.toHaveBeenCalled()
      const off = registerSeatManagerScreen({ busy: () => true, clear: vi.fn() })
      await respondToKioskCommand(logout(OWN), d)
      off()
      expect(d.report).toHaveBeenCalledWith('c1', { done: true, ok: false, op: 'seat_manager_logout', error: 'device_busy' })
      expect(localStorage.getItem(KEY)).toBe(EMP)
      localStorage.removeItem(KEY)
    })
  })

  describe('★ windows_log (管理者の「Windows のログを取る」) は本番の端末でも端末設定がオフでも受ける (Refs ippoan/alc-app#1324)', () => {
    const PROD_JWT = jwt({ sub: 'alarm:0123456789abcdef' })
    const OWN = 'alarm-0123456789abcdef'
    const args = { from_ms: 1, to_ms: 2 }
    const log = (deviceId: string) => ({ ...frame(deviceId, 'windows_log'), args })

    beforeEach(() => {
      resetReloadContext()
      winLog.run.mockReset()
    })

    it('★ 自分宛てなら実行して結果をそのまま返す。返事まで画面の載せ替えを止める', async () => {
      const reply = { done: true, ok: true, result: { count: 3, truncated: false } }
      let blocked = 0
      winLog.run.mockImplementationOnce(async () => {
        blocked = readReloadContext().blocked
        return reply
      })
      const d = deps({ jwt: vi.fn(async () => PROD_JWT) })
      await respondToKioskCommand(log(OWN), d)
      expect(winLog.run).toHaveBeenCalledWith({ id: 'c1', device_id: OWN, op: 'windows_log', args })
      expect(d.report).toHaveBeenCalledWith('c1', reply)
      expect(blocked).toBe(1)
    })

    it('全端末宛て (*)・他の端末宛ては黙って捨てる', async () => {
      const d = deps({ jwt: vi.fn(async () => PROD_JWT) })
      await respondToKioskCommand(log('*'), d)
      await respondToKioskCommand(log('alarm-ffffffffffffffff'), d)
      expect(d.report).not.toHaveBeenCalled()
      expect(winLog.run).not.toHaveBeenCalled()
    })
  })

  describe('★ extension_update (管理者の「拡張を更新」) は本番の端末でも端末設定がオフでも受ける (Refs ippoan/alc-app#1324)', () => {
    const PROD_JWT = jwt({ sub: 'alarm:0123456789abcdef' })
    const OWN = 'alarm-0123456789abcdef'
    beforeEach(() => {
      resetReloadContext()
      ext.update.mockReset()
    })

    it('★ 使用中でも受け、始めたら started: true、始められなければその理由を返す', async () => {
      const scope = effectScope()
      scope.run(() => useKioskScreen().declareDeviceBusy(() => true))
      const d = deps({ jwt: vi.fn(async () => PROD_JWT) })
      ext.update.mockResolvedValueOnce('started')
      await respondToKioskCommand(frame(OWN, 'extension_update'), d)
      scope.stop()
      expect(d.report).toHaveBeenLastCalledWith('c1', { done: true, ok: true, op: 'extension_update', result: { started: true } })
      for (const error of ['not_started', 'failed', 'absent', 'timeout']) {
        ext.update.mockResolvedValueOnce(error)
        await respondToKioskCommand(frame(OWN, 'extension_update'), d)
        expect(d.report).toHaveBeenLastCalledWith('c1', { done: true, ok: false, op: 'extension_update', error })
      }
    })

    it('全端末宛て (*)・他の端末宛ては黙って捨てる', async () => {
      const d = deps({ jwt: vi.fn(async () => PROD_JWT) })
      await respondToKioskCommand(frame('*', 'extension_update'), d)
      await respondToKioskCommand(frame('alarm-ffffffffffffffff', 'extension_update'), d)
      expect(d.report).not.toHaveBeenCalled()
      expect(ext.update).not.toHaveBeenCalled()
    })
  })

  describe('★ vein_study_check は本番の端末でも受ける (Refs ippoan/alc-app#813)', () => {
    const PROD_JWT = jwt({ sub: 'alarm:0123456789abcdef' })
    const OWN = 'alarm-0123456789abcdef'
    const owner = { employeeId: EMP, moduleId: 12, updatedAt: 'v1', approved: true }
    const study = (deviceId: string) => ({ ...frame(deviceId, 'vein_study_check'), args: { id: 12 } })

    beforeEach(() => {
      resetReloadContext()
      db.load.mockResolvedValue([owner])
      prep.study.mockResolvedValue({ kind: 'ok', study: new Uint8Array([1]) })
      api.check.mockResolvedValue({ learned: 1, entries: [{ index: 0, owner_pass: true, others: [] }] })
    })

    it('端末設定がオフ・開発用の鍵でなくても、自分宛てなら答える', async () => {
      const d = deps({ jwt: vi.fn(async () => PROD_JWT) })
      await respondToKioskCommand(study(OWN), d)
      expect(d.report).toHaveBeenCalledWith('c1', {
        done: true, ok: true, op: 'vein_study_check',
        result: { id: 12, employee_id: EMP, learned: 1, entries: [{ index: 0, owner_pass: true, others: [] }] },
      })
    })

    it('全端末宛て (*)・他の端末宛て・token が無いときは答えない', async () => {
      const d = deps({ jwt: vi.fn(async () => PROD_JWT) })
      await respondToKioskCommand(study('*'), d)
      await respondToKioskCommand(study('alarm-ffffffffffffffff'), d)
      await respondToKioskCommand(study(OWN), deps({ jwt: vi.fn(async () => null), report: d.report }))
      // 開発用の端末でも、オンでも、* は受けない
      writeKioskRemoteEnabled(true)
      await respondToKioskCommand(study('*'), deps({ report: d.report }))
      expect(d.report).not.toHaveBeenCalled()
    })

    it('★ log_upload は、本番の端末でも自分宛てなら上げる。全端末宛て・他の端末宛ては上げない', async () => {
      const logUpload = vi.fn(async () => true)
      const d = deps({ jwt: vi.fn(async () => PROD_JWT), logUpload })
      await respondToKioskCommand(frame('*', 'log_upload'), d)
      await respondToKioskCommand(frame('alarm-ffffffffffffffff', 'log_upload'), d)
      expect(logUpload).not.toHaveBeenCalled()
      expect(d.report).not.toHaveBeenCalled()
      await respondToKioskCommand(frame(OWN, 'log_upload'), d)
      expect(logUpload).toHaveBeenCalledExactlyOnceWith('on_demand')
      expect(d.report).toHaveBeenCalledExactlyOnceWith('c1', { done: true, ok: true, op: 'log_upload', result: { uploaded: true } })
    })

    it('★ ほかの op・知らない op は本番の端末では実行せず、自分宛てなら not_accepted と画面の版で断る', async () => {
      const d = deps({ jwt: vi.fn(async () => PROD_JWT) })
      const ops = ['hello', 'vein_clear', 'vein_prepare', 'serial', 'vein_future_op']
      for (const op of ops) {
        await respondToKioskCommand({ ...frame(OWN, op), args: { id: 12 } }, d)
      }
      writeKioskRemoteEnabled(true)
      await respondToKioskCommand(frame(OWN), d)
      expect(d.report.mock.calls).toEqual([...ops, 'hello'].map(op => (
        ['c1', { done: true, ok: false, op, error: 'not_accepted', app_version: 'dev' }]
      )))
      expect(prep.prepare).not.toHaveBeenCalled()
      expect(d.port.syncClear).not.toHaveBeenCalled()
      expect(d.port.request).not.toHaveBeenCalled()
    })

    it('断るときも見送りと返事のログを残し、返事を送り終えるまで載せ替えを止める', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      const seen: number[] = []
      const d = deps({ jwt: vi.fn(async () => PROD_JWT), report: vi.fn(async () => { seen.push(readReloadContext().blocked) }) })
      await respondToKioskCommand(frame(OWN), d)
      expect(seen).toEqual([1])
      expect(readReloadContext().blocked).toBe(0)
      expect(log.mock.calls.map(c => String(c[0]))).toEqual([
        '[kiosk-remote] 受信 id=c1 op=hello to=alarm-0123456789abcdef busy=false',
        '[kiosk-remote] 見送り id=c1 端末設定がオフ',
        '[kiosk-remote] 返事 id=c1 op=hello sent=true',
      ])
      log.mockRestore()
    })

    it('全端末宛て (*)・他の端末宛ての受けない命令は今までどおり黙って捨てる', async () => {
      const d = deps({ jwt: vi.fn(async () => PROD_JWT) })
      writeKioskRemoteEnabled(true)
      await respondToKioskCommand(frame('*'), d)
      await respondToKioskCommand(frame('*', 'vein_future_op'), d)
      await respondToKioskCommand(frame('alarm-ffffffffffffffff'), d)
      expect(d.report).not.toHaveBeenCalled()
    })

    it('★ vein_relearn_reset も本番の端末・設定オフで自分宛てなら答える (* と他の端末宛ては答えない)', async () => {
      prep.relearn.mockResolvedValue({ rewritten: true, employeeId: EMP })
      const d = deps({ jwt: vi.fn(async () => PROD_JWT) })
      const reset = (deviceId: string) => ({ ...frame(deviceId, 'vein_relearn_reset'), args: { id: 12 } })
      await respondToKioskCommand(reset('*'), d)
      await respondToKioskCommand(reset('alarm-ffffffffffffffff'), d)
      expect(d.report).not.toHaveBeenCalled()
      await respondToKioskCommand(reset(OWN), d)
      expect(d.report).toHaveBeenCalledWith('c1', { done: true, ok: true, op: 'vein_relearn_reset', result: { id: 12, employee_id: EMP, rewritten: true } })
      expect(prep.relearn).toHaveBeenCalledWith(d.port, 12, 'manager-device')
    })

    it('★ vein_study_prune も本番の端末・設定オフで自分宛てなら答える (* は答えない)', async () => {
      db.load.mockResolvedValue([{ employeeId: EMP, moduleId: 12, updatedAt: 'v1', approved: true }])
      prep.prune.mockResolvedValue({ kind: 'clean', learned: 2 })
      const d = deps({ jwt: vi.fn(async () => PROD_JWT) })
      const prune = (deviceId: string) => ({ ...frame(deviceId, 'vein_study_prune'), args: { id: 12 } })
      await respondToKioskCommand(prune('*'), d)
      expect(d.report).not.toHaveBeenCalled()
      await respondToKioskCommand(prune(OWN), d)
      expect(d.report).toHaveBeenCalledWith('c1', { done: true, ok: true, op: 'vein_study_prune', result: { id: 12, employee_id: EMP, kind: 'clean', learned: 2 } })
    })

    it('機体が使用中 (画面が申告中) なら device_busy を返し、読まない', async () => {
      const busy = ref(true)
      const scope = effectScope()
      scope.run(() => useKioskScreen().declareDeviceBusy(busy))
      const d = deps({ jwt: vi.fn(async () => PROD_JWT) })
      await respondToKioskCommand(study(OWN), d)
      expect(d.report).toHaveBeenLastCalledWith('c1', { done: true, ok: true, op: 'vein_study_check', result: { id: 12, error: 'device_busy' } })
      expect(prep.study).not.toHaveBeenCalled()
      busy.value = false
      await respondToKioskCommand(study(OWN), d)
      expect(prep.study).toHaveBeenCalledTimes(1)
      scope.stop()
    })
  })
})
