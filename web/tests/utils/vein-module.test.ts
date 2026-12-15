import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ref } from 'vue'
import type { ApiEmployee } from '~/types'
import type { VeinModuleEntry } from '~/utils/vein-db'

// 照合を端末のモジュールに任せる経路 (M-b、Refs ippoan/alc-app#436)。
// モジュールの ID (10〜100) ↔ 乗務員の対応表で引き、承認済みだけを本人確認にする。
// 従業員はすべて合成値

const api = vi.hoisted(() => ({
  getEmployeeById: vi.fn(),
  getEmployees: vi.fn(),
  getVeinModuleTemplate: vi.fn(),
  getVeinModuleTemplateOrExclusion: vi.fn(),
  getVeinModuleTemplates: vi.fn(),
  getPendingVeinModuleTemplates: vi.fn(),
  rotateVeinModuleDeviceRecord: vi.fn(),
  checkVeinModuleStudy: vi.fn(),
  getVeinAuthLogEnabled: vi.fn(),
  postVeinAuthShot: vi.fn(),
  postVeinVerifyShot: vi.fn(),
  postVeinMatchEvent: vi.fn(async () => {}),
  postVeinDeviceSyncReport: vi.fn(async () => {}),
  uploadFacePhoto: vi.fn(),
}))
vi.mock('~/utils/api', () => api)

// 照合のときの写真 (Refs yhonda-ohishi-alc/alc-app#676)。既定のカメラは開かない (既定は撮れない = null)
const snap = vi.hoisted(() => ({ captureCameraPhoto: vi.fn(async (): Promise<Blob | null> => null) }))
vi.mock('~/utils/camera-snapshot', () => snap)

const db = vi.hoisted(() => ({
  loadVeinModuleEntries: vi.fn(),
  putVeinModuleEntry: vi.fn(),
  deleteVeinModuleEntry: vi.fn(),
}))
vi.mock('~/utils/vein-db', () => db)

let mod: typeof import('~/utils/vein-module')

const EMP = { id: 'emp-1', name: '試験 一郎' } as ApiEmployee

function entry(employeeId: string, moduleId: number, overrides: Partial<VeinModuleEntry> = {}): VeinModuleEntry {
  return { employeeId, moduleId, updatedAt: 'v1', approved: true, ...overrides }
}

function port(connected = true) {
  return {
    isConnected: ref(connected),
    syncWrite: vi.fn(async () => {}),
    syncClear: vi.fn(async () => {}),
  }
}

beforeEach(async () => {
  localStorage.clear()
  // 枠の世代は sessionStorage に持つ (読み込み直しで戻る) ので、前の試験の世代を持ち越さない
  sessionStorage.clear()
  vi.clearAllMocks()
  vi.resetModules()
  mod = await import('~/utils/vein-module')
  db.loadVeinModuleEntries.mockResolvedValue([])
  db.putVeinModuleEntry.mockResolvedValue(undefined)
  db.deleteVeinModuleEntry.mockResolvedValue(undefined)
  // 1 人の記録は既定で除外なし。中身は getVeinModuleTemplate の差し替えで決める (除外の試験だけ上書き)
  api.getVeinModuleTemplateOrExclusion.mockReset().mockImplementation(async (...a: unknown[]) =>
    ({ template: await api.getVeinModuleTemplate(...a), excluded: false }))
  // 承認待ちは既定で誰もいない (native の人を消すかの確認に使う)
  api.getPendingVeinModuleTemplates.mockReset().mockResolvedValue([])
  // サーバーの 1:1 は既定で外れ (前の試験の実装を持ち越さない)
  api.postVeinVerifyShot.mockReset().mockResolvedValue({ matched: false, rule: null, scores: null })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('usesVeinModule', () => {
  it('★ すべての端末で使う (開発用の印にも測定台にも依らない)', () => {
    expect(mod.usesVeinModule()).toBe(true)
  })
})

describe('allocateVeinModuleId', () => {
  it('既に置いてあればその ID、無ければ 10 から空いている最小の ID', () => {
    const entries = [entry('a', 10), entry('b', 12)]
    expect(mod.allocateVeinModuleId(entries, 'b')).toBe(12)
    expect(mod.allocateVeinModuleId(entries, 'c')).toBe(11)
    expect(mod.allocateVeinModuleId([], 'c')).toBe(mod.VEIN_MODULE_ID_MIN)
  })

  it('10〜100 が埋まっていれば null', () => {
    const full = Array.from({ length: 91 }, (_, i) => entry(`e${i}`, 10 + i))
    expect(mod.allocateVeinModuleId(full, 'new')).toBeNull()
  })
})

describe('identifyVeinModuleEmployee', () => {
  it('不一致 (null)・対応表に無い ID は miss', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 10, { approved: false })])
    expect(await mod.identifyVeinModuleEmployee(null)).toEqual({ kind: 'miss' })
    expect(await mod.identifyVeinModuleEmployee(11)).toEqual({ kind: 'miss' })
    expect(api.getEmployeeById).not.toHaveBeenCalled()
  })

  it('★ 承認待ちの ID は pending (本人確認にしない)。名前が引けなければ null', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 10, { approved: false })])
    api.getEmployeeById.mockResolvedValue(EMP)
    expect(await mod.identifyVeinModuleEmployee(10)).toEqual({ kind: 'pending', employeeId: 'emp-1', name: EMP.name })
    mod.resetVeinEmployeeCache()
    api.getEmployeeById.mockRejectedValue(new Error('500'))
    expect(await mod.identifyVeinModuleEmployee(10)).toEqual({ kind: 'pending', employeeId: 'emp-1', name: null })
  })

  it('承認済みの ID は乗務員を引いて hit', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 10)])
    api.getEmployeeById.mockResolvedValue(EMP)
    expect(await mod.identifyVeinModuleEmployee(10)).toEqual({ kind: 'hit', employee: EMP })
    expect(api.getEmployeeById).toHaveBeenCalledWith('emp-1', 'default')
  })

  it('鍵の種類を渡すと、その鍵で乗務員を引く (オフラインの一覧も同じ鍵)', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 10)])
    api.getEmployeeById.mockResolvedValue(EMP)
    expect(await mod.identifyVeinModuleEmployee(10, 'manager-device')).toEqual({ kind: 'hit', employee: EMP })
    expect(api.getEmployeeById).toHaveBeenLastCalledWith('emp-1', 'manager-device')

    mod.resetVeinEmployeeCache()
    api.getEmployeeById.mockRejectedValue(new TypeError('Failed to fetch'))
    api.getEmployees.mockResolvedValue([EMP])
    expect(await mod.identifyVeinModuleEmployee(10, 'manager-device')).toEqual({ kind: 'hit', employee: EMP })
    expect(api.getEmployees).toHaveBeenLastCalledWith('manager-device')
  })

  it('ネットワークで失敗したら手元の乗務員一覧から引く。居なければ理由を返す', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 10)])
    api.getEmployeeById.mockRejectedValue(new TypeError('Failed to fetch'))
    api.getEmployees.mockResolvedValue([EMP])
    expect(await mod.identifyVeinModuleEmployee(10)).toEqual({ kind: 'hit', employee: EMP })

    mod.resetVeinEmployeeCache()
    api.getEmployees.mockResolvedValue([])
    const outcome = await mod.identifyVeinModuleEmployee(10)
    expect(outcome).toMatchObject({ kind: 'error', message: expect.stringContaining('乗務員の情報が手元にありません') })
  })

  it('★ 一度引いた人は待たずに返し、裏で引き直して記憶を新しくする (引き直しの失敗は無視)', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 10)])
    api.getEmployeeById.mockResolvedValueOnce(EMP)
    expect(await mod.identifyVeinModuleEmployee(10)).toEqual({ kind: 'hit', employee: EMP })
    const renamed = { ...EMP, name: '改名後' }
    let release!: (e: ApiEmployee) => void
    api.getEmployeeById.mockReturnValueOnce(new Promise<ApiEmployee>((r) => { release = r }))
    // 2 回目: サーバーの応答を待たずに前の記憶で返す
    expect(await mod.identifyVeinModuleEmployee(10)).toEqual({ kind: 'hit', employee: EMP })
    release(renamed)
    await vi.waitFor(async () => expect(await mod.identifyVeinModuleEmployee(10)).toEqual({ kind: 'hit', employee: renamed }))
    api.getEmployeeById.mockRejectedValue(new Error('500'))
    expect(await mod.identifyVeinModuleEmployee(10)).toEqual({ kind: 'hit', employee: renamed })
    // 引き直しが空 (居なくなった) でも記憶は消さない
    api.getEmployeeById.mockResolvedValue(undefined)
    expect(await mod.identifyVeinModuleEmployee(10)).toEqual({ kind: 'hit', employee: renamed })
    await vi.waitFor(() => expect(api.getEmployeeById).toHaveBeenCalledTimes(5))
    expect(await mod.identifyVeinModuleEmployee(10)).toEqual({ kind: 'hit', employee: renamed })
  })

  it('ほかの失敗は理由を返す (Error でないものも)', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 10)])
    api.getEmployeeById.mockRejectedValue(new Error('API エラー (500)'))
    expect(await mod.identifyVeinModuleEmployee(10)).toEqual({ kind: 'error', message: '指静脈の照合に失敗しました: API エラー (500)' })
    db.loadVeinModuleEntries.mockRejectedValue('boom')
    expect(await mod.identifyVeinModuleEmployee(10)).toEqual({ kind: 'error', message: '指静脈の照合に失敗しました: boom' })
  })
})

describe('retryOnVeinMiss', () => {
  it('★ 不一致なら 1 回だけやり直し、やり直す前に onRetry を呼んで PC VEIN RETRY を残す', async () => {
    const { snapshotVeinLines } = await import('~/utils/vein-line-log')
    const read = vi.fn<() => Promise<number | null>>().mockResolvedValueOnce(null).mockResolvedValueOnce(15)
    const onRetry = vi.fn()
    expect(await mod.retryOnVeinMiss(read, id => id === null, onRetry)).toBe(15)
    expect(read).toHaveBeenCalledTimes(2)
    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(snapshotVeinLines()).toMatch(/ PC VEIN RETRY$/)
  })

  it('当たれば 1 回で終わる。2 回とも不一致なら不一致を返す (3 回目はしない)', async () => {
    const hit = vi.fn(async () => true)
    const onRetry = vi.fn()
    expect(await mod.retryOnVeinMiss(hit, ok => !ok, onRetry)).toBe(true)
    expect(hit).toHaveBeenCalledTimes(1)
    expect(onRetry).not.toHaveBeenCalled()
    const miss = vi.fn(async () => false)
    expect(await mod.retryOnVeinMiss(miss, ok => !ok, onRetry)).toBe(false)
    expect(miss).toHaveBeenCalledTimes(1 + mod.VEIN_NOMATCH_RETRIES)
  })

  it('onRetry が Promise を返すなら、終わるのを待ってからやり直す (機器の案内とやり直しの照合が重ならない)', async () => {
    const order: string[] = []
    const read = vi.fn(async () => { order.push('read'); return order.length > 1 })
    const onRetry = vi.fn(async () => {
      await new Promise(resolve => setTimeout(resolve, 0))
      order.push('say')
    })
    expect(await mod.retryOnVeinMiss(read, ok => !ok, onRetry)).toBe(true)
    expect(order).toEqual(['read', 'say', 'read'])
  })

  it('照合の失敗 (投げる) はやり直さずそのまま投げる', async () => {
    const read = vi.fn(async () => { throw new Error('TIMEOUT') })
    await expect(mod.retryOnVeinMiss(read, () => true, vi.fn())).rejects.toThrow('TIMEOUT')
    expect(read).toHaveBeenCalledTimes(1)
  })
})

describe('prepareVeinModuleRecord', () => {
  const B64 = btoa(String.fromCharCode(0xDE, 0xED))

  it('手元の対応表と版が同じなら、書かずにその ID', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 15)])
    api.getVeinModuleTemplate.mockResolvedValue({ employee_id: 'emp-1', record: B64, updated_at: 'v1' })
    const p = port()
    expect(await mod.prepareVeinModuleRecord(p, 'emp-1')).toBe(15)
    expect(p.syncWrite).not.toHaveBeenCalled()
    // 使った印 (枠を譲らせる順) を残す
    expect(db.putVeinModuleEntry).toHaveBeenCalledWith({ ...entry('emp-1', 15), source: 'server', lastUsedAt: expect.any(Number) })
  })

  it('★ その 1 人だけを頼む (鍵も渡す。既定は default。pick は送らない)', async () => {
    api.getVeinModuleTemplate.mockResolvedValue(undefined)
    await mod.prepareVeinModuleRecord(port(), 'emp-1', 'manager-device')
    expect(api.getVeinModuleTemplate).toHaveBeenCalledWith('emp-1', { scope: 'manager-device' })
    await mod.prepareVeinModuleRecord(port(), 'emp-1')
    expect(api.getVeinModuleTemplate).toHaveBeenLastCalledWith('emp-1', { scope: 'default' })
  })

  it('★ 枠が埋まっていたら、一番長く使っていない承認済みの人の枠を譲らせる (承認待ちは譲らせない)', async () => {
    const full = Array.from({ length: 91 }, (_, i) => entry(`x${i}`, 10 + i, { lastUsedAt: 1000 + i }))
    full[5] = entry('pending', 15, { approved: false })
    full[40] = entry('old', 50, { lastUsedAt: 1 })
    full[41] = entry('never', 51)
    db.loadVeinModuleEntries.mockResolvedValue(full)
    api.getVeinModuleTemplate.mockResolvedValue({ employee_id: 'emp-1', record: B64, updated_at: 'v1', source: 'own' })
    const p = port()
    // 使った印の無い人 (0 と見る) が一番古い
    expect(await mod.prepareVeinModuleRecord(p, 'emp-1')).toBe(51)
    expect(db.deleteVeinModuleEntry).toHaveBeenCalledWith('never')
    expect(p.syncWrite).toHaveBeenCalledWith(51, expect.any(Uint8Array))
    expect(db.putVeinModuleEntry).toHaveBeenCalledWith(expect.objectContaining({ employeeId: 'emp-1', moduleId: 51 }))
  })

  it('★ 端末に無ければ DB の記録を空きへ書き、対応表に承認済みで入れる', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('other', 10)])
    api.getVeinModuleTemplate.mockResolvedValue({ employee_id: 'emp-1', record: B64, updated_at: 'v3' })
    const p = port()
    expect(await mod.prepareVeinModuleRecord(p, 'emp-1')).toBe(11)
    expect(p.syncWrite).toHaveBeenCalledWith(11, expect.any(Uint8Array))
    expect(db.putVeinModuleEntry).toHaveBeenCalledWith({ employeeId: 'emp-1', moduleId: 11, updatedAt: 'v3', approved: true, registeredDeviceId: null, source: 'server', lastUsedAt: expect.any(Number) })
  })

  it('登録した端末をサーバーの値で対応表に入れる', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([])
    api.getVeinModuleTemplate.mockResolvedValue({ employee_id: 'emp-1', record: B64, updated_at: 'v3', registered_device_id: 'alarm:0123456789abcdef' })
    expect(await mod.prepareVeinModuleRecord(port(), 'emp-1')).toBe(10)
    expect(db.putVeinModuleEntry).toHaveBeenCalledWith(expect.objectContaining({ registeredDeviceId: 'alarm:0123456789abcdef' }))
  })

  it('版が違えば (承認待ちで置いてあった場合も) 同じ ID に書き直す。古い対応は先に外す', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 20, { approved: false })])
    api.getVeinModuleTemplate.mockResolvedValue({ employee_id: 'emp-1', record: B64, updated_at: 'v2' })
    const p = port()
    expect(await mod.prepareVeinModuleRecord(p, 'emp-1')).toBe(20)
    expect(db.deleteVeinModuleEntry).toHaveBeenCalledWith('emp-1')
    expect(p.syncWrite).toHaveBeenCalledWith(20, expect.any(Uint8Array))
  })

  it('DB に承認済みの記録が無ければ null', async () => {
    api.getVeinModuleTemplate.mockResolvedValue(undefined)
    expect(await mod.prepareVeinModuleRecord(port(), 'emp-1')).toBeNull()
  })

  it('サーバーに届かなければ、手元の承認済みの ID を使う (無い・承認待ちなら null)', async () => {
    api.getVeinModuleTemplate.mockRejectedValue(new TypeError('Failed to fetch'))
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 15)])
    expect(await mod.prepareVeinModuleRecord(port(), 'emp-1')).toBe(15)
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 15, { approved: false })])
    expect(await mod.prepareVeinModuleRecord(port(), 'emp-1')).toBeNull()
  })

  it('★ この端末で除外中なら、手元の枠を消して VeinModuleExcludedError (Refs ippoan/alc-app#745)', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 15, { native: true })])
    api.getVeinModuleTemplateOrExclusion.mockResolvedValue({ template: undefined, excluded: true })
    const p = port()
    const err = await mod.prepareVeinModuleRecord(p, 'emp-1').catch(e => e)
    expect(err).toBeInstanceOf(mod.VeinModuleExcludedError)
    expect(err.employeeId).toBe('emp-1')
    expect(p.syncClear).toHaveBeenCalledWith(15)
    expect(db.deleteVeinModuleEntry).toHaveBeenCalledWith('emp-1')
    expect(p.syncWrite).not.toHaveBeenCalled()
  })

  it('除外中で手元に枠が無ければ、消さずに VeinModuleExcludedError', async () => {
    api.getVeinModuleTemplateOrExclusion.mockResolvedValue({ template: undefined, excluded: true })
    const p = port()
    await expect(mod.prepareVeinModuleRecord(p, 'emp-1')).rejects.toBeInstanceOf(mod.VeinModuleExcludedError)
    expect(p.syncClear).not.toHaveBeenCalled()
  })

  it('除外中で枠が消せなくても VeinModuleExcludedError (対応表は残し、次の同期で消す)', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 15)])
    api.getVeinModuleTemplateOrExclusion.mockResolvedValue({ template: undefined, excluded: true })
    const p = port()
    p.syncClear.mockRejectedValue(new Error('CLEAR_FAIL'))
    await expect(mod.prepareVeinModuleRecord(p, 'emp-1')).rejects.toBeInstanceOf(mod.VeinModuleExcludedError)
    expect(db.deleteVeinModuleEntry).not.toHaveBeenCalled()
  })

  it('ほかの失敗・ID の空き無し・書き込みの失敗は投げる', async () => {
    api.getVeinModuleTemplate.mockRejectedValueOnce(new Error('HTTP 500'))
    await expect(mod.prepareVeinModuleRecord(port(), 'emp-1')).rejects.toThrow('HTTP 500')
    api.getVeinModuleTemplate.mockResolvedValue({ employee_id: 'emp-1', record: B64, updated_at: 'v1' })
    // 承認待ちばかりで譲らせる人が居ない
    db.loadVeinModuleEntries.mockResolvedValue(Array.from({ length: 91 }, (_, i) => entry(`x${i}`, 10 + i, { approved: false })))
    await expect(mod.prepareVeinModuleRecord(port(), 'emp-1')).rejects.toThrow('モジュールの ID が空いていません')
    db.loadVeinModuleEntries.mockResolvedValue([])
    const p = port()
    p.syncWrite.mockRejectedValue(new Error('WRITE_SEQ'))
    await expect(mod.prepareVeinModuleRecord(p, 'emp-1')).rejects.toThrow('WRITE_SEQ')
    expect(db.putVeinModuleEntry).not.toHaveBeenCalled()
  })
})

describe('syncVeinModule', () => {
  const B64 = btoa(String.fromCharCode(0xDE, 0xED))

  it('★ 書いた記録の種類を、Vein Station の行と同じ溜め場所に PC VEIN RECORD で残す (乗務員の ID は出さない)', async () => {
    const { snapshotVeinLines } = await import('~/utils/vein-line-log')
    api.getVeinModuleTemplates.mockResolvedValue({
      templates: [
        { employee_id: 'emp-1', record: B64, updated_at: 'v1', source: 'other' },
        { employee_id: 'emp-2', record: B64, updated_at: 'v1' },
      ],
    })
    expect(await mod.syncVeinModule(port())).toBe(true)
    const lines = snapshotVeinLines().split('\n').map(l => l.replace(/^\S+ /, ''))
    expect(lines).toEqual(['PC VEIN RECORD 10 KIND=other', 'PC VEIN RECORD 11 KIND=server'])
    expect(snapshotVeinLines()).not.toContain('emp-')
  })

  it('★ excluded_employee_ids の人は、承認待ち・その場の記録でも枠を消して書かない (Refs ippoan/alc-app#745)', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([
      entry('ex-native', 11, { native: true }),
      entry('ex-pending', 12, { approved: false }),
      entry('keep', 13),
    ])
    api.getVeinModuleTemplates.mockResolvedValue({
      templates: [{ employee_id: 'keep', record: B64, updated_at: 'v1' }],
      excluded_employee_ids: ['ex-native', 'ex-pending', 'not-here'],
    })
    const p = port()
    expect(await mod.syncVeinModule(p)).toBe(true)
    expect(p.syncClear.mock.calls.map(c => c[0])).toEqual([11, 12])
    expect(db.deleteVeinModuleEntry).toHaveBeenCalledWith('ex-native')
    expect(db.deleteVeinModuleEntry).toHaveBeenCalledWith('ex-pending')
    expect(db.deleteVeinModuleEntry).not.toHaveBeenCalledWith('keep')
  })

  it('除外された人の枠が消せなければ、その人を飛ばして続ける', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('ex', 11), entry('ex2', 12)])
    api.getVeinModuleTemplates.mockResolvedValue({ templates: [], excluded_employee_ids: ['ex', 'ex2'] })
    const p = port()
    p.syncClear.mockRejectedValueOnce(new Error('CLEAR_FAIL'))
    expect(await mod.syncVeinModule(p)).toBe(true)
    // 1 人目は除外の段で失敗し、一覧から消えた人の段で取り直す。2 人目は除外の段で消える
    expect(db.deleteVeinModuleEntry).toHaveBeenCalledWith('ex2')
  })

  it('つながっていないときは何もしない', async () => {
    expect(await mod.syncVeinModule(port(false))).toBe(false)
    expect(api.getVeinModuleTemplates).not.toHaveBeenCalled()
  })

  it('鍵の種類を渡すと、その鍵で承認済みの一覧を取る', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([])
    api.getVeinModuleTemplates.mockResolvedValue({ templates: [] })
    expect(await mod.syncVeinModule(port(), { scope: 'manager-device' })).toBe(true)
    expect(api.getVeinModuleTemplates).toHaveBeenLastCalledWith('manager-device')
  })

  it('同期の結果 (書き込み・消去・変更なし・失敗の件数) を [vein] の 1 行で残す。名前は出さない', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    db.loadVeinModuleEntries.mockResolvedValue([entry('same', 11), entry('gone', 13)])
    api.getVeinModuleTemplates.mockResolvedValue({
      templates: [
        { employee_id: 'same', record: B64, updated_at: 'v1' },
        { employee_id: 'new', record: B64, updated_at: 'v1' },
      ],
    })
    expect(await mod.syncVeinModule(port())).toBe(true)
    expect(info).toHaveBeenCalledWith('[vein] モジュール同期 完了 書き込み=1 消去=1 変更なし=1 枠なし=0 失敗=0 対象=2')
    info.mockRestore()
  })

  it('★ 新しい記録は空きへ書き、変わった記録は同じ ID に書き直し、消えた承認済みは消す。承認待ちは残す', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([
      entry('pending-approved', 10, { approved: false }), // この端末で登録 → 承認された
      entry('same', 11), // 変わっていない
      entry('changed', 12), // 版が変わった
      entry('gone', 13), // 一覧から消えた (承認済み)
      entry('pending', 14, { approved: false }), // 承認待ちのまま (一覧に載らない)
    ])
    api.getVeinModuleTemplates.mockResolvedValue({
      templates: [
        { employee_id: 'pending-approved', record: B64, updated_at: 'v1' },
        { employee_id: 'same', record: B64, updated_at: 'v1' },
        { employee_id: 'changed', record: B64, updated_at: 'v2' },
        { employee_id: 'new', record: B64, updated_at: 'v1' },
      ],
    })
    const p = port()
    expect(await mod.syncVeinModule(p)).toBe(true)
    // 既定はキオスクの鍵 (鍵の種類を渡さない)
    expect(api.getVeinModuleTemplates).toHaveBeenLastCalledWith(undefined)

    expect(p.syncClear).toHaveBeenCalledTimes(1)
    expect(p.syncClear).toHaveBeenCalledWith(13)
    expect(db.deleteVeinModuleEntry).toHaveBeenCalledWith('gone')
    expect(p.syncWrite.mock.calls).toEqual([
      [12, new Uint8Array([0xDE, 0xED])],
      // 消えた人の 13 が空いたので、新しい人はそこへ
      [13, new Uint8Array([0xDE, 0xED])],
    ])
    expect(db.putVeinModuleEntry.mock.calls).toEqual([
      [entry('pending-approved', 10, { registeredDeviceId: null })],
      [entry('changed', 12, { updatedAt: 'v2', registeredDeviceId: null, source: 'server' })],
      [entry('new', 13, { registeredDeviceId: null, source: 'server' })],
    ])
    // 書き直す前に古い版を外す (途中で落ちても古い版を承認済みとして引かない)
    expect(db.deleteVeinModuleEntry).toHaveBeenCalledWith('changed')
    expect(db.deleteVeinModuleEntry).not.toHaveBeenCalledWith('pending')
  })

  it('登録した端末をサーバーの値で持つ。版が同じでも端末が変われば書き直さずに対応表だけ合わせる', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([
      entry('same', 10, { registeredDeviceId: 'alarm:0123456789abcdef' }),
      entry('known', 11),
    ])
    api.getVeinModuleTemplates.mockResolvedValue({
      templates: [
        { employee_id: 'same', record: B64, updated_at: 'v1', registered_device_id: 'alarm:0123456789abcdef' },
        { employee_id: 'known', record: B64, updated_at: 'v1', registered_device_id: 'kiosk-1' },
        { employee_id: 'new', record: B64, updated_at: 'v1', registered_device_id: 'kiosk-2' },
      ],
    })
    const p = port()
    expect(await mod.syncVeinModule(p)).toBe(true)
    expect(p.syncWrite.mock.calls.map(c => c[0])).toEqual([12])
    expect(db.putVeinModuleEntry.mock.calls).toEqual([
      [entry('known', 11, { registeredDeviceId: 'kiosk-1' })],
      [entry('new', 12, { registeredDeviceId: 'kiosk-2', source: 'server' })],
    ])
  })

  it('1 人の消す・書く失敗は飛ばして続ける (書けなかった人の ID は空きに戻る)', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('gone', 20), entry('changed', 10)])
    api.getVeinModuleTemplates.mockResolvedValue({
      templates: [
        { employee_id: 'changed', record: B64, updated_at: 'v2' },
        { employee_id: 'new', record: B64, updated_at: 'v1' },
      ],
    })
    const p = port()
    p.syncClear.mockRejectedValue(new Error('RC=01'))
    p.syncWrite.mockRejectedValueOnce(new Error('WRITE_SEQ'))
    expect(await mod.syncVeinModule(p)).toBe(true)
    // 消せなかった人は対応表に残る / changed は書けずに対応表から外れ、その 10 に new が入る
    expect(db.deleteVeinModuleEntry).not.toHaveBeenCalledWith('gone')
    expect(db.deleteVeinModuleEntry).toHaveBeenCalledWith('changed')
    expect(p.syncWrite.mock.calls.map(c => c[0])).toEqual([10, 10])
    expect(db.putVeinModuleEntry.mock.calls).toEqual([[entry('new', 10, { registeredDeviceId: null, source: 'server' })]])
    expect(console.warn).toHaveBeenCalledTimes(2)
  })

  it('10〜100 が埋まっていれば新しい人は書かない', async () => {
    const full = Array.from({ length: 91 }, (_, i) => entry(`e${i}`, 10 + i))
    db.loadVeinModuleEntries.mockResolvedValue(full)
    api.getVeinModuleTemplates.mockResolvedValue({
      templates: [
        ...full.map(e => ({ employee_id: e.employeeId, record: B64, updated_at: 'v1' })),
        { employee_id: 'new', record: B64, updated_at: 'v1' },
      ],
    })
    const p = port()
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    expect(await mod.syncVeinModule(p)).toBe(true)
    expect(p.syncWrite).not.toHaveBeenCalled()
    // 枠を譲らせるのは免許証で決まったとき (prepareVeinModuleRecord) だけ。同期は飛ばす
    expect(info).toHaveBeenCalledWith(expect.stringContaining('枠なし=1 失敗=0'))
  })

  it('一覧が取れなければ false (投げない)', async () => {
    api.getVeinModuleTemplates.mockRejectedValue(new TypeError('Failed to fetch'))
    expect(await mod.syncVeinModule(port())).toBe(false)
    expect(console.warn).toHaveBeenCalled()
  })

  it('ifOlderThanMs: 前回の同期から時間がたっていなければ何もしない。重ねて呼んでも 1 本だけ', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    api.getVeinModuleTemplates.mockResolvedValue({ templates: [] })
    const p = port()
    const first = mod.syncVeinModule(p)
    expect(await mod.syncVeinModule(p)).toBe(false)
    expect(await first).toBe(true)
    expect(await mod.syncVeinModule(p, { ifOlderThanMs: 60_000 })).toBe(false)
    vi.advanceTimersByTime(60_000)
    expect(await mod.syncVeinModule(p, { ifOlderThanMs: 60_000 })).toBe(true)
    expect(api.getVeinModuleTemplates).toHaveBeenCalledTimes(2)
  })

  it('一度も同期していなければ ifOlderThanMs があっても動く', async () => {
    api.getVeinModuleTemplates.mockResolvedValue({ templates: [] })
    expect(await mod.syncVeinModule(port(), { ifOlderThanMs: 60_000 })).toBe(true)
  })
})

// 「この端末の指を足す」で足した指 (native)。同期・用意は書き換えない
// (Refs ippoan/alc-app#558)
describe('relearnVeinModuleSlot (覚えを消す、Refs ippoan/alc-app#813)', () => {
  const B64 = btoa(String.fromCharCode(0xDE, 0xED))
  async function lines() {
    const { snapshotVeinLines } = await import('~/utils/vein-line-log')
    return snapshotVeinLines().split('\n').filter(Boolean).map(l => l.replace(/^\S+ /, ''))
  }

  it('★ 持ち主の記録を、サーバーの取り方で取り、同じ枠に書き直す (対応表の持ち主・枠・承認・最後に使った時刻は変えない)', async () => {
    const { clearVeinLines } = await import('~/utils/vein-line-log')
    clearVeinLines()
    db.loadVeinModuleEntries.mockResolvedValue([entry('other', 10), entry('emp-1', 11, { native: true, lastUsedAt: 5, updatedAt: 'v1' })])
    api.getVeinModuleTemplate.mockResolvedValue({ employee_id: 'emp-1', record: B64, updated_at: 'v2', source: 'own', registered_device_id: 'alarm:0123456789abcdef' })
    const p = port()
    expect(await mod.relearnVeinModuleSlot(p, 11, 'manager-device')).toEqual({ rewritten: true, employeeId: 'emp-1' })
    expect(api.getVeinModuleTemplate).toHaveBeenCalledWith('emp-1', { scope: 'manager-device' })
    expect(p.syncWrite).toHaveBeenCalledTimes(1)
    expect(p.syncWrite).toHaveBeenCalledWith(11, new Uint8Array([0xDE, 0xED]))
    expect(p.syncClear).not.toHaveBeenCalled()
    expect(db.deleteVeinModuleEntry).not.toHaveBeenCalled()
    expect(db.putVeinModuleEntry).toHaveBeenCalledTimes(1)
    expect(db.putVeinModuleEntry).toHaveBeenCalledWith({
      employeeId: 'emp-1', moduleId: 11, approved: true, lastUsedAt: 5,
      updatedAt: 'v2', registeredDeviceId: 'alarm:0123456789abcdef', source: 'own',
    })
    // 機体ログには枠の番号だけ (乗務員の ID・記録の中身は出さない)
    expect(await lines()).toEqual(['PC VEIN RELEARN_RESET 11', 'PC VEIN RECORD 11 KIND=own'])
  })

  it('鍵の既定は default。登録した端末が無ければ null', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 12)])
    api.getVeinModuleTemplate.mockResolvedValue({ employee_id: 'emp-1', record: B64, updated_at: 'v1' })
    expect(await mod.relearnVeinModuleSlot(port(), 12)).toEqual({ rewritten: true, employeeId: 'emp-1' })
    expect(api.getVeinModuleTemplate).toHaveBeenCalledWith('emp-1', { scope: 'default' })
    expect(db.putVeinModuleEntry).toHaveBeenCalledWith(expect.objectContaining({ moduleId: 12, registeredDeviceId: null, source: 'server' }))
  })

  it('持ち主がいなければ no_owner (取りに行かない・書かない)', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('other', 10)])
    const p = port()
    expect(await mod.relearnVeinModuleSlot(p, 11)).toEqual({ rewritten: false, error: 'no_owner' })
    expect(api.getVeinModuleTemplateOrExclusion).not.toHaveBeenCalled()
    expect(p.syncWrite).not.toHaveBeenCalled()
  })

  it('記録が取れない・この端末で除外中なら no_record (書かない・対応表も触らない)', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 11)])
    const p = port()
    api.getVeinModuleTemplate.mockResolvedValue(undefined)
    expect(await mod.relearnVeinModuleSlot(p, 11)).toEqual({ rewritten: false, error: 'no_record', employeeId: 'emp-1' })
    api.getVeinModuleTemplateOrExclusion.mockResolvedValue({ template: { employee_id: 'emp-1', record: B64, updated_at: 'v1' }, excluded: true })
    expect(await mod.relearnVeinModuleSlot(p, 11)).toEqual({ rewritten: false, error: 'no_record', employeeId: 'emp-1' })
    expect(p.syncWrite).not.toHaveBeenCalled()
    expect(db.putVeinModuleEntry).not.toHaveBeenCalled()
  })

  it('★ 書き込みが落ちたら投げ、対応表の版を空にして次の同期・用意が同じ枠に書き直すようにする', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 11, { native: true })])
    api.getVeinModuleTemplate.mockResolvedValue({ employee_id: 'emp-1', record: B64, updated_at: 'v1' })
    const p = port()
    p.syncWrite.mockRejectedValue(new Error('WRITE_SEQ'))
    db.putVeinModuleEntry.mockRejectedValueOnce(new Error('IDB'))
    await expect(mod.relearnVeinModuleSlot(p, 11)).rejects.toThrow('WRITE_SEQ')
    expect(db.putVeinModuleEntry).toHaveBeenCalledWith({ employeeId: 'emp-1', moduleId: 11, approved: true, updatedAt: '' })
    expect(db.deleteVeinModuleEntry).not.toHaveBeenCalled()
  })

  it('記録の取得の失敗 (ネットワーク含む) は投げる', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 11)])
    api.getVeinModuleTemplate.mockRejectedValue(new TypeError('Failed to fetch'))
    await expect(mod.relearnVeinModuleSlot(port(), 11)).rejects.toThrow('Failed to fetch')
  })
})

describe('その場で撮った記録 (native) の扱い', () => {
  const B64 = btoa(String.fromCharCode(0xDE, 0xED))

  it('★ 同期はサーバーの版が変わっても native の記録を書き換えない。ほかの人は今までどおり', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('added', 10, { updatedAt: 'v1', native: true }), entry('other', 11)])
    api.getVeinModuleTemplates.mockResolvedValue({
      templates: [
        { employee_id: 'added', record: B64, updated_at: 'v2', source: 'other' },
        { employee_id: 'other', record: B64, updated_at: 'v2' },
      ],
    })
    const p = port()
    expect(await mod.syncVeinModule(p)).toBe(true)
    expect(p.syncWrite.mock.calls.map(c => c[0])).toEqual([11])
    expect(db.deleteVeinModuleEntry).not.toHaveBeenCalledWith('added')
    expect(db.putVeinModuleEntry).not.toHaveBeenCalledWith(expect.objectContaining({ employeeId: 'added' }))
  })

  it('★ native の設定: この端末で登録した記録 (承認待ち) は、サーバーが同じ版を配ったら承認済みにする。版が違えば承認待ちのまま', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([
      entry('mine', 10, { updatedAt: 'v-dev', approved: false, native: true }),
      entry('waiting', 11, { updatedAt: 'v-dev', approved: false, native: true }),
      entry('nodevice', 12, { updatedAt: 'v-dev', approved: false, native: true }),
    ])
    api.getVeinModuleTemplates.mockResolvedValue({
      templates: [
        { employee_id: 'mine', record: B64, updated_at: 'v-dev', registered_device_id: 'alarm:bp' },
        // この端末の分は承認待ち: サーバーは別の承認済みの記録を配っている
        { employee_id: 'waiting', record: B64, updated_at: 'v-other' },
        // 登録した端末が分からない記録 (古いサーバー)
        { employee_id: 'nodevice', record: B64, updated_at: 'v-dev' },
      ],
    })
    const p = port()
    await mod.syncVeinModule(p)
    expect(p.syncWrite).not.toHaveBeenCalled()
    expect(db.putVeinModuleEntry).toHaveBeenCalledTimes(2)
    expect(db.putVeinModuleEntry).toHaveBeenCalledWith(entry('mine', 10, { updatedAt: 'v-dev', approved: true, native: true, registeredDeviceId: 'alarm:bp' }))
    expect(db.putVeinModuleEntry).toHaveBeenCalledWith(entry('nodevice', 12, { updatedAt: 'v-dev', approved: true, native: true, registeredDeviceId: null }))
  })

  it('★ native の設定でも、一覧から消えた (承認の取り消し・退職) native の人はモジュールから消す', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('added', 10, { native: true })])
    api.getVeinModuleTemplates.mockResolvedValue({ templates: [] })
    const p = port()
    await mod.syncVeinModule(p)
    expect(p.syncClear).toHaveBeenCalledWith(10)
    expect(db.deleteVeinModuleEntry).toHaveBeenCalledWith('added')
  })

  it('★ native の人が別の端末で登録し直して承認待ちになっただけなら、モジュールから消さない (指紋互換の部分が消えるため)', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('added', 10, { native: true }), entry('gone', 11)])
    api.getVeinModuleTemplates.mockResolvedValue({ templates: [] })
    api.getPendingVeinModuleTemplates.mockResolvedValue([{ employee_id: 'added', name: 'x', updated_at: 'v2' }])
    const p = port()
    await mod.syncVeinModule(p, { scope: 'bp-station' })
    expect(api.getPendingVeinModuleTemplates).toHaveBeenCalledWith('bp-station')
    // native でない人は今までどおり消す
    expect(p.syncClear.mock.calls).toEqual([[11]])
    expect(db.deleteVeinModuleEntry).not.toHaveBeenCalledWith('added')
  })

  it('★ 承認待ちかを確かめられないときも、native の人は消さずに残す', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('added', 10, { native: true })])
    api.getVeinModuleTemplates.mockResolvedValue({ templates: [] })
    api.getPendingVeinModuleTemplates.mockRejectedValue(new Error('403'))
    const p = port()
    await mod.syncVeinModule(p)
    expect(p.syncClear).not.toHaveBeenCalled()
    expect(db.deleteVeinModuleEntry).not.toHaveBeenCalled()
  })

  it('用意: 版が違っても native の記録をそのまま使う', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 15, { updatedAt: 'v1', native: true })])
    api.getVeinModuleTemplate.mockResolvedValue({ employee_id: 'emp-1', record: B64, updated_at: 'v9' })
    const p = port()
    expect(await mod.prepareVeinModuleRecord(p, 'emp-1')).toBe(15)
    expect(p.syncWrite).not.toHaveBeenCalled()
  })

  it('用意: native でも、承認待ち (approved: false) の記録は使わず書き直す', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 15, { native: true, approved: false })])
    api.getVeinModuleTemplate.mockResolvedValue({ employee_id: 'emp-1', record: B64, updated_at: 'v1' })
    const p = port()
    await mod.prepareVeinModuleRecord(p, 'emp-1')
    expect(p.syncWrite).toHaveBeenCalledWith(15, expect.any(Uint8Array))
  })
})

// 免許証・社員番号で決まった人の照合: 置いた 1 回の指を撮ってから 1:N (`VEIN IDENTIFY KEEP`) で照合し、当たった ID が
// その人の枠のときだけ通す (VEIN VERIFY <id> は指定と違う ID に当たっても成功を返すため。2026-11-03 実測)
describe('管理者が本を抜いた記録 (record_kind: trimmed、Refs ippoan/alc-app#745)', () => {
  const B64 = btoa(String.fromCharCode(0xDE, 0xED))
  const TRIMMED = btoa(String.fromCharCode(0xAB))

  async function lines(): Promise<string[]> {
    const { snapshotVeinLines } = await import('~/utils/vein-line-log')
    return snapshotVeinLines().split('\n').filter(Boolean).map(l => l.replace(/^\S+ /, ''))
  }

  it('★ 同期: その場の記録を残す設定でも、抜いた記録は書き直す (承認済みと同じく機体へ)。trimmed_employee_ids を覚える', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([
      entry('b-native', 10, { updatedAt: 'v1', native: true }),
      entry('b-mixed', 11, { updatedAt: 'v1' }),
      entry('other-native', 12, { updatedAt: 'v1', native: true }),
    ])
    api.getVeinModuleTemplates.mockResolvedValue({
      templates: [
        { employee_id: 'b-native', record: TRIMMED, updated_at: 't1', record_kind: 'trimmed' },
        { employee_id: 'b-mixed', record: TRIMMED, updated_at: 't2', record_kind: 'trimmed' },
        { employee_id: 'other-native', record: B64, updated_at: 'v2', source: 'own' },
      ],
      trimmed_employee_ids: ['b-native', 'b-mixed'],
    })
    const p = port()
    expect(await mod.syncVeinModule(p)).toBe(true)
    // 抜いた記録の 2 人は書き直し、ほかの native の人は今までどおり残す
    expect(p.syncWrite.mock.calls.map(c => c[0])).toEqual([10, 11])
    expect(p.syncWrite).toHaveBeenCalledWith(10, new Uint8Array([0xAB]))
    expect(db.putVeinModuleEntry).toHaveBeenCalledWith(expect.objectContaining({ employeeId: 'b-native', moduleId: 10, updatedAt: 't1', approved: true, source: 'trimmed' }))
    expect(db.putVeinModuleEntry.mock.calls.find(c => c[0].employeeId === 'b-native')![0].native).toBeUndefined()
    expect(await lines()).toEqual(['PC VEIN RECORD 10 KIND=trimmed', 'PC VEIN RECORD 11 KIND=trimmed'])
    expect(mod.isVeinRecordTrimmed('b-native')).toBe(true)
    expect(mod.isVeinRecordTrimmed('other-native')).toBe(false)
    // 書き直した後の同期は、版が同じなので書かない
    db.loadVeinModuleEntries.mockResolvedValue([entry('b-native', 10, { updatedAt: 't1', source: 'trimmed' })])
    api.getVeinModuleTemplates.mockResolvedValue({
      templates: [{ employee_id: 'b-native', record: TRIMMED, updated_at: 't1', record_kind: 'trimmed' }],
      trimmed_employee_ids: ['b-native'],
    })
    const p2 = port()
    await mod.syncVeinModule(p2)
    expect(p2.syncWrite).not.toHaveBeenCalled()
  })

  it('同期: trimmed_employee_ids が無い (古いサーバー・抜いた人がいなくなった) と覚えた人を空にする', async () => {
    api.getVeinModuleTemplates.mockResolvedValue({ templates: [], trimmed_employee_ids: ['b'] })
    await mod.syncVeinModule(port())
    expect(mod.isVeinRecordTrimmed('b')).toBe(true)
    api.getVeinModuleTemplates.mockResolvedValue({ templates: [] })
    await mod.syncVeinModule(port())
    expect(mod.isVeinRecordTrimmed('b')).toBe(false)
  })

  it('★ 用意: その場の記録を残す設定でも抜いた記録で書き直し、trimmed でその人を覚える・外す', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 15, { native: true })])
    const trimmed = { employee_id: 'emp-1', record: TRIMMED, updated_at: 't1', record_kind: 'trimmed' }
    api.getVeinModuleTemplateOrExclusion.mockResolvedValue({ template: trimmed, excluded: false, trimmed: true })
    const p = port()
    expect(await mod.prepareVeinModuleRecord(p, 'emp-1')).toBe(15)
    expect(p.syncWrite).toHaveBeenCalledWith(15, new Uint8Array([0xAB]))
    expect(db.putVeinModuleEntry).toHaveBeenLastCalledWith(expect.objectContaining({ employeeId: 'emp-1', updatedAt: 't1', source: 'trimmed' }))
    expect(mod.isVeinRecordTrimmed('emp-1')).toBe(true)
    // この端末で登録し直したら外す
    mod.forgetVeinRecordTrimmed('emp-1')
    expect(mod.isVeinRecordTrimmed('emp-1')).toBe(false)
    // 用意で trimmed が外れていれば (元に戻した) 覚えた人も外す
    await mod.prepareVeinModuleRecord(port(), 'emp-1')
    expect(mod.isVeinRecordTrimmed('emp-1')).toBe(true)
    api.getVeinModuleTemplateOrExclusion.mockResolvedValue({ template: undefined, excluded: false, trimmed: false })
    expect(await mod.prepareVeinModuleRecord(port(), 'emp-1')).toBeNull()
    expect(mod.isVeinRecordTrimmed('emp-1')).toBe(false)
  })

  it('★ 用意: 診断で弱い 1 枚を置き換えた記録 (replaced) も、その場の記録を残す設定で同じ版でも書き直す。本を抜いた人には数えない (Refs ippoan/alc-app-s3#390)', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 15, { native: true, updatedAt: 't1' })])
    const replaced = { employee_id: 'emp-1', record: TRIMMED, updated_at: 't1', record_kind: 'replaced', generation: 3, generation_state: 'approved' }
    api.getVeinModuleTemplateOrExclusion.mockResolvedValue({ template: replaced, excluded: false, trimmed: false })
    const p = port()
    expect(await mod.prepareVeinModuleRecord(p, 'emp-1')).toBe(15)
    expect(p.syncWrite).toHaveBeenCalledWith(15, new Uint8Array([0xAB]))
    expect(db.putVeinModuleEntry).toHaveBeenLastCalledWith(expect.objectContaining({ employeeId: 'emp-1', updatedAt: 't1', source: 'replaced', generation: 3 }))
    expect(await lines()).toEqual(['PC VEIN RECORD 15 KIND=replaced'])
    expect(mod.isVeinRecordTrimmed('emp-1')).toBe(false)
  })

  it('同期: その場の記録を残す設定でも、置き換えた記録 (replaced) は書き直す', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('b-native', 10, { updatedAt: 'v1', native: true })])
    api.getVeinModuleTemplates.mockResolvedValue({ templates: [{ employee_id: 'b-native', record: TRIMMED, updated_at: 't1', record_kind: 'replaced' }] })
    const p = port()
    expect(await mod.syncVeinModule(p)).toBe(true)
    expect(p.syncWrite).toHaveBeenCalledWith(10, new Uint8Array([0xAB]))
    expect(db.putVeinModuleEntry).toHaveBeenCalledWith(expect.objectContaining({ employeeId: 'b-native', moduleId: 10, updatedAt: 't1', source: 'replaced' }))
    expect(await lines()).toEqual(['PC VEIN RECORD 10 KIND=replaced'])
  })

  it('★ 入れ替え: 抜いた記録の間はサーバーが同じ記録を返す。書き戻して壊れず、診断は KIND=trimmed', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 12, { updatedAt: 't1', source: 'trimmed' })])
    api.rotateVeinModuleDeviceRecord.mockResolvedValue({ employee_id: 'emp-1', record: TRIMMED, updated_at: 't1', record_kind: 'trimmed' })
    const p = port()
    await mod.rotateVeinModuleRecord(p, { id: 12, record: new Uint8Array([7]) }, 'emp-1')
    expect(p.syncWrite).toHaveBeenCalledWith(12, new Uint8Array([0xAB]))
    expect(db.putVeinModuleEntry).toHaveBeenCalledWith(expect.objectContaining({ employeeId: 'emp-1', moduleId: 12, updatedAt: 't1', approved: true, source: 'trimmed' }))
    expect(await lines()).toEqual(['PC VEIN RECORD 12 KIND=trimmed'])
  })
})

describe('matchVeinModuleEmployee', () => {
  const REC = new Uint8Array([0xDE, 0xED, 1])

  /** 1 回目は素の identify (`first`)、やり直しは KEEP ALL (`kept` の順) */
  function keepPort(first: number | null, ...kept: Array<number | null>) {
    const lastMatch = ref<{ studyIndex: number | null } | null>(null)
    const identify = vi.fn(async (_onAgain?: () => void) => {
      lastMatch.value = { studyIndex: first === null ? null : 3 }
      return first
    })
    const identifyKeep = vi.fn(async (_onAgain?: () => void) => ({ id: null as number | null, record: null as Uint8Array | null }))
    for (const h of kept) identifyKeep.mockResolvedValueOnce({ id: h, record: h === null ? null : REC })
    return { identify, identifyKeep, lastMatch }
  }

  it('★ 1 回目は素の照合 (撮影 1 回): 本人の承認済みの枠なら { id, record: null, studyIndex } で、撮らない (Refs ippoan/alc-app#813)', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 12), entry('emp-2', 13)])
    const p = keepPort(12)
    const onAgain = vi.fn()
    expect(await mod.matchVeinModuleEmployee(p, 'emp-1', onAgain)).toEqual({ id: 12, record: null, studyIndex: 3, authLog: null })
    expect(p.identify).toHaveBeenCalledTimes(1)
    expect(p.identify).toHaveBeenCalledWith(onAgain)
    expect(p.identifyKeep).not.toHaveBeenCalled()
  })

  it('★ 1 回目が他人の枠・不一致なら認証ログを送らず (PLAIN_OTHER / PLAIN_MISS)、やり直しは KEEP ALL。2 回とも外れたら null。乗務員の ID は残さない', async () => {
    const { snapshotVeinLines } = await import('~/utils/vein-line-log')
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 12), entry('emp-2', 13)])
    const onRetry = vi.fn()
    const p = keepPort(13, null)
    expect(await mod.matchVeinModuleEmployee(p, 'emp-1', undefined, onRetry)).toBeNull()
    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(p.identify).toHaveBeenCalledTimes(1)
    expect(p.identifyKeep).toHaveBeenCalledTimes(1)
    expect(snapshotVeinLines()).toContain('PC VEIN AUTHLOG SKIP PLAIN_OTHER')
    expect(snapshotVeinLines()).toContain('PC VEIN OTHER 13')
    expect(snapshotVeinLines()).not.toContain('emp-')
    // やり直し (KEEP ALL) で本人に当たれば、撮った記録ごと通す
    expect(await mod.matchVeinModuleEmployee(keepPort(13, 12), 'emp-1')).toEqual({ id: 12, record: REC })
    expect(await mod.matchVeinModuleEmployee(keepPort(null, 12), 'emp-1')).toEqual({ id: 12, record: REC })
    expect(snapshotVeinLines()).toContain('PC VEIN AUTHLOG SKIP PLAIN_MISS')
  })

  it('★ 他人の枠に当たるたび (素の回も KEEP ALL の回も)、その枠を onOther に渡す (覚えを書き直すため、Refs ippoan/alc-app#813)', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 12), entry('emp-2', 13), entry('emp-3', 14)])
    const onOther = vi.fn()
    expect(await mod.matchVeinModuleEmployee(keepPort(13, 14), 'emp-1', undefined, undefined, 'default', onOther)).toBeNull()
    expect(onOther.mock.calls).toEqual([[13], [14]])
  })

  describe('FP11: 1:1 の指紋互換だけの当たりの救済 (一時的、Refs ippoan/alc-app#861 / #813)', () => {
    /** 素の照合 (`first`) の結果の行の項目 `fields` を lastMatch に載せる port */
    function fpPort(fields: { fpHit?: number | null, fpSlot?: number | null, via?: string, fvSlot?: number } | null, ...kept: Array<{ id: number | null, fields: { fpHit?: number | null, fpSlot?: number | null, via?: string, fvSlot?: number } }>) {
      const lastMatch = ref<Record<string, unknown> | null>(null)
      const identify = vi.fn(async (_onAgain?: () => void) => {
        lastMatch.value = { via: 'FP', fvSlot: 0, ...fields }
        return null
      })
      const identifyKeep = vi.fn(async (_onAgain?: () => void) => ({ id: null as number | null, record: null as Uint8Array | null }))
      for (const k of kept) {
        identifyKeep.mockImplementationOnce(async () => {
          lastMatch.value = { via: 'FP', fvSlot: 0, ...k.fields }
          return { id: k.id, record: REC }
        })
      }
      return { identify, identifyKeep, lastMatch }
    }

    it('★ 期待した本人の枠の FPHIT なら通し (record なし)、PC VEIN FP11 OK を残し、照合の記録は IDENTIFIED / via=FP で送る', async () => {
      const { snapshotVeinLines } = await import('~/utils/vein-line-log')
      db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 12), entry('emp-2', 13)])
      const p = fpPort({ fpHit: 12, fpSlot: 12 })
      expect(await mod.matchVeinModuleEmployee(p, 'emp-1')).toEqual({ id: 12, record: null, studyIndex: null, authLog: null })
      expect(p.identifyKeep).not.toHaveBeenCalled()
      expect(snapshotVeinLines()).toContain('PC VEIN FP11 OK 12')
      await vi.waitFor(() => expect(api.postVeinMatchEvent).toHaveBeenCalled())
      expect(api.postVeinMatchEvent).toHaveBeenCalledWith(expect.objectContaining({ mode: 'verify', result: 'IDENTIFIED', slot: 12, via: 'FP', expected_employee_id: 'emp-1' }), expect.anything())
    })

    it('FPHIT が無ければ FP= で見る', async () => {
      db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 12)])
      expect(await mod.matchVeinModuleEmployee(fpPort({ fpSlot: 12 }), 'emp-1')).toMatchObject({ id: 12, record: null })
      // VIA=FP でない行の FP= (静脈の層が当てた回の推測) は根拠にしない
      const other = fpPort(null, { id: null, fields: { via: 'FV', fvSlot: 13, fpSlot: 12 } })
      other.identify = vi.fn(async () => { other.lastMatch.value = { via: 'FV', fvSlot: 13, fpSlot: 12 }; return null })
      expect(await mod.matchVeinModuleEmployee(other, 'emp-1')).toBeNull()
    })

    it('★ 別の枠の FPHIT・FPHIT も FP= も無い回は救わず不一致のまま (やり直しも同じ)', async () => {
      const { snapshotVeinLines } = await import('~/utils/vein-line-log')
      db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 12), entry('emp-2', 13)])
      expect(await mod.matchVeinModuleEmployee(fpPort({ fpHit: 13, fpSlot: 13 }, { id: null, fields: { fpHit: 13 } }), 'emp-1')).toBeNull()
      expect(await mod.matchVeinModuleEmployee(fpPort({}, { id: null, fields: {} }), 'emp-1')).toBeNull()
      expect(await mod.matchVeinModuleEmployee(fpPort({ fpHit: 0, fpSlot: 0 }, { id: null, fields: { fpHit: 0 } }), 'emp-1')).toBeNull()
      expect(snapshotVeinLines()).not.toContain('FP11')
    })

    it('承認待ちの枠 (本人の承認済みの枠が無い) は救わない', async () => {
      db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 12, { approved: false })])
      expect(await mod.matchVeinModuleEmployee(fpPort({ fpHit: 12 }, { id: null, fields: { fpHit: 12 } }), 'emp-1')).toBeNull()
    })

    it('★ やり直し (KEEP ALL) の回でも本人の枠の FPHIT なら通す。撮った記録は入れ替えに使わない (record なし)', async () => {
      db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 12)])
      const p = fpPort({ fpHit: 13 }, { id: null, fields: { fpHit: 12 } })
      expect(await mod.matchVeinModuleEmployee(p, 'emp-1')).toEqual({ id: 12, record: null })
      expect(p.identifyKeep).toHaveBeenCalledTimes(1)
    })

    it('★ 1:N (identifyVeinModuleAnyone) は救わない', async () => {
      const { snapshotVeinLines } = await import('~/utils/vein-line-log')
      db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 12)])
      expect(await mod.identifyVeinModuleAnyone(fpPort({ fpHit: 12, fpSlot: 12 }, { id: null, fields: {} }))).toBeNull()
      expect(snapshotVeinLines()).not.toContain('FP11')
    })
  })

  it('承認待ちの枠・対応表に無い ID は本人にしない', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 12, { approved: false })])
    expect(await mod.matchVeinModuleEmployee(keepPort(12, 12), 'emp-1')).toBeNull()
    expect(await mod.matchVeinModuleEmployee(keepPort(40, 40), 'emp-1')).toBeNull()
  })

  it('覚えの位置を名乗らない port (lastMatch が無い) は studyIndex を null にする', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 12)])
    expect(await mod.matchVeinModuleEmployee({ identify: vi.fn(async () => 12) }, 'emp-1')).toEqual({ id: 12, record: null, studyIndex: null, authLog: null })
  })

  it('★ KEEP を知らない古いファームは、このページの間はやり直しも普通の照合 (記録なし) に戻す。KEEP の口が無い port も同じ', async () => {
    const { snapshotVeinLines } = await import('~/utils/vein-line-log')
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 12)])
    const p = keepPort(null)
    p.identifyKeep.mockRejectedValue(new Error(mod.VEIN_IDENTIFY_KEEP_UNSUPPORTED))
    p.identify.mockResolvedValueOnce(null).mockResolvedValueOnce(12)
    expect(await mod.matchVeinModuleEmployee(p, 'emp-1')).toEqual({ id: 12, record: null })
    expect(snapshotVeinLines()).toContain('PC VEIN KEEP UNSUPPORTED')
    p.identify.mockResolvedValueOnce(null).mockResolvedValueOnce(12)
    expect(await mod.matchVeinModuleEmployee(p, 'emp-1')).toEqual({ id: 12, record: null })
    expect(p.identifyKeep).toHaveBeenCalledTimes(1)
    const plainOnly = { identify: vi.fn(async () => null as number | null) }
    plainOnly.identify.mockResolvedValueOnce(null).mockResolvedValueOnce(12)
    expect(await mod.matchVeinModuleEmployee(plainOnly, 'emp-1')).toEqual({ id: 12, record: null })
  })

  it('読み取りの失敗は投げる (素の回も KEEP ALL の回も)', async () => {
    const p = keepPort(null)
    p.identify.mockRejectedValueOnce(new Error('NO_FINGER'))
    await expect(mod.matchVeinModuleEmployee(p, 'emp-1')).rejects.toThrow('NO_FINGER')
    p.identifyKeep.mockRejectedValue(new Error('TIMEOUT'))
    await expect(mod.matchVeinModuleEmployee(p, 'emp-1')).rejects.toThrow('TIMEOUT')
  })
})

// 2 回目 (KEEP ALL) も誰にも当たらなかったら、その撮影をサーバーで本人とだけ比べる
describe('matchVeinModuleEmployee のサーバーの 1:1 (モジュールが誰にも当てなかったとき)', () => {
  const MISS = new Uint8Array([1, 2, 3])
  /** 1 回目は素の照合で不一致、やり直しの KEEP ALL は `kept` (撮影は MISS) */
  function missPort(kept: number | null = null) {
    return {
      identify: vi.fn(async () => null as number | null),
      identifyKeep: vi.fn(async () => ({ id: kept, record: MISS as Uint8Array | null })),
    }
  }
  async function lines(): Promise<string[]> {
    const { snapshotVeinLines } = await import('~/utils/vein-line-log')
    return snapshotVeinLines().split('\n').map(l => l.replace(/^\S+ /, ''))
  }
  beforeEach(() => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 12)])
    api.getVeinAuthLogEnabled.mockResolvedValue({ enabled: false })
  })

  it('★ 2 回とも不一致で、サーバーの 1:1 が通れば本人の枠で通す (撮影は入れ替えに使わない)', async () => {
    api.postVeinVerifyShot.mockResolvedValue({ matched: true, rule: 'A', scores: [60, 62, 77] })
    expect(await mod.matchVeinModuleEmployee(missPort(), 'emp-1')).toEqual({ id: 12, record: null })
    expect(api.postVeinVerifyShot).toHaveBeenCalledWith('emp-1', MISS, 'default')
    expect(await lines()).toContain('PC VEIN SERVER11 OK 12 RULE=A SCORES=60,62,77')
  })

  it('サーバーの 1:1 も外れ・失敗なら不一致。理由を残す', async () => {
    api.postVeinVerifyShot.mockResolvedValueOnce({ matched: false, rule: null, scores: null })
    expect(await mod.matchVeinModuleEmployee(missPort(), 'emp-1')).toBeNull()
    api.postVeinVerifyShot.mockRejectedValueOnce(new Error('API エラー (404)'))
    expect(await mod.matchVeinModuleEmployee(missPort(), 'emp-1')).toBeNull()
    const got = await lines()
    expect(got).toContain('PC VEIN SERVER11 NG 12 RULE=- SCORES=-')
    expect(got).toContain('PC VEIN SERVER11 FAILED 12 API エラー (404)')
  })

  it('★ 最後の回が他人の枠に当たったとき・撮影が無いとき・本人の承認済みの枠が無いときはサーバーに聞かない', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 12), entry('emp-2', 13)])
    expect(await mod.matchVeinModuleEmployee(missPort(13), 'emp-1')).toBeNull()
    const noShot = { identify: vi.fn(async () => null), identifyKeep: vi.fn(async () => ({ id: null, record: null })) }
    expect(await mod.matchVeinModuleEmployee(noShot, 'emp-1')).toBeNull()
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 12, { approved: false })])
    expect(await mod.matchVeinModuleEmployee(missPort(), 'emp-1')).toBeNull()
    expect(api.postVeinVerifyShot).not.toHaveBeenCalled()
  })
})

describe('rotateVeinModuleRecord', () => {
  const REC = new Uint8Array([7, 7])
  const ROTATED = btoa(String.fromCharCode(0xDE, 0xED, 0x01))

  async function lines(): Promise<string[]> {
    const { snapshotVeinLines } = await import('~/utils/vein-line-log')
    return snapshotVeinLines().split('\n').filter(Boolean).map(l => l.replace(/^\S+ /, ''))
  }

  it('★ サーバーで入れ替えて預け、返った記録をその枠に書き戻し、対応表を新しい版 (この端末の記録) にする', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 12, { registeredDeviceId: 'dev-a', source: 'other' })])
    api.rotateVeinModuleDeviceRecord.mockResolvedValue({ employee_id: 'emp-1', record: ROTATED, updated_at: 'v9' })
    const p = port()
    expect(await mod.rotateVeinModuleRecord(p, { id: 12, record: REC }, 'emp-1', 'manager-device')).toBe(true)
    expect(api.rotateVeinModuleDeviceRecord).toHaveBeenCalledWith('emp-1', REC, 'manager-device', undefined)
    expect(db.deleteVeinModuleEntry).toHaveBeenCalledWith('emp-1')
    expect(p.syncWrite).toHaveBeenCalledWith(12, new Uint8Array([0xDE, 0xED, 0x01]))
    expect(db.putVeinModuleEntry).toHaveBeenCalledWith(expect.objectContaining({
      employeeId: 'emp-1', moduleId: 12, updatedAt: 'v9', approved: true, registeredDeviceId: 'dev-a', source: 'own',
    }))
    expect(db.putVeinModuleEntry.mock.calls[0]![0].native).toBeUndefined()
    expect(await lines()).toEqual(['PC VEIN RECORD 12 KIND=rotated'])
  })

  it('撮った記録が無ければ何もしない (撮った記録は既定の鍵で預ける)', async () => {
    api.rotateVeinModuleDeviceRecord.mockResolvedValue({ employee_id: 'emp-1', record: ROTATED, updated_at: 'v9' })
    await mod.rotateVeinModuleRecord(port(), { id: 12, record: REC }, 'emp-1')
    expect(api.rotateVeinModuleDeviceRecord).toHaveBeenCalledWith('emp-1', REC, 'default', undefined)
    const p = port()
    expect(await mod.rotateVeinModuleRecord(p, { id: 12, record: null }, 'emp-1')).toBe(false)
    expect(api.rotateVeinModuleDeviceRecord).toHaveBeenCalledTimes(1)
    expect(p.syncWrite).not.toHaveBeenCalled()
  })

  it('★ 預けられなければ枠も対応表もそのまま。書き戻しに失敗したら対応表から外す (次の用意が書き直す)。投げない', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 12)])
    api.rotateVeinModuleDeviceRecord.mockRejectedValueOnce(new Error('409'))
    let p = port()
    await expect(mod.rotateVeinModuleRecord(p, { id: 12, record: REC }, 'emp-1')).resolves.toBe(false)
    expect(p.syncWrite).not.toHaveBeenCalled()
    expect(db.deleteVeinModuleEntry).not.toHaveBeenCalled()
    api.rotateVeinModuleDeviceRecord.mockResolvedValue({ employee_id: 'emp-1', record: ROTATED, updated_at: 'v9' })
    p = port()
    p.syncWrite.mockRejectedValueOnce(new Error('WRITE_SEQ'))
    // 書きかけで止まった枠は「書き直した」扱い (覚えの確かめを飛ばす)
    await expect(mod.rotateVeinModuleRecord(p, { id: 12, record: REC }, 'emp-1')).resolves.toBe(true)
    expect(db.deleteVeinModuleEntry).toHaveBeenCalledWith('emp-1')
    expect(db.putVeinModuleEntry).not.toHaveBeenCalled()
    expect(await lines()).toEqual(['PC VEIN ROTATE 12 FAILED 409', 'PC VEIN ROTATE 12 FAILED WRITE_SEQ'])
  })

  // 覚えごと読んで送る (Refs ippoan/alc-app#817)
  describe('覚え込みの記録 (VEIN SYNC READ <id> STUDY)', () => {
    const STUDY = new Uint8Array([0x5A, 0x5A, 0x5A])

    function studyPort(read: (id: number) => Promise<Uint8Array | null>) {
      return { ...port(), syncReadStudy: vi.fn(read) }
    }

    it('★ 覚えが読めたら study_record 付きで送り、入れ替えなかった (replaced が空) なら枠を書き直さない', async () => {
      db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 12)])
      api.rotateVeinModuleDeviceRecord.mockResolvedValue({ employee_id: 'emp-1', record: ROTATED, updated_at: 'v8', refine: { learned: 6, accepted: 0, replaced: [], before_pairs: 20, after_pairs: 20 } })
      const p = studyPort(async () => STUDY)
      expect(await mod.rotateVeinModuleRecord(p, { id: 12, record: REC }, 'emp-1')).toBe(false)
      expect(p.syncReadStudy).toHaveBeenCalledWith(12)
      expect(api.rotateVeinModuleDeviceRecord).toHaveBeenCalledWith('emp-1', REC, 'default', STUDY)
      expect(p.syncWrite).not.toHaveBeenCalled()
      expect(db.deleteVeinModuleEntry).not.toHaveBeenCalled()
      expect(db.putVeinModuleEntry).not.toHaveBeenCalled()
      expect(await lines()).toEqual(['PC VEIN REFINE 12 LEARNED=6 ACCEPTED=0 REPLACED=- PAIRS=20->20'])
    })

    it('★ 入れ替えた (replaced が空でない) なら返った記録で枠を書き直し、対応表を新しい版にする', async () => {
      db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 12, { registeredDeviceId: 'dev-a' })])
      api.rotateVeinModuleDeviceRecord.mockResolvedValue({ employee_id: 'emp-1', record: ROTATED, updated_at: 'v9', refine: { learned: 6, accepted: 5, replaced: [3], before_pairs: 20, after_pairs: 24 } })
      const p = studyPort(async () => STUDY)
      await mod.rotateVeinModuleRecord(p, { id: 12, record: REC }, 'emp-1')
      expect(db.deleteVeinModuleEntry).toHaveBeenCalledWith('emp-1')
      expect(p.syncWrite).toHaveBeenCalledWith(12, new Uint8Array([0xDE, 0xED, 0x01]))
      expect(db.putVeinModuleEntry).toHaveBeenCalledWith(expect.objectContaining({ employeeId: 'emp-1', moduleId: 12, updatedAt: 'v9', approved: true, registeredDeviceId: 'dev-a', source: 'own' }))
      expect(await lines()).toEqual(['PC VEIN REFINE 12 LEARNED=6 ACCEPTED=5 REPLACED=3 PAIRS=20->24'])
    })

    it('組の数が無い応答は PAIRS=-->-。複数の位置は , でつなぐ', async () => {
      db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 12)])
      api.rotateVeinModuleDeviceRecord.mockResolvedValue({ employee_id: 'emp-1', record: ROTATED, updated_at: 'v9', refine: { learned: 2, accepted: 2, replaced: [0, 4] } })
      await mod.rotateVeinModuleRecord(studyPort(async () => STUDY), { id: 12, record: REC }, 'emp-1')
      expect(await lines()).toEqual(['PC VEIN REFINE 12 LEARNED=2 ACCEPTED=2 REPLACED=0,4 PAIRS=-->-'])
    })

    it('★ 古いファーム (null) は今までどおり撮った 1 本だけで送り、書き直す', async () => {
      db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 12)])
      api.rotateVeinModuleDeviceRecord.mockResolvedValue({ employee_id: 'emp-1', record: ROTATED, updated_at: 'v9' })
      const p = studyPort(async () => null)
      await mod.rotateVeinModuleRecord(p, { id: 12, record: REC }, 'emp-1')
      expect(api.rotateVeinModuleDeviceRecord).toHaveBeenCalledWith('emp-1', REC, 'default', undefined)
      expect(p.syncWrite).toHaveBeenCalledWith(12, new Uint8Array([0xDE, 0xED, 0x01]))
      expect(await lines()).toEqual(['PC VEIN RECORD 12 KIND=rotated'])
    })

    it('読めなかった回は理由を残し、撮った 1 本だけで送る', async () => {
      db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 12)])
      api.rotateVeinModuleDeviceRecord.mockResolvedValue({ employee_id: 'emp-1', record: ROTATED, updated_at: 'v9' })
      const p = studyPort(async () => { throw new Error('RECORD_BROKEN') })
      await mod.rotateVeinModuleRecord(p, { id: 12, record: REC }, 'emp-1')
      expect(api.rotateVeinModuleDeviceRecord).toHaveBeenCalledWith('emp-1', REC, 'default', undefined)
      expect(await lines()).toEqual(['PC VEIN STUDY 12 FAILED RECORD_BROKEN', 'PC VEIN RECORD 12 KIND=rotated'])
    })

    it('★ 撮った 1 本が無い (素の照合で通った) 回は覚えだけで送る (record は null)。覚えも読めなければ何もしない (Refs ippoan/alc-app#813)', async () => {
      db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 12)])
      api.rotateVeinModuleDeviceRecord.mockResolvedValue({ employee_id: 'emp-1', record: ROTATED, updated_at: 'v9', refine: { learned: 6, accepted: 5, replaced: [3] } })
      const p = studyPort(async () => STUDY)
      expect(await mod.rotateVeinModuleRecord(p, { id: 12, record: null, studyIndex: 3 }, 'emp-1')).toBe(true)
      expect(api.rotateVeinModuleDeviceRecord).toHaveBeenCalledWith('emp-1', null, 'default', STUDY)
      expect(p.syncWrite).toHaveBeenCalledTimes(1)
      api.rotateVeinModuleDeviceRecord.mockClear()
      expect(await mod.rotateVeinModuleRecord(studyPort(async () => null), { id: 12, record: null }, 'emp-1')).toBe(false)
      expect(await mod.rotateVeinModuleRecord(studyPort(async () => { throw new Error('TIMEOUT') }), { id: 12, record: null }, 'emp-1')).toBe(false)
      expect(api.rotateVeinModuleDeviceRecord).not.toHaveBeenCalled()
    })

    it('手入れが先に読んだ覚えを渡されたら読み直さない', async () => {
      db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 12)])
      api.rotateVeinModuleDeviceRecord.mockResolvedValue({ employee_id: 'emp-1', record: ROTATED, updated_at: 'v8', refine: { learned: 6, accepted: 0, replaced: [] } })
      const p = studyPort(async () => STUDY)
      expect(await mod.rotateVeinModuleRecord(p, { id: 12, record: null }, 'emp-1', 'default', { kind: 'ok', study: STUDY })).toBe(false)
      expect(p.syncReadStudy).not.toHaveBeenCalled()
      expect(api.rotateVeinModuleDeviceRecord).toHaveBeenCalledWith('emp-1', null, 'default', STUDY)
    })

    it('覚えを送っても、refine の無い応答 (古いサーバー) と本を抜いた記録は今までどおり書き直す', async () => {
      db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 12)])
      api.rotateVeinModuleDeviceRecord.mockResolvedValueOnce({ employee_id: 'emp-1', record: ROTATED, updated_at: 'v9' })
      let p = studyPort(async () => STUDY)
      await mod.rotateVeinModuleRecord(p, { id: 12, record: REC }, 'emp-1')
      expect(p.syncWrite).toHaveBeenCalledTimes(1)
      api.rotateVeinModuleDeviceRecord.mockResolvedValueOnce({ employee_id: 'emp-1', record: ROTATED, updated_at: 't1', record_kind: 'trimmed', refine: { learned: 6, accepted: 0, replaced: [] } })
      p = studyPort(async () => STUDY)
      await mod.rotateVeinModuleRecord(p, { id: 12, record: REC }, 'emp-1')
      expect(p.syncWrite).toHaveBeenCalledTimes(1)
      expect(db.putVeinModuleEntry).toHaveBeenLastCalledWith(expect.objectContaining({ source: 'trimmed' }))
      expect(await lines()).toEqual(['PC VEIN RECORD 12 KIND=rotated', 'PC VEIN RECORD 12 KIND=trimmed'])
    })
  })
})

describe('用意のときの出どころ', () => {
  it('版が同じで書き直さなくても出どころを対応表に残す (その場で撮った記録はそのまま)', async () => {
    const B64 = btoa(String.fromCharCode(0xDE, 0xED))
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 15)])
    api.getVeinModuleTemplate.mockResolvedValue({ employee_id: 'emp-1', record: B64, updated_at: 'v1', source: 'other' })
    expect(await mod.prepareVeinModuleRecord(port(), 'emp-1')).toBe(15)
    expect(db.putVeinModuleEntry).toHaveBeenLastCalledWith(expect.objectContaining({ employeeId: 'emp-1', source: 'other' }))
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 15, { native: true })])
    expect(await mod.prepareVeinModuleRecord(port(), 'emp-1')).toBe(15)
    expect(db.putVeinModuleEntry.mock.calls.at(-1)![0]).not.toHaveProperty('source')
  })
})

// 認証ログ (Refs ippoan/alc-app-s3#352): 本番の判定はモジュールのまま。照合の後に裏で、撮影と状態をサーバーへ送る
describe('認証ログ (POST /api/vein/auth-shots)', () => {
  const SHOT = new Uint8Array([0xDE, 0xED, 9])

  /** 1 回目の素の照合は不一致 (撮影が無いので送らない)、やり直しの KEEP ALL が `id` */
  function keep(id: number | null, record: Uint8Array | null = SHOT, extra: Record<string, unknown> = {}) {
    return {
      identify: vi.fn(async () => null as number | null),
      identifyKeep: vi.fn(async () => ({ id, record, score: 71, thresholds: [65, 60, 78], firmware: '1.2.3', ...extra })),
    }
  }

  async function lines(): Promise<string[]> {
    const { snapshotVeinLines } = await import('~/utils/vein-line-log')
    return snapshotVeinLines().split('\n').map(l => l.replace(/^\S+ /, ''))
  }

  beforeEach(async () => {
    // 前のテストが裏に回した送信が落ち着いてから始める
    await new Promise(r => setTimeout(r, 10))
    mod.resetVeinAuthLogEnabled()
    api.getVeinAuthLogEnabled.mockReset().mockResolvedValue({ enabled: true })
    api.postVeinAuthShot.mockReset().mockResolvedValue(undefined)
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 12), entry('emp-9', 13)])
  })

  it('★ やり直し (KEEP ALL) の本人: body は employee_id・撮影・モジュールの結果 (slot・hit=self・点数・閾値)・ファームの版・captured_at。結果は変えない', async () => {
    expect(await mod.matchVeinModuleEmployee(keep(12), 'emp-1')).toEqual({ id: 12, record: SHOT })
    await vi.waitFor(() => expect(api.postVeinAuthShot).toHaveBeenCalledTimes(1))
    const [body, scope] = api.postVeinAuthShot.mock.calls[0]!
    expect(body).toMatchObject({
      employee_id: 'emp-1',
      shot: SHOT,
      module: { result: 'IDENTIFIED', slot: 12, hit: 'self', score: 71, thresholds: [65, 60, 78] },
      firmware: '1.2.3',
    })
    expect(Number.isNaN(Date.parse(body.captured_at))).toBe(false)
    expect(scope).toBe('default')
    await vi.waitFor(async () => expect((await lines()).some(l => /^PC VEIN AUTHLOG OK \d+$/.test(l))).toBe(true))
  })

  it('サーバーが返した位置のずれを AUTHLOG の行に付ける', async () => {
    api.postVeinAuthShot.mockResolvedValue({ entry: 7, dx: -6, dy: 3, overlap: 812, overlap0: 344 })
    await mod.matchVeinModuleEmployee(keep(12), 'emp-1')
    await vi.waitFor(async () => expect((await lines()).some(l => /^PC VEIN AUTHLOG OK \d+ SHIFT 7 -6 3 812 344$/.test(l))).toBe(true))
  })

  it('各層が当てた枠 (via / rule / fv_slot / fp_slot / fv_score) も送る (取り違えを後から見分けるため)', async () => {
    const layers = { via: 'FP', rule: null, fvSlot: 10, fpSlot: 12, fvScore: 77 }
    await mod.matchVeinModuleEmployee(keep(12, SHOT, layers), 'emp-1')
    await vi.waitFor(() => expect(api.postVeinAuthShot).toHaveBeenCalled())
    expect(api.postVeinAuthShot.mock.calls[0]![0].module).toMatchObject({ via: 'FP', rule: null, fv_slot: 10, fp_slot: 12, fv_score: 77 })
  })

  it('各層が当てた枠の持ち主を対応表で引いて送る (無い枠は null)', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 12), entry('emp-2', 10)])
    await mod.matchVeinModuleEmployee(keep(12, SHOT, { fvSlot: 12, fpSlot: 10 }), 'emp-1')
    await vi.waitFor(() => expect(api.postVeinAuthShot).toHaveBeenCalledTimes(1))
    expect(api.postVeinAuthShot.mock.calls[0]![0].module).toMatchObject({ fv_employee_id: 'emp-1', fp_employee_id: 'emp-2' })

    api.postVeinAuthShot.mockClear()
    await mod.matchVeinModuleEmployee(keep(12, SHOT, { fvSlot: 99, fpSlot: null }), 'emp-1')
    await vi.waitFor(() => expect(api.postVeinAuthShot).toHaveBeenCalledTimes(1))
    expect(api.postVeinAuthShot.mock.calls[0]![0].module).toMatchObject({ fv_employee_id: null, fp_employee_id: null })
  })

  it('対応表が読めないときも持ち主を null にして認証ログは送る', async () => {
    db.loadVeinModuleEntries.mockResolvedValueOnce([entry('emp-1', 12)]).mockRejectedValueOnce(new Error('idb'))
    await mod.matchVeinModuleEmployee(keep(12, SHOT, { fvSlot: 12, fpSlot: 10 }), 'emp-1')
    await vi.waitFor(() => expect(api.postVeinAuthShot).toHaveBeenCalledTimes(1))
    expect(api.postVeinAuthShot.mock.calls[0]![0].module).toMatchObject({ fv_employee_id: null, fp_employee_id: null })
  })

  it('★ 他人の枠: hit=other、本番は不一致のまま。不一致: result=NOMATCH・slot=null・hit=none。点数・閾値・ファームが無ければ null', async () => {
    expect(await mod.matchVeinModuleEmployee(keep(13), 'emp-1', undefined, () => {}, 'manager-device')).toBeNull()
    // 1 回目の素の照合は撮影が無いので送らない: やり直しの 1 回だけ
    await vi.waitFor(() => expect(api.postVeinAuthShot).toHaveBeenCalledTimes(1))
    expect(api.postVeinAuthShot.mock.calls[0]![0].module).toMatchObject({ result: 'IDENTIFIED', slot: 13, hit: 'other' })
    expect(api.postVeinAuthShot.mock.calls[0]![1]).toBe('manager-device')

    api.postVeinAuthShot.mockClear()
    const miss = keep(null, SHOT, { score: undefined, thresholds: undefined, firmware: undefined })
    expect(await mod.matchVeinModuleEmployee(miss, 'emp-1', undefined, () => {})).toBeNull()
    await vi.waitFor(() => expect(api.postVeinAuthShot).toHaveBeenCalledTimes(1))
    const body = api.postVeinAuthShot.mock.calls[0]![0]
    expect(body.module).toEqual({ result: 'NOMATCH', slot: null, hit: 'none', score: null, thresholds: null, via: null, rule: null, fv_slot: null, fp_slot: null, fv_score: null, fv_employee_id: null, fp_employee_id: null })
    expect(body.firmware).toBeNull()
  })

  it('★ enabled=false (対象外のテナント) は送らない。問い合わせは 1 度だけ', async () => {
    api.getVeinAuthLogEnabled.mockResolvedValue({ enabled: false })
    await mod.matchVeinModuleEmployee(keep(12), 'emp-1')
    await mod.matchVeinModuleEmployee(keep(12), 'emp-1')
    await new Promise(r => setTimeout(r, 20))
    expect(api.getVeinAuthLogEnabled).toHaveBeenCalledTimes(1)
    expect(api.postVeinAuthShot).not.toHaveBeenCalled()
  })

  it('enabled の問い合わせが失敗したら false 扱い (送らない・投げない)', async () => {
    api.getVeinAuthLogEnabled.mockRejectedValue(new Error('network'))
    expect(await mod.matchVeinModuleEmployee(keep(12), 'emp-1')).toEqual({ id: 12, record: SHOT })
    await new Promise(r => setTimeout(r, 20))
    expect(api.postVeinAuthShot).not.toHaveBeenCalled()
  })

  it('撮った記録が無い (古いファーム) ときは送らない', async () => {
    expect(await mod.matchVeinModuleEmployee(keep(12, null), 'emp-1')).toEqual({ id: 12, record: null })
    await new Promise(r => setTimeout(r, 20))
    expect(api.postVeinAuthShot).not.toHaveBeenCalled()
  })

  it('★ 送信が失敗しても投げず、照合の結果は変えない。診断ログに FAILED を 1 行 (生体データは載せない)', async () => {
    api.postVeinAuthShot.mockRejectedValue(new Error('API エラー (500)'))
    expect(await mod.matchVeinModuleEmployee(keep(12), 'emp-1')).toEqual({ id: 12, record: SHOT })
    await vi.waitFor(async () => expect((await lines()).some(l => l === 'PC VEIN AUTHLOG FAILED API エラー (500)')).toBe(true))
    expect((await lines()).join('\n')).not.toContain(btoa(String.fromCharCode(...SHOT)))
  })
})

// 素の照合で当たった回は、モジュールが照合の撮影を当たった枠の覚えの位置 k に書く。照合の直後には読まず、
// 手入れ (utils/vein-tend-queue) が覚えを読んで study_record + study_index で送る (Refs ippoan/alc-app#813)
describe('素の照合の認証ログ (覚えから送る、Refs ippoan/alc-app#813)', () => {
  const STUDY = new Uint8Array([0x5A, 0x5A])
  const FIELDS = { score: 71, thresholds: [65, 60, 78], via: 'FV' as const, rule: 'A', fvSlot: 13, fpSlot: 12, fvScore: null }

  function plainPort(...hits: Array<number | null>) {
    const lastMatch = ref<(typeof FIELDS & { studyIndex: number | null }) | null>(null)
    const identify = vi.fn(async (_onAgain?: () => void) => null as number | null)
    for (const h of hits) {
      identify.mockImplementationOnce(async () => {
        lastMatch.value = { ...FIELDS, studyIndex: h === null ? null : 3 }
        return h
      })
    }
    return { identify, identifyKeep: vi.fn(), lastMatch, deviceInfo: ref({ ver: '1.2.3' }) }
  }

  function item(overrides: Partial<import('~/utils/vein-module').VeinAuthLogItem> = {}): import('~/utils/vein-module').VeinAuthLogItem {
    return { studyIndex: 3, module: { result: 'IDENTIFIED', slot: 13, hit: 'self', score: 71, thresholds: null }, captured_at: '2026-12-08T00:00:00.000Z', firmware: '1.2.3', generation: 0, ...overrides }
  }

  async function lines(): Promise<string[]> {
    const { snapshotVeinLines } = await import('~/utils/vein-line-log')
    return snapshotVeinLines().split('\n').filter(Boolean).map(l => l.replace(/^\S+ /, ''))
  }

  beforeEach(() => {
    mod.resetVeinAuthLogEnabled()
    api.getVeinAuthLogEnabled.mockReset().mockResolvedValue({ enabled: true })
    api.postVeinAuthShot.mockReset().mockResolvedValue(undefined)
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 12), entry('emp-9', 13)])
  })

  it('★ 1:1 の 1 回目で本人に当たったら、その場では送らず認証ログの件 (覚えの位置・結果・ファーム・世代) を付けて返す', async () => {
    const p = plainPort(12)
    const got = await mod.matchVeinModuleEmployee(p, 'emp-1')
    expect(got).toEqual({
      id: 12,
      record: null,
      studyIndex: 3,
      authLog: {
        studyIndex: 3,
        module: { result: 'IDENTIFIED', slot: 12, hit: 'self', score: 71, thresholds: [65, 60, 78], via: 'FV', rule: 'A', fv_slot: 13, fp_slot: 12, fv_score: null, fv_employee_id: 'emp-9', fp_employee_id: 'emp-1' },
        captured_at: expect.any(String),
        firmware: '1.2.3',
        generation: 0,
      },
    })
    expect(Number.isNaN(Date.parse(got!.authLog!.captured_at))).toBe(false)
    await new Promise(r => setTimeout(r, 20))
    expect(api.postVeinAuthShot).not.toHaveBeenCalled()
    expect(p.identifyKeep).not.toHaveBeenCalled()
  })

  it('覚えの位置が読めない回は件を作らない (NO_INDEX)。送らないテナントは何も残さない。名乗りの無い port はファームを null に', async () => {
    const p = plainPort(12)
    p.identify.mockReset().mockImplementationOnce(async () => {
      p.lastMatch.value = { ...FIELDS, studyIndex: null }
      return 12
    })
    expect(await mod.matchVeinModuleEmployee(p, 'emp-1')).toEqual({ id: 12, record: null, studyIndex: null, authLog: null })
    expect(await lines()).toEqual(['PC VEIN AUTHLOG SKIP NO_INDEX'])
    const { deviceInfo: _, ...noDevice } = plainPort(12)
    expect((await mod.matchVeinModuleEmployee(noDevice, 'emp-1'))!.authLog!.firmware).toBeNull()
    mod.resetVeinAuthLogEnabled()
    api.getVeinAuthLogEnabled.mockResolvedValue({ enabled: false })
    expect((await mod.matchVeinModuleEmployee(plainPort(12), 'emp-1'))!.authLog).toBeNull()
    expect(await lines()).toEqual(['PC VEIN AUTHLOG SKIP NO_INDEX'])
  })

  it('★ 1:N は素の照合だけ。承認済みの枠に当たった回を、当たった人の認証ログの件として onAuthLog に渡す (送るのは手入れ)', async () => {
    const p = plainPort(13)
    const onAuthLog = vi.fn()
    const onAgain = vi.fn()
    expect(await mod.identifyVeinModuleAnyone(p, onAgain, () => {}, 'manager-device', onAuthLog)).toBe(13)
    expect(p.identify).toHaveBeenCalledWith(onAgain)
    expect(p.identifyKeep).not.toHaveBeenCalled()
    expect(onAuthLog).toHaveBeenCalledWith('emp-9', { id: 13, record: null, studyIndex: 3, authLog: expect.objectContaining({ studyIndex: 3, module: expect.objectContaining({ slot: 13, hit: 'self' }) }) })
    expect(api.postVeinAuthShot).not.toHaveBeenCalled()
  })

  it('★ 1:N: 不一致は 1 回やり直して null。対応表に無い・未承認の枠・位置が読めない回・送らないテナントは渡さない', async () => {
    const onAuthLog = vi.fn()
    const miss = plainPort(null, null)
    expect(await mod.identifyVeinModuleAnyone(miss, undefined, () => {}, 'default', onAuthLog)).toBeNull()
    expect(miss.identify).toHaveBeenCalledTimes(2)
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 12, { approved: false })])
    expect(await mod.identifyVeinModuleAnyone(plainPort(12), undefined, () => {}, 'default', onAuthLog)).toBe(12)
    expect(await mod.identifyVeinModuleAnyone(plainPort(14), undefined, () => {}, 'default', onAuthLog)).toBe(14)
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 12)])
    expect(await mod.identifyVeinModuleAnyone({ identify: vi.fn(async () => 12) }, undefined, () => {}, 'default', onAuthLog)).toBe(12)
    expect(await mod.identifyVeinModuleAnyone({ identify: vi.fn(async () => 12) })).toBe(12)
    mod.resetVeinAuthLogEnabled()
    api.getVeinAuthLogEnabled.mockResolvedValue({ enabled: false })
    expect(await mod.identifyVeinModuleAnyone(plainPort(12), undefined, () => {}, 'default', onAuthLog)).toBe(12)
    expect(onAuthLog).not.toHaveBeenCalled()
  })

  it('★ 預けた枠に別の人の 1:1 が他人当たりしたら、その枠の認証ログの件は送らない (モジュールが覚えに別の指を書いたため。REWRITTEN)', async () => {
    // A (emp-9) が 1:N で枠 13 に当たり、覚えの位置 3 の件を預けた
    const onAuthLog = vi.fn()
    expect(await mod.identifyVeinModuleAnyone(plainPort(13), undefined, () => {}, 'default', onAuthLog)).toBe(13)
    const item = onAuthLog.mock.calls[0]![1].authLog as import('~/utils/vein-module').VeinAuthLogItem
    // B (emp-1) の 1:1: 1 回目は A の枠 13 に他人当たり、やり直しで自分の枠 12
    const b = plainPort(13)
    b.identifyKeep.mockResolvedValueOnce({ id: 12, record: new Uint8Array([1]) })
    expect(await mod.matchVeinModuleEmployee(b, 'emp-1')).toEqual({ id: 12, record: new Uint8Array([1]) })
    expect(mod.veinSlotGeneration(13)).toBe(item.generation + 1)
    const p = { ...port(), syncReadStudy: vi.fn(async () => STUDY) }
    expect(await mod.sendVeinStudyAuthShots(p, 13, 'emp-9', [item])).toBeUndefined()
    expect(p.syncReadStudy).not.toHaveBeenCalled()
    expect(api.postVeinAuthShot.mock.calls.filter(c => 'study_record' in c[0])).toHaveLength(0)
    expect(await lines()).toContain('PC VEIN AUTHLOG SKIP REWRITTEN 13')
  })

  it('★ 預けた後に枠が書き直され、画面を読み込み直しても、世代は戻るので REWRITTEN で送らない (sessionStorage)', async () => {
    const onAuthLog = vi.fn()
    expect(await mod.identifyVeinModuleAnyone(plainPort(13), undefined, () => {}, 'default', onAuthLog)).toBe(13)
    const item = onAuthLog.mock.calls[0]![1].authLog as import('~/utils/vein-module').VeinAuthLogItem
    mod.noteVeinModuleRecord(13, 'rotated')
    expect(JSON.parse(sessionStorage.getItem('alc-vein-slot-generations')!)).toEqual([[13, item.generation + 1]])
    // 読み込み直し
    vi.resetModules()
    mod = await import('~/utils/vein-module')
    expect(mod.veinSlotGeneration(13)).toBe(item.generation + 1)
    expect(mod.veinSlotGeneration(12)).toBe(0)
    const p = { ...port(), syncReadStudy: vi.fn(async () => STUDY) }
    expect(await mod.sendVeinStudyAuthShots(p, 13, 'emp-9', [item])).toBeUndefined()
    expect(p.syncReadStudy).not.toHaveBeenCalled()
    expect(await lines()).toContain('PC VEIN AUTHLOG SKIP REWRITTEN 13')
  })

  it('枠の世代の読み戻し: 壊れた値・形の違う値・sessionStorage が無い (SSR) ときは 0 から始め、書けなくても投げない', async () => {
    for (const bad of ['{', '{"13":1}', '[[13]]', '[[13,"1"]]', '[13]']) {
      sessionStorage.setItem('alc-vein-slot-generations', bad)
      vi.resetModules()
      mod = await import('~/utils/vein-module')
      expect(mod.veinSlotGeneration(13)).toBe(0)
    }
    vi.stubGlobal('sessionStorage', undefined)
    try {
      vi.resetModules()
      mod = await import('~/utils/vein-module')
      expect(mod.veinSlotGeneration(13)).toBe(0)
      mod.noteVeinModuleRecord(13, 'rotated')
      expect(mod.veinSlotGeneration(13)).toBe(1)
    }
    finally {
      vi.unstubAllGlobals()
    }
  })

  /** 1:N の照合を 1 回ずつ返す port。`learned` はモジュールが覚えに書いた枠 (`lastMatch.learnedSlot`) */
  function learnPort(...hits: Array<{ id: number | null, learned: number | null }>) {
    const lastMatch = ref<(typeof FIELDS & { studyIndex: number | null, learnedSlot: number | null }) | null>(null)
    const identify = vi.fn(async (_onAgain?: () => void) => null as number | null)
    for (const h of hits) {
      identify.mockImplementationOnce(async () => {
        lastMatch.value = { ...FIELDS, studyIndex: h.id === null ? null : 3, learnedSlot: h.learned }
        return h.id
      })
    }
    return { identify, lastMatch, deviceInfo: ref({ ver: '1.2.3' }) }
  }

  it('★ 1:N: 不一致でもモジュールが覚えに書いた枠は、その枠の持ち主と枠を onStudyTouched に渡す (やり直しの回も)', async () => {
    const onAuthLog = vi.fn()
    const onStudyTouched = vi.fn()
    const p = learnPort({ id: null, learned: 13 }, { id: null, learned: null })
    expect(await mod.identifyVeinModuleAnyone(p, undefined, () => {}, 'default', onAuthLog, onStudyTouched)).toBeNull()
    expect(onStudyTouched.mock.calls).toEqual([['emp-9', 13]])
    expect(onAuthLog).not.toHaveBeenCalled()
  })

  it('★ 1:N: 当たった回は、認証ログを渡せればそちら (手入れが同じ仕事で覚えを確かめる)。渡せない回は onStudyTouched', async () => {
    const onAuthLog = vi.fn()
    const onStudyTouched = vi.fn()
    expect(await mod.identifyVeinModuleAnyone(learnPort({ id: 13, learned: 13 }), undefined, () => {}, 'default', onAuthLog, onStudyTouched)).toBe(13)
    expect(onAuthLog).toHaveBeenCalledTimes(1)
    expect(onStudyTouched).not.toHaveBeenCalled()
    mod.resetVeinAuthLogEnabled()
    api.getVeinAuthLogEnabled.mockResolvedValue({ enabled: false })
    expect(await mod.identifyVeinModuleAnyone(learnPort({ id: 13, learned: 13 }), undefined, () => {}, 'default', onAuthLog, onStudyTouched)).toBe(13)
    expect(onAuthLog).toHaveBeenCalledTimes(1)
    expect(onStudyTouched.mock.calls).toEqual([['emp-9', 13]])
  })

  it('1:N: 覚えに書かなかった回・持ち主のいない枠は onStudyTouched に渡さない', async () => {
    const onStudyTouched = vi.fn()
    expect(await mod.identifyVeinModuleAnyone(learnPort({ id: null, learned: 40 }, { id: null, learned: null }), undefined, () => {}, 'default', vi.fn(), onStudyTouched)).toBeNull()
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 12, { approved: false })])
    expect(await mod.identifyVeinModuleAnyone(learnPort({ id: 12, learned: null }), undefined, () => {}, 'default', vi.fn(), onStudyTouched)).toBe(12)
    expect(onStudyTouched).not.toHaveBeenCalled()
  })

  describe('reportVeinMatchEvent (照合 1 回の結果を日報のために預ける、Refs ippoan/alc-app#813)', () => {
    const flush = () => new Promise(r => setTimeout(r, 0))
    const FULL = { ...FIELDS, threshold: 68, studyIndex: 3, learnedSlot: 13, gray: 61, ir: 62, frames: 1, xg: 1018, bh: 1760, bl: 323, identMs: 186 }

    it('★ 1:N の照合のたびに、結果の項目と当たった枠の持ち主を送る (値の無い項目は送らない)。不一致も送る', async () => {
      api.postVeinMatchEvent.mockClear()
      const p = learnPort({ id: null, learned: null }, { id: 13, learned: 13 })
      p.identify.mockReset()
        .mockImplementationOnce(async () => { p.lastMatch.value = { ...FIELDS, score: 0, via: 'FP', rule: null, fvSlot: 0, fpSlot: 18, fvScore: null, studyIndex: null, learnedSlot: null }; return null })
        .mockImplementationOnce(async () => { p.lastMatch.value = FULL; return 13 })
      expect(await mod.identifyVeinModuleAnyone(p, undefined, () => {}, 'manager-device')).toBe(13)
      await flush()
      const sent = api.postVeinMatchEvent.mock.calls.map(c => c[0])
      expect(sent).toEqual([
        { mode: 'identify', result: 'NOMATCH', captured_at: expect.any(String), via: 'FP', score: 0, thresholds: [65, 60, 78], fv_slot: 0, fp_slot: 18, firmware: '1.2.3', page_url: expect.any(String) },
        { mode: 'identify', result: 'IDENTIFIED', captured_at: expect.any(String), slot: 13, slot_employee_id: 'emp-9', via: 'FV', rule: 'A', score: 71, threshold: 68, thresholds: [65, 60, 78], fv_slot: 13, fp_slot: 12, learned_slot: 13, gray: 61, ir: 62, frames: 1, xg: 1018, bh: 1760, bl: 323, ident_ms: 186, firmware: '1.2.3', page_url: expect.any(String) },
      ])
      expect(api.postVeinMatchEvent.mock.calls[0]![1]).toBe('manager-device')
    })

    it('★ 1:1 は本人を expected_employee_id に載せる (撮って照合する回も)', async () => {
      api.postVeinMatchEvent.mockClear()
      const p = plainPort(null)
      p.identifyKeep.mockResolvedValueOnce({ id: 12, record: new Uint8Array([1]) })
      expect(await mod.matchVeinModuleEmployee(p, 'emp-1')).toEqual({ id: 12, record: new Uint8Array([1]) })
      await flush()
      expect(api.postVeinMatchEvent.mock.calls.map(c => [c[0].mode, c[0].expected_employee_id, c[0].result, c[0].slot])).toEqual([
        ['verify', 'emp-1', 'NOMATCH', undefined],
        ['verify', 'emp-1', 'IDENTIFIED', 12],
      ])
    })

    it('投げない: 送れなければ診断ログ 1 行。lastMatch を持たない port は送らない', async () => {
      api.postVeinMatchEvent.mockClear().mockRejectedValueOnce(new Error('503'))
      mod.reportVeinMatchEvent(learnPort(), 'identify', null, null)
      expect(api.postVeinMatchEvent).not.toHaveBeenCalled()
      const p = learnPort()
      p.lastMatch.value = { ...FULL }
      mod.reportVeinMatchEvent(p, 'identify', null, 40)
      await flush()
      expect(api.postVeinMatchEvent.mock.calls[0]![0]).toMatchObject({ slot: 40 })
      expect(api.postVeinMatchEvent.mock.calls[0]![0]).not.toHaveProperty('slot_employee_id')
      expect(await lines()).toContain('PC VEIN MATCHEVENT FAILED 503')
      mod.reportVeinMatchEvent({ identify: vi.fn() }, 'identify', null, null)
      await flush()
      expect(api.postVeinMatchEvent).toHaveBeenCalledTimes(1)
      const { deviceInfo: _, ...noDevice } = learnPort()
      noDevice.lastMatch.value = { ...FULL }
      mod.reportVeinMatchEvent(noDevice, 'identify', null, null)
      await flush()
      expect(api.postVeinMatchEvent.mock.calls[1]![0]).not.toHaveProperty('firmware')
    })

    it('★ 照合を始めた画面 (setVeinMatchScreen) と、照合した時点の URL (path + query) を載せる (Refs ippoan/alc-app#953)', async () => {
      api.postVeinMatchEvent.mockClear()
      const p = learnPort()
      p.lastMatch.value = { ...FULL }
      mod.setVeinMatchScreen('kiosk')
      mod.reportVeinMatchEvent(p, 'identify', null, null)
      mod.setVeinMatchScreen(null)
      mod.reportVeinMatchEvent(p, 'identify', null, null)
      await flush()
      const [withScreen, without] = api.postVeinMatchEvent.mock.calls.map(c => c[0])
      expect(withScreen).toMatchObject({ screen: 'kiosk', page_url: location.pathname + location.search })
      expect(without).not.toHaveProperty('screen')
      expect(without).toHaveProperty('page_url', location.pathname + location.search)
    })

    it('★ 照合を始めるたびに既定のカメラで 1 枚撮り、上げた URL を photo_url に載せる (1:N・不一致の回も)', async () => {
      api.postVeinMatchEvent.mockClear()
      const blobs = [new Blob(['a']), new Blob(['b'])]
      snap.captureCameraPhoto.mockReset().mockResolvedValueOnce(blobs[0]!).mockResolvedValueOnce(blobs[1]!)
      api.uploadFacePhoto.mockReset().mockResolvedValueOnce('r2://alc-media/t/a.jpg').mockResolvedValueOnce('r2://alc-media/t/b.jpg')
      const p = learnPort({ id: null, learned: null }, { id: 13, learned: 13 })
      p.identify.mockReset()
        .mockImplementationOnce(async () => { p.lastMatch.value = { ...FULL }; return null })
        .mockImplementationOnce(async () => { p.lastMatch.value = { ...FULL }; return 13 })
      expect(await mod.identifyVeinModuleAnyone(p, undefined, () => {}, 'manager-device')).toBe(13)
      await flush()
      expect(snap.captureCameraPhoto).toHaveBeenCalledTimes(2)
      expect(api.uploadFacePhoto.mock.calls).toEqual([[blobs[0], 'manager-device'], [blobs[1], 'manager-device']])
      expect(api.postVeinMatchEvent.mock.calls.map(c => [c[0].result, c[0].photo_url])).toEqual([
        ['NOMATCH', 'r2://alc-media/t/a.jpg'],
        ['IDENTIFIED', 'r2://alc-media/t/b.jpg'],
      ])
    })

    it('★ 1:1 (素の照合・撮って照合する回) も写真を載せる', async () => {
      api.postVeinMatchEvent.mockClear()
      snap.captureCameraPhoto.mockReset().mockImplementation(async () => new Blob(['x']))
      api.uploadFacePhoto.mockReset().mockResolvedValue('r2://alc-media/t/x.jpg')
      const p = plainPort(null)
      p.identifyKeep.mockResolvedValueOnce({ id: 12, record: new Uint8Array([1]) })
      await mod.matchVeinModuleEmployee(p, 'emp-1')
      await flush()
      expect(api.postVeinMatchEvent.mock.calls.map(c => [c[0].result, c[0].photo_url])).toEqual([
        ['NOMATCH', 'r2://alc-media/t/x.jpg'],
        ['IDENTIFIED', 'r2://alc-media/t/x.jpg'],
      ])
    })

    it('★ 登録した出どころ (setVeinMatchPhotoSource) があればそこから撮り、既定のカメラは開かない。失敗は写真なし。null で既定に戻す', async () => {
      api.postVeinMatchEvent.mockClear()
      snap.captureCameraPhoto.mockReset().mockResolvedValue(null)
      api.uploadFacePhoto.mockReset().mockResolvedValue('r2://alc-media/t/s.jpg')
      const blob = new Blob(['s'])
      const source = vi.fn().mockResolvedValueOnce(blob).mockRejectedValueOnce(new Error('NotReadableError'))
      mod.setVeinMatchPhotoSource(source)
      const run = async () => {
        const p = learnPort()
        p.identify.mockReset().mockImplementationOnce(async () => { p.lastMatch.value = { ...FULL }; return 13 })
        await mod.identifyVeinModuleAnyone(p)
        await flush()
      }
      await run()
      await run()
      expect(source).toHaveBeenCalledTimes(2)
      expect(snap.captureCameraPhoto).not.toHaveBeenCalled()
      expect(api.uploadFacePhoto).toHaveBeenCalledTimes(1)
      mod.setVeinMatchPhotoSource(null)
      await run()
      expect(snap.captureCameraPhoto).toHaveBeenCalledTimes(1)
      expect(api.postVeinMatchEvent.mock.calls.map(c => c[0].photo_url)).toEqual(['r2://alc-media/t/s.jpg', undefined, undefined])
    })

    it('URL は 300 文字で切り、location が無い所では載せない', async () => {
      api.postVeinMatchEvent.mockClear()
      const p = learnPort()
      p.lastMatch.value = { ...FULL }
      vi.stubGlobal('location', { pathname: '/', search: `?q=${'x'.repeat(400)}` })
      mod.reportVeinMatchEvent(p, 'identify', null, null)
      vi.stubGlobal('location', undefined)
      mod.reportVeinMatchEvent(p, 'identify', null, null)
      vi.unstubAllGlobals()
      await flush()
      const [long, none] = api.postVeinMatchEvent.mock.calls.map(c => c[0])
      expect(long!.page_url).toHaveLength(300)
      expect(long!.page_url!.startsWith('/?q=xxx')).toBe(true)
      expect(none).not.toHaveProperty('page_url')
    })
  })

  it('1:N: やり直しの合図・認証ログの受け手を渡さなくても動く (既定は何もしない)', async () => {
    expect(await mod.identifyVeinModuleAnyone(learnPort({ id: null, learned: 13 }, { id: 13, learned: 13 }))).toBe(13)
    expect(await mod.identifyVeinModuleAnyone(plainPort(null, 13))).toBe(13)
    expect(await mod.identifyVeinModuleAnyone(plainPort(null, null))).toBeNull()
  })

  describe('sendVeinStudyAuthShots (手入れが覚えを 1 回読んで送る)', () => {
    function studyPort(read: (id: number) => Promise<Uint8Array | null> = async () => STUDY) {
      return { ...port(), syncReadStudy: vi.fn(read) }
    }

    it('★ 覚えを 1 回だけ読み、件ごとに study_record + study_index で送る (撮影の shot は載せない)。読んだ覚えを返す', async () => {
      const p = studyPort()
      const read = await mod.sendVeinStudyAuthShots(p, 13, 'emp-9', [item(), item({ studyIndex: 5 })], 'manager-device')
      expect(read).toEqual({ kind: 'ok', study: STUDY })
      expect(p.syncReadStudy).toHaveBeenCalledTimes(1)
      expect(p.syncReadStudy).toHaveBeenCalledWith(13)
      expect(api.postVeinAuthShot).toHaveBeenCalledTimes(2)
      const [body, scope] = api.postVeinAuthShot.mock.calls[0]!
      expect(body).toEqual({ employee_id: 'emp-9', study_record: STUDY, study_index: 3, module: item().module, firmware: '1.2.3', captured_at: '2026-12-08T00:00:00.000Z' })
      expect(body).not.toHaveProperty('shot')
      expect(scope).toBe('manager-device')
      expect(api.postVeinAuthShot.mock.calls[1]![0]).toMatchObject({ study_index: 5 })
      const got = await lines()
      expect(got.filter(l => /^PC VEIN AUTHLOG OK \d+ STUDY 3$/.test(l))).toHaveLength(1)
      expect(got.filter(l => /^PC VEIN AUTHLOG OK \d+ STUDY 5$/.test(l))).toHaveLength(1)
    })

    it('★ 預けた後に枠が書き直された件は送らない (REWRITTEN)。全部捨てたら覚えも読まない', async () => {
      const p = studyPort()
      mod.noteVeinModuleRecord(13, 'rotated')
      expect(mod.veinSlotGeneration(13)).toBe(1)
      expect(await mod.sendVeinStudyAuthShots(p, 13, 'emp-9', [item({ generation: 0 })])).toBeUndefined()
      expect(p.syncReadStudy).not.toHaveBeenCalled()
      expect(api.postVeinAuthShot).not.toHaveBeenCalled()
      await mod.sendVeinStudyAuthShots(p, 13, 'emp-9', [item({ generation: 0, studyIndex: 2 }), item({ generation: 1 })])
      expect(api.postVeinAuthShot).toHaveBeenCalledTimes(1)
      expect(api.postVeinAuthShot.mock.calls[0]![0]).toMatchObject({ study_index: 3 })
      expect((await lines()).filter(l => l === 'PC VEIN AUTHLOG SKIP REWRITTEN 13')).toHaveLength(2)
    })

    it('覚えが読めなければ送らない (NO_STUDY)。読んだ結果は返す', async () => {
      expect(await mod.sendVeinStudyAuthShots(port(), 13, 'emp-9', [item()])).toEqual({ kind: 'unsupported' })
      expect(await mod.sendVeinStudyAuthShots(studyPort(async () => { throw new Error('TIMEOUT') }), 13, 'emp-9', [item()])).toEqual({ kind: 'failed', reason: 'TIMEOUT' })
      expect(api.postVeinAuthShot).not.toHaveBeenCalled()
      expect((await lines()).filter(l => l === 'PC VEIN AUTHLOG SKIP NO_STUDY')).toHaveLength(2)
    })

    it('送らないテナントは読まずに何もしない。送信の失敗は FAILED を残して次の件へ (投げない・生体データは載せない)', async () => {
      api.getVeinAuthLogEnabled.mockResolvedValue({ enabled: false })
      const p = studyPort()
      expect(await mod.sendVeinStudyAuthShots(p, 13, 'emp-9', [item()])).toBeUndefined()
      expect(p.syncReadStudy).not.toHaveBeenCalled()
      mod.resetVeinAuthLogEnabled()
      api.getVeinAuthLogEnabled.mockResolvedValue({ enabled: true })
      api.postVeinAuthShot.mockRejectedValueOnce(new Error('API エラー (500)'))
      await mod.sendVeinStudyAuthShots(p, 13, 'emp-9', [item(), item({ studyIndex: 4 })])
      expect(api.postVeinAuthShot).toHaveBeenCalledTimes(2)
      const got = await lines()
      expect(got).toContain('PC VEIN AUTHLOG FAILED API エラー (500)')
      expect(got.join('\n')).not.toContain(btoa(String.fromCharCode(...STUDY)))
    })
  })

  it('★ 枠の書き込みの世代は、用意・同期・入れ替え・消去・覚えの書き直しのたびに進む (枠ごと)', async () => {
    const B64 = btoa(String.fromCharCode(0xDE, 0xED))
    expect(mod.veinSlotGeneration(10)).toBe(0)
    // 用意 (書く)
    db.loadVeinModuleEntries.mockResolvedValue([])
    api.getVeinModuleTemplate.mockResolvedValue({ employee_id: 'emp-1', record: B64, updated_at: 'v2' })
    expect(await mod.prepareVeinModuleRecord(port(), 'emp-1')).toBe(10)
    const g1 = mod.veinSlotGeneration(10)
    expect(g1).toBeGreaterThan(0)
    // 覚えの書き直し
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 10)])
    await mod.relearnVeinModuleSlot(port(), 10)
    const g2 = mod.veinSlotGeneration(10)
    expect(g2).toBeGreaterThan(g1)
    // 入れ替え (書きかけで落ちても進む)
    api.rotateVeinModuleDeviceRecord.mockResolvedValue({ employee_id: 'emp-1', record: B64, updated_at: 'v9' })
    const p = port()
    p.syncWrite.mockRejectedValueOnce(new Error('WRITE_SEQ'))
    await mod.rotateVeinModuleRecord(p, { id: 10, record: new Uint8Array([1]) }, 'emp-1')
    const g3 = mod.veinSlotGeneration(10)
    expect(g3).toBeGreaterThan(g2)
    // 消去 (除外された人)
    api.getVeinModuleTemplateOrExclusion.mockResolvedValueOnce({ excluded: true })
    await expect(mod.prepareVeinModuleRecord(port(), 'emp-1')).rejects.toBeInstanceOf(mod.VeinModuleExcludedError)
    expect(mod.veinSlotGeneration(10)).toBeGreaterThan(g3)
    // ほかの枠は進まない
    expect(mod.veinSlotGeneration(11)).toBe(0)
  })
})

describe('warmVeinEmployee (免許証を読んだ時点で社員を引いておく、Refs ippoan/alc-app#813)', () => {
  it('★ 先に引いた人は、照合の後に待たずに返す。引けなくても投げない', async () => {
    api.getEmployeeById.mockResolvedValueOnce(EMP)
    mod.warmVeinEmployee('emp-1', 'manager-device')
    expect(api.getEmployeeById).toHaveBeenCalledWith('emp-1', 'manager-device')
    await new Promise(r => setTimeout(r, 0))
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 12)])
    let resolveRefresh!: (e: ApiEmployee) => void
    api.getEmployeeById.mockReturnValueOnce(new Promise((r) => { resolveRefresh = r }))
    expect(await mod.identifyVeinModuleEmployee(12)).toEqual({ kind: 'hit', employee: EMP })
    resolveRefresh(EMP)
    api.getEmployeeById.mockRejectedValueOnce(new Error('API エラー (500)'))
    expect(() => mod.warmVeinEmployee('emp-2')).not.toThrow()
    await new Promise(r => setTimeout(r, 0))
  })
})

describe('noteVeinEnrollApproval', () => {
  const base = { employee_id: 'emp-honda', updated_at: 'v1', device_record: true }

  it('★ 自動で承認した・しなかった理由を PC VEIN ENROLL APPROVAL で残す (乗務員の ID は出さない)', async () => {
    const { snapshotVeinLines } = await import('~/utils/vein-line-log')
    mod.noteVeinEnrollApproval(12, { ...base, approved: true, auto_approved: true, matched: 6, entries: 6 })
    mod.noteVeinEnrollApproval(13, { ...base, approved: false, matched: 5, entries: 6, auto_approve_blocked: 'near_other', others_people: 1, others_matched: 2 })
    mod.noteVeinEnrollApproval(14, { ...base, approved: false, matched: 2, entries: 6, auto_approve_blocked: 'too_few_matches' })
    mod.noteVeinEnrollApproval(15, { ...base, approved: false, auto_approve_blocked: 'others_check_failed', others_people: 0 })
    const lines = snapshotVeinLines().split('\n').map(l => l.replace(/^\S+ /, ''))
    expect(lines).toEqual([
      'PC VEIN ENROLL APPROVAL 12 AUTO=1 MATCHED=6/6 BLOCKED=- OTHERS=-',
      'PC VEIN ENROLL APPROVAL 13 AUTO=0 MATCHED=5/6 BLOCKED=near_other OTHERS=1/2',
      'PC VEIN ENROLL APPROVAL 14 AUTO=0 MATCHED=2/6 BLOCKED=too_few_matches OTHERS=-',
      'PC VEIN ENROLL APPROVAL 15 AUTO=0 MATCHED=-/- BLOCKED=others_check_failed OTHERS=0/-',
    ])
    expect(snapshotVeinLines()).not.toContain('emp-')
  })

  it('登録の番号 (run) を渡すと、APPROVAL の直後に run= を入れる。後ろの形は変えない (Refs ippoan/alc-app-s3#390)', async () => {
    const { snapshotVeinLines } = await import('~/utils/vein-line-log')
    mod.noteVeinEnrollApproval(12, { ...base, approved: true, matched: 6, entries: 6 }, '0a1b2c3d-0000-4000-8000-000000000001')
    expect(snapshotVeinLines().replace(/^\S+ /, '')).toBe('PC VEIN ENROLL APPROVAL run=0a1b2c3d-0000-4000-8000-000000000001 12 AUTO=1 MATCHED=6/6 BLOCKED=- OTHERS=-')
  })

  it('端末ごとの記録でない (初回の登録) なら何も残さない', async () => {
    const { snapshotVeinLines } = await import('~/utils/vein-line-log')
    mod.noteVeinEnrollApproval(12, { employee_id: 'emp-x', updated_at: 'v1' })
    mod.noteVeinEnrollApproval(12, { employee_id: 'emp-x', updated_at: 'v1', device_record: false })
    expect(snapshotVeinLines()).toBe('')
  })
})

describe('noteVeinEnrollNear', () => {
  it('★ 登録した記録に合格した他の人を、枠に置き換えて PC VEIN ENROLL NEAR で残す (乗務員の ID は出さない)', async () => {
    const { snapshotVeinLines } = await import('~/utils/vein-line-log')
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-honda', 10)])
    await mod.noteVeinEnrollNear(12, [
      { employee_id: 'emp-honda', rule: 'A', scores: [60, 62, 80], coarse: 42 },
      { employee_id: 'emp-elsewhere', rule: null, scores: null, coarse: null },
    ])
    const lines = snapshotVeinLines().split('\n').map(l => l.replace(/^\S+ /, ''))
    expect(lines).toEqual([
      'PC VEIN ENROLL NEAR 12 OTHER=10 RULE=A SCORES=60,62,80 COARSE=42',
      'PC VEIN ENROLL NEAR 12 OTHER=? RULE=- SCORES=- COARSE=-',
    ])
    expect(snapshotVeinLines()).not.toContain('emp-')
  })

  it('登録の番号 (run) を渡すと、NEAR の直後に run= を入れる。後ろの形は変えない (Refs ippoan/alc-app-s3#390)', async () => {
    const { snapshotVeinLines } = await import('~/utils/vein-line-log')
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-honda', 10)])
    await mod.noteVeinEnrollNear(12, [{ employee_id: 'emp-honda', rule: 'A', scores: [60, 62, 80], coarse: 42 }], '0a1b2c3d-0000-4000-8000-000000000001')
    expect(snapshotVeinLines().replace(/^\S+ /, '')).toBe('PC VEIN ENROLL NEAR run=0a1b2c3d-0000-4000-8000-000000000001 12 OTHER=10 RULE=A SCORES=60,62,80 COARSE=42')
  })

  it('無い・空なら何も残さない。対応表が読めなくても相手は ? で残す', async () => {
    const { snapshotVeinLines } = await import('~/utils/vein-line-log')
    await mod.noteVeinEnrollNear(12, undefined)
    await mod.noteVeinEnrollNear(12, [])
    expect(snapshotVeinLines()).toBe('')
    db.loadVeinModuleEntries.mockRejectedValue(new Error('idb'))
    await mod.noteVeinEnrollNear(12, [{ employee_id: 'emp-x', rule: 'C', scores: [1, 2, 3], coarse: 9 }])
    expect(snapshotVeinLines()).toContain('PC VEIN ENROLL NEAR 12 OTHER=? RULE=C SCORES=1,2,3 COARSE=9')
  })
})

describe('readVeinModuleStudy (未対応と失敗を分ける、Refs ippoan/alc-app#813)', () => {
  it('口を持たない port・ファームが null を返したら unsupported', async () => {
    expect(await mod.readVeinModuleStudy(port(), 12)).toEqual({ kind: 'unsupported' })
    expect(await mod.readVeinModuleStudy({ ...port(), syncReadStudy: vi.fn(async () => null) }, 12)).toEqual({ kind: 'unsupported' })
  })

  it('読めたら ok と記録', async () => {
    const study = new Uint8Array([1, 2])
    expect(await mod.readVeinModuleStudy({ ...port(), syncReadStudy: vi.fn(async () => study) }, 12)).toEqual({ kind: 'ok', study })
  })

  it('★ 読み取りの失敗は failed と短い理由 (長い理由は 60 文字で切る)。機体ログには全文', async () => {
    const { snapshotVeinLines } = await import('~/utils/vein-line-log')
    const fail = (msg: string) => ({ ...port(), syncReadStudy: vi.fn(async () => { throw new Error(msg) }) })
    expect(await mod.readVeinModuleStudy(fail('TIMEOUT'), 12)).toEqual({ kind: 'failed', reason: 'TIMEOUT' })
    const long = 'X'.repeat(80)
    expect(await mod.readVeinModuleStudy(fail(long), 12)).toEqual({ kind: 'failed', reason: 'X'.repeat(60) })
    expect(snapshotVeinLines()).toContain(`PC VEIN STUDY 12 FAILED ${long}`)
  })
})

describe('relearnOnHit (照合のときに当たった枠の覚えを確かめて書き直す、Refs ippoan/alc-app#813)', () => {
  const B64 = btoa(String.fromCharCode(0xDE, 0xED))
  const STUDY = new Uint8Array([0x5A])

  async function lines(): Promise<string[]> {
    const { snapshotVeinLines } = await import('~/utils/vein-line-log')
    return snapshotVeinLines().split('\n').filter(Boolean).map(l => l.replace(/^\S+ /, '')).filter(l => l.includes('RELEARN_ON_HIT'))
  }

  function studyPort(read: () => Promise<Uint8Array | null> = async () => STUDY) {
    return { ...port(), syncReadStudy: vi.fn(read) }
  }

  /** 覚えごと書く口も持つ port (新しいファーム) */
  function writePort(write: (id: number, study: Uint8Array) => Promise<boolean> = async () => true) {
    return { ...studyPort(), syncWriteStudy: vi.fn(write) }
  }

  const KEPT = new Uint8Array([0x4B, 0x50])
  const KEPT_B64 = btoa(String.fromCharCode(0x4B, 0x50))
  /** 越えた 1 件・持ち主と合わない 1 件・他人と合う 1 件 */
  const MIXED = [
    { index: 0, owner_pass: true, others: [] },
    { index: 1, owner_pass: false, others: [] },
    { index: 2, owner_pass: true, others: ['emp-2'] },
  ]

  beforeEach(async () => {
    const { clearVeinLines } = await import('~/utils/vein-line-log')
    clearVeinLines()
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 12), entry('emp-2', 13)])
    api.getVeinModuleTemplate.mockResolvedValue({ employee_id: 'emp-1', record: B64, updated_at: 'v2', source: 'own' })
  })

  it('手入れが先に読んだ覚えを渡されたら読み直さない (読めなかった結果も使い回す)', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 12)])
    api.checkVeinModuleStudy.mockResolvedValue({ learned: 1, entries: [{ index: 0, owner_pass: true, others: [] }], kept: 1 })
    const p = { ...port(), syncReadStudy: vi.fn(async () => new Uint8Array([1])) }
    await mod.relearnOnHit(p, 12, 'emp-1', 'default', { kind: 'ok', study: new Uint8Array([7]) })
    expect(p.syncReadStudy).not.toHaveBeenCalled()
    expect(api.checkVeinModuleStudy).toHaveBeenCalledWith('emp-1', new Uint8Array([7]), 'default', expect.anything())
    expect(await mod.relearnOnHit(p, 12, 'emp-1', 'default', { kind: 'failed', reason: 'TIMEOUT' })).toEqual({ kind: 'skip', reason: 'failed' })
    expect(p.syncReadStudy).not.toHaveBeenCalled()
    expect(api.checkVeinModuleStudy).toHaveBeenCalledTimes(1)
  })

  it('枠に持ち主がいなければ何もしない (no_owner)', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([])
    const p = studyPort()
    expect(await mod.relearnOnHit(p, 12, 'emp-1')).toEqual({ kind: 'no_owner' })
    expect(api.checkVeinModuleStudy).not.toHaveBeenCalled()
  })

  it('★ 本人の枠で覚えが全部持ち主の指なら何もしない (clean)', async () => {
    api.checkVeinModuleStudy.mockResolvedValue({ learned: 3, entries: [0, 1, 2].map(index => ({ index, owner_pass: true, others: [] })) })
    const p = studyPort()
    expect(await mod.relearnOnHit(p, 12, 'emp-1', 'manager-device')).toEqual({ kind: 'clean', learned: 3 })
    expect(api.checkVeinModuleStudy).toHaveBeenCalledWith('emp-1', STUDY, 'manager-device', { keep: true, slot: 12 })
    expect(p.syncWrite).not.toHaveBeenCalled()
    expect(await lines()).toEqual(['PC VEIN RELEARN_ON_HIT 12 clean learned=3'])
  })

  it('★ 越えた件の履歴が今の覚えの越えた件数と同じなら書かない (clean)。鍵の既定は default', async () => {
    const kept = { kept: 3, kept_study: KEPT_B64 }
    api.checkVeinModuleStudy.mockResolvedValue({ learned: 3, entries: [0, 1, 2].map(index => ({ index, owner_pass: true, others: [] })), ...kept })
    const p = writePort()
    await mod.relearnOnHit(p, 12, 'emp-1')
    expect(api.checkVeinModuleStudy).toHaveBeenCalledWith('emp-1', STUDY, 'default', { keep: true, slot: 12 })
    expect(p.syncWriteStudy).not.toHaveBeenCalled()
    expect(p.syncWrite).not.toHaveBeenCalled()
    expect(await lines()).toEqual(['PC VEIN RELEARN_ON_HIT 12 clean learned=3'])
  })

  it('★ 越えない件があり、履歴の覚えが返れば覚えごと書く (wrote=study)。版は配っている記録の版', async () => {
    api.checkVeinModuleStudy.mockResolvedValue({ learned: 4, entries: MIXED, kept: 2, kept_study: KEPT_B64 })
    const p = writePort()
    expect(await mod.relearnOnHit(p, 12, 'emp-1')).toMatchObject({ kind: 'rewrote', wrote: 'study', kept: 2 })
    expect(p.syncWriteStudy).toHaveBeenCalledWith(12, KEPT)
    expect(p.syncWrite).not.toHaveBeenCalled()
    expect(db.putVeinModuleEntry).toHaveBeenLastCalledWith(expect.objectContaining({ employeeId: 'emp-1', moduleId: 12, updatedAt: 'v2', source: 'own' }))
    expect(await lines()).toEqual(['PC VEIN RELEARN_ON_HIT 12 reason=mismatch kept=2 wrote=study'])
  })

  it('★ 全部越えていても、履歴の件数が多ければ覚えごと書いて戻す (reason=restore)', async () => {
    api.checkVeinModuleStudy.mockResolvedValue({ learned: 1, entries: [{ index: 0, owner_pass: true, others: [] }], kept: 4, kept_study: KEPT_B64 })
    const p = writePort()
    expect(await mod.relearnOnHit(p, 12, 'emp-1')).toEqual({ kind: 'rewrote', wrote: 'study', bad: 0, kept: 4 })
    expect(p.syncWriteStudy).toHaveBeenCalledWith(12, KEPT)
    expect(await lines()).toEqual(['PC VEIN RELEARN_ON_HIT 12 reason=restore kept=4 wrote=study'])
  })

  const GROWN = { record: B64, updated_at: 'v3', generation: 3, generation_id: 'g-3', moved: [0, 2] }

  it('★ 育った (grown) なら、越えない件が無くても覚えごと書く。版・世代はサーバーの新しい世代で、移した件を数える', async () => {
    api.checkVeinModuleStudy.mockResolvedValue({ learned: 3, entries: [{ index: 0, owner_pass: true, others: [] }, { index: 1, owner_pass: true, others: [] }], kept: 1, kept_study: KEPT_B64, grown: GROWN })
    api.getVeinModuleTemplate.mockResolvedValue({ employee_id: 'emp-1', record: B64, updated_at: 'v3', source: 'own', generation: 3 })
    const p = writePort()
    expect(await mod.relearnOnHit(p, 12, 'emp-1')).toEqual({ kind: 'rewrote', wrote: 'study', bad: 0, kept: 1, grown: 2 })
    expect(p.syncWriteStudy).toHaveBeenCalledWith(12, KEPT)
    expect(db.putVeinModuleEntry).toHaveBeenLastCalledWith(expect.objectContaining({ employeeId: 'emp-1', moduleId: 12, updatedAt: 'v3', generation: 3 }))
    expect(await lines()).toEqual(['PC VEIN RELEARN_ON_HIT 12 reason=grow kept=1 grown=2 gen=3 wrote=study'])
  })

  it('★ 育って覚えが残らない (kept_study が null) / 覚えごと書けないなら、新しい本だけを書き直す (wrote=relearn)。越えない件が無くても', async () => {
    api.getVeinModuleTemplate.mockResolvedValue({ employee_id: 'emp-1', record: B64, updated_at: 'v3', source: 'own', generation: 3 })
    api.checkVeinModuleStudy.mockResolvedValue({ learned: 2, entries: [{ index: 0, owner_pass: true, others: [] }, { index: 1, owner_pass: true, others: [] }], kept: 0, kept_study: null, grown: GROWN })
    const p = writePort()
    expect(await mod.relearnOnHit(p, 12, 'emp-1')).toEqual({ kind: 'rewrote', wrote: 'relearn', bad: 0, kept: 0, grown: 2 })
    expect(p.syncWriteStudy).not.toHaveBeenCalled()
    expect(p.syncWrite).toHaveBeenCalledWith(12, new Uint8Array([0xDE, 0xED]))
    expect(db.putVeinModuleEntry).toHaveBeenLastCalledWith(expect.objectContaining({ updatedAt: 'v3', generation: 3 }))
    // 口を持たない port は書けないので、配っている記録だけ書き直す
    api.checkVeinModuleStudy.mockResolvedValue({ learned: 2, entries: [{ index: 0, owner_pass: true, others: [] }], kept: 1, kept_study: KEPT_B64, grown: GROWN })
    const noPort = studyPort()
    expect(await mod.relearnOnHit(noPort, 12, 'emp-1')).toEqual({ kind: 'rewrote', wrote: 'relearn', bad: 0, kept: 0, grown: 2 })
    // 新しい本が取れなければ失敗 (育てたのに枠を書けない)
    api.getVeinModuleTemplate.mockResolvedValue(undefined)
    expect(await mod.relearnOnHit(noPort, 12, 'emp-1')).toEqual({ kind: 'failed', reason: 'no_record' })
    expect(await lines()).toEqual([
      'PC VEIN RELEARN_ON_HIT 12 reason=grow kept=0 grown=2 gen=3 wrote=relearn',
      'PC VEIN RELEARN_ON_HIT 12 reason=grow kept=1 grown=2 gen=3 wrote=relearn study=unsupported',
      'PC VEIN RELEARN_ON_HIT 12 reason=grow kept=1 grown=2 gen=3 wrote=none study=no_record FAILED no_record',
    ])
  })

  it('★ 古いサーバー (grown を付けない) の応答は今までどおり: 越えない件が無ければ書かない', async () => {
    api.checkVeinModuleStudy.mockResolvedValue({ learned: 1, entries: [{ index: 0, owner_pass: true, others: [] }], kept: 1, kept_study: KEPT_B64 })
    const p = writePort()
    expect(await mod.relearnOnHit(p, 12, 'emp-1')).toEqual({ kind: 'clean', learned: 1 })
    expect(p.syncWriteStudy).not.toHaveBeenCalled()
  })

  it('★ 覚えごと書く口が無い・古いファームなら、越えない件があるときだけ全部消す (wrote=relearn)', async () => {
    api.checkVeinModuleStudy.mockResolvedValue({ learned: 4, entries: MIXED, kept: 2, kept_study: KEPT_B64 })
    const noPort = studyPort()
    await mod.relearnOnHit(noPort, 12, 'emp-1')
    expect(noPort.syncWrite).toHaveBeenCalledWith(12, new Uint8Array([0xDE, 0xED]))
    const old = writePort(async () => false)
    await mod.relearnOnHit(old, 12, 'emp-1')
    expect(old.syncWriteStudy).toHaveBeenCalledWith(12, KEPT)
    expect(old.syncWrite).toHaveBeenCalledWith(12, new Uint8Array([0xDE, 0xED]))
    // 書けなかった回は対応表を触らない (書きかけではない)
    expect(db.putVeinModuleEntry).not.toHaveBeenCalledWith(expect.objectContaining({ updatedAt: '' }))
    api.checkVeinModuleStudy.mockResolvedValue({ learned: 1, entries: [{ index: 0, owner_pass: true, others: [] }], kept: 4, kept_study: KEPT_B64 })
    const restore = writePort(async () => false)
    expect(await mod.relearnOnHit(restore, 12, 'emp-1')).toEqual({ kind: 'rewrote', wrote: 'none', bad: 0, kept: 4 })
    expect(restore.syncWrite).not.toHaveBeenCalled()
    expect(await lines()).toEqual([
      'PC VEIN RELEARN_ON_HIT 12 reason=mismatch kept=2 wrote=relearn study=unsupported',
      'PC VEIN RELEARN_ON_HIT 12 reason=mismatch kept=2 wrote=relearn study=unsupported',
      'PC VEIN RELEARN_ON_HIT 12 reason=restore kept=4 wrote=none study=unsupported',
    ])
  })

  it('★ 覚えごとの書き込みが落ちたら版を空にし、越えない件があれば全部消す。restore なら何もしない', async () => {
    api.checkVeinModuleStudy.mockResolvedValue({ learned: 4, entries: MIXED, kept: 2, kept_study: KEPT_B64 })
    const p = writePort(async () => { throw new Error('WRITE_SEQ') })
    await mod.relearnOnHit(p, 12, 'emp-1')
    expect(db.putVeinModuleEntry).toHaveBeenCalledWith(expect.objectContaining({ moduleId: 12, updatedAt: '' }))
    expect(p.syncWrite).toHaveBeenCalledWith(12, new Uint8Array([0xDE, 0xED]))
    expect(db.putVeinModuleEntry).toHaveBeenLastCalledWith(expect.objectContaining({ moduleId: 12, updatedAt: 'v2' }))
    db.putVeinModuleEntry.mockClear()
    api.checkVeinModuleStudy.mockResolvedValue({ learned: 1, entries: [{ index: 0, owner_pass: true, others: [] }], kept: 4, kept_study: KEPT_B64 })
    const r = writePort(async () => { throw new Error('WRITE_SEQ') })
    await mod.relearnOnHit(r, 12, 'emp-1')
    expect(r.syncWrite).not.toHaveBeenCalled()
    // 書きかけで止まった枠は版を空にしたまま (次の用意が書き直す)
    expect(db.putVeinModuleEntry).toHaveBeenLastCalledWith(expect.objectContaining({ moduleId: 12, updatedAt: '' }))
    expect(await lines()).toEqual([
      'PC VEIN RELEARN_ON_HIT 12 reason=mismatch kept=2 wrote=relearn study=WRITE_SEQ',
      'PC VEIN RELEARN_ON_HIT 12 reason=restore kept=4 wrote=none study=WRITE_SEQ',
    ])
  })

  it('★ 越えた件の履歴が 0 件 (kept_study が null) なら覚えごとは書かず全部消す。記録が取れなければ FAILED', async () => {
    api.checkVeinModuleStudy.mockResolvedValue({ learned: 2, entries: MIXED.slice(1), kept: 0, kept_study: null })
    const p = writePort()
    expect(await mod.relearnOnHit(p, 12, 'emp-1')).toMatchObject({ kind: 'rewrote', wrote: 'relearn', kept: 0 })
    expect(p.syncWriteStudy).not.toHaveBeenCalled()
    expect(p.syncWrite).toHaveBeenCalledWith(12, new Uint8Array([0xDE, 0xED]))
    api.getVeinModuleTemplate.mockResolvedValue(undefined)
    expect(await mod.relearnOnHit(p, 12, 'emp-1')).toEqual({ kind: 'failed', reason: 'no_record' })
    expect(await lines()).toEqual([
      'PC VEIN RELEARN_ON_HIT 12 reason=mismatch kept=0 wrote=relearn',
      'PC VEIN RELEARN_ON_HIT 12 reason=mismatch kept=0 wrote=none FAILED no_record',
    ])
  })

  it('★ 本人の枠に持ち主と合わない件 (owner_pass が false・others が空でない) があれば同じ枠を書き直す', async () => {
    api.checkVeinModuleStudy.mockResolvedValue({ learned: 6, entries: [
      { index: 0, owner_pass: true, others: [] },
      { index: 1, owner_pass: false, others: [] },
      { index: 2, owner_pass: true, others: ['emp-2'] },
    ] })
    const p = studyPort()
    await mod.relearnOnHit(p, 12, 'emp-1')
    expect(p.syncWrite).toHaveBeenCalledWith(12, new Uint8Array([0xDE, 0xED]))
    // 古いサーバー (kept を返さない) は履歴 0 件として全部消す
    expect(await lines()).toEqual(['PC VEIN RELEARN_ON_HIT 12 reason=mismatch kept=0 wrote=relearn'])
  })

  it('★ 他人の枠に当たったら、読まずに書き直す (古いファームでも)', async () => {
    api.getVeinModuleTemplate.mockResolvedValue({ employee_id: 'emp-2', record: B64, updated_at: 'v2', source: 'own' })
    const p = port()
    expect(await mod.relearnOnHit(p, 13, 'emp-1')).toEqual({ kind: 'other' })
    expect(api.checkVeinModuleStudy).not.toHaveBeenCalled()
    expect(api.getVeinModuleTemplate).toHaveBeenCalledWith('emp-2', expect.anything())
    expect(p.syncWrite).toHaveBeenCalledWith(13, new Uint8Array([0xDE, 0xED]))
    expect(await lines()).toEqual(['PC VEIN RELEARN_ON_HIT 13 reason=other learned=- bad=-'])
  })

  it('★ 古いファーム (覚えを読めない) の本人の枠は何もしない。読み取りの失敗も書き直さない', async () => {
    let p = studyPort(async () => null)
    await mod.relearnOnHit(p, 12, 'emp-1')
    p = { ...studyPort(async () => { throw new Error('TIMEOUT') }) }
    await mod.relearnOnHit(p, 12, 'emp-1')
    await mod.relearnOnHit(port(), 12, 'emp-1')
    expect(api.checkVeinModuleStudy).not.toHaveBeenCalled()
    expect(p.syncWrite).not.toHaveBeenCalled()
    expect(await lines()).toEqual([
      'PC VEIN RELEARN_ON_HIT 12 skip=unsupported',
      'PC VEIN RELEARN_ON_HIT 12 skip=failed',
      'PC VEIN RELEARN_ON_HIT 12 skip=unsupported',
    ])
  })

  it('持ち主の居ない枠は何もしない。書き直せなかった (no_record) は理由を残す', async () => {
    const p = port()
    await mod.relearnOnHit(p, 40, 'emp-1')
    expect(p.syncWrite).not.toHaveBeenCalled()
    api.getVeinModuleTemplate.mockResolvedValue(undefined)
    await mod.relearnOnHit(p, 13, 'emp-1')
    expect(p.syncWrite).not.toHaveBeenCalled()
    expect(await lines()).toEqual(['PC VEIN RELEARN_ON_HIT 13 reason=other learned=- bad=- FAILED no_record'])
  })

  it('★ 投げない: 照らす API・書き込みの失敗は FAILED を残すだけ', async () => {
    api.checkVeinModuleStudy.mockRejectedValue(new Error('500'))
    await expect(mod.relearnOnHit(studyPort(), 12, 'emp-1')).resolves.toEqual({ kind: 'failed', reason: '500' })
    const p = port()
    p.syncWrite.mockRejectedValue(new Error('WRITE_SEQ'))
    await expect(mod.relearnOnHit(p, 13, 'emp-1')).resolves.toEqual({ kind: 'failed', reason: 'WRITE_SEQ' })
    expect(await lines()).toEqual(['PC VEIN RELEARN_ON_HIT 12 FAILED 500', 'PC VEIN RELEARN_ON_HIT 13 FAILED WRITE_SEQ'])
  })
})

// 書き直した報告 (Refs ippoan/alc-app#745): 枠に書いたあと、記録の hash と版だけを待たずに送る。失敗は同期を止めない。
// 報告は待たずに飛ぶので、前の試験の報告が遅れて届いても混ざらないよう、乗務員 ID が試験ごとに違う呼び出しだけを見る
describe('書き直した報告 (postVeinDeviceSyncReport)', () => {
  const B64 = btoa(String.fromCharCode(0xDE, 0xED))
  const flush = () => new Promise(r => setTimeout(r, 20))
  const callsFor = (id: string) => api.postVeinDeviceSyncReport.mock.calls.filter(c => (c[0] as { employee_id: string }).employee_id === id) as unknown as [Record<string, unknown>, string][]

  it('veinRecordHash は base64 の文字列の SHA-256 の先頭 6 バイト (alc-vein-worker の record_hash と同じ式)', async () => {
    expect(await mod.veinRecordHash('abc')).toBe('ba7816bf8f01')
  })

  it('★ 同期で枠に書いたら、記録そのものは送らず hash・版・枠・時刻だけを、同期と同じ鍵の種類で報告する', async () => {
    api.getVeinModuleTemplates.mockResolvedValue({ templates: [{ employee_id: 'rep-1', record: B64, updated_at: '2026-12-11T01:00:00Z' }] })
    expect(await mod.syncVeinModule(port(), { scope: 'manager-device' })).toBe(true)
    await vi.waitFor(() => expect(callsFor('rep-1')).toHaveLength(1))
    const [report, scope] = callsFor('rep-1')[0]!
    expect(scope).toBe('manager-device')
    expect(report).toEqual({
      employee_id: 'rep-1',
      slot: 10,
      record_hash: await mod.veinRecordHash(B64),
      record_updated_at: '2026-12-11T01:00:00Z',
      written_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    })
    expect(JSON.stringify(report)).not.toContain(B64)
  })

  it('★ 書き直しが要らなかった人 (版が同じ) も報告する: 枠は対応表の枠、written_at は記録の版、記録は送らない', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('rep-same', 11, { updatedAt: 'v1' })])
    api.getVeinModuleTemplates.mockResolvedValue({ templates: [{ employee_id: 'rep-same', record: B64, updated_at: 'v1' }] })
    expect(await mod.syncVeinModule(port(), { scope: 'manager-device' })).toBe(true)
    await vi.waitFor(() => expect(callsFor('rep-same')).toHaveLength(1))
    const [report, scope] = callsFor('rep-same')[0]!
    expect(scope).toBe('manager-device')
    expect(report).toEqual({ employee_id: 'rep-same', slot: 11, record_hash: await mod.veinRecordHash(B64), record_updated_at: 'v1', written_at: 'v1' })
    expect(db.putVeinModuleEntry).not.toHaveBeenCalled()
  })

  it('★ native の人 (同期が書き直さない) も、端末が持つ記録の hash (対応表の recordHash) と端末の版で報告する。サーバーの記録の hash ではない', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('rep-nat', 13, { updatedAt: 'v-dev', native: true, recordHash: 'aabbccddeeff' })])
    api.getVeinModuleTemplates.mockResolvedValue({ templates: [{ employee_id: 'rep-nat', record: B64, updated_at: 'v-server' }] })
    const p = port()
    expect(await mod.syncVeinModule(p, { scope: 'manager-device' })).toBe(true)
    await vi.waitFor(() => expect(callsFor('rep-nat')).toHaveLength(1))
    expect(p.syncWrite).not.toHaveBeenCalled()
    const [report, scope] = callsFor('rep-nat')[0]!
    expect(scope).toBe('manager-device')
    expect(report).toEqual({ employee_id: 'rep-nat', slot: 13, record_hash: 'aabbccddeeff', record_updated_at: 'v-dev', written_at: 'v-dev' })
    // 同じ hash は重ねて送らない
    await flush()
    await mod.syncVeinModule(p, { scope: 'manager-device' })
    await flush()
    expect(callsFor('rep-nat')).toHaveLength(1)
  })

  it('native で hash が無く、版もサーバーと違う人は報告しない (枠を読むと照合の邪魔になる)', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('rep-nohash', 14, { updatedAt: 'v-dev', native: true })])
    api.getVeinModuleTemplates.mockResolvedValue({ templates: [{ employee_id: 'rep-nohash', record: B64, updated_at: 'v-server' }] })
    expect(await mod.syncVeinModule(port())).toBe(true)
    await flush()
    expect(callsFor('rep-nohash')).toHaveLength(0)
  })

  it('★ native で hash が無い古い対応表でも、版がサーバーの配る版と同じなら、配った記録の hash を報告する', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('rep-old', 16, { updatedAt: 'v-same', native: true })])
    api.getVeinModuleTemplates.mockResolvedValue({ templates: [{ employee_id: 'rep-old', record: B64, updated_at: 'v-same' }] })
    const p = port()
    expect(await mod.syncVeinModule(p)).toBe(true)
    await vi.waitFor(() => expect(callsFor('rep-old')).toHaveLength(1))
    expect(p.syncWrite).not.toHaveBeenCalled()
    expect(callsFor('rep-old')[0]![0]).toEqual({ employee_id: 'rep-old', slot: 16, record_hash: await mod.veinRecordHash(B64), record_updated_at: 'v-same', written_at: 'v-same' })
  })

  it('veinBytesHash / reportVeinEnrolledRecord: バイト列の記録を base64 の文字列として数え、書いた直後の報告を鍵の種類つきで送る', async () => {
    const bytes = new Uint8Array([0xDE, 0xED])
    const hash = await mod.veinBytesHash(bytes)
    expect(hash).toBe(await mod.veinRecordHash(B64))
    mod.reportVeinEnrolledRecord('rep-enr', 15, hash, 'v-new', 'manager-device')
    await vi.waitFor(() => expect(callsFor('rep-enr')).toHaveLength(1))
    const [report, scope] = callsFor('rep-enr')[0]!
    expect(scope).toBe('manager-device')
    expect(report).toEqual({ employee_id: 'rep-enr', slot: 15, record_hash: hash, record_updated_at: 'v-new', written_at: expect.stringMatching(/^\d{4}-/) })
    // 送れたら覚える: 次の同期 (hash が同じ native) は重ねて送らない
    db.loadVeinModuleEntries.mockResolvedValue([entry('rep-enr', 15, { updatedAt: 'v-new', native: true, recordHash: hash })])
    api.getVeinModuleTemplates.mockResolvedValue({ templates: [{ employee_id: 'rep-enr', record: B64, updated_at: 'v-server' }] })
    await mod.syncVeinModule(port(), { scope: 'manager-device' })
    await flush()
    expect(callsFor('rep-enr')).toHaveLength(1)
  })

  it('★ 同じ hash を報告済みなら送らない (書き直しで送った分も覚える)。記録が変われば送る。鍵の種類ごとに別', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('rep-once', 12, { updatedAt: 'v1' })])
    api.getVeinModuleTemplates.mockResolvedValue({ templates: [{ employee_id: 'rep-once', record: B64, updated_at: 'v1' }] })
    await mod.syncVeinModule(port())
    await vi.waitFor(() => expect(callsFor('rep-once')).toHaveLength(1))
    await flush()
    await mod.syncVeinModule(port())
    await flush()
    expect(callsFor('rep-once')).toHaveLength(1)
    // 別の鍵の種類 (別の端末) は別に報告する
    await mod.syncVeinModule(port(), { scope: 'manager-device' })
    await vi.waitFor(() => expect(callsFor('rep-once')).toHaveLength(2))
    // 記録が変わった (hash が違う) ら送る
    const B64b = btoa(String.fromCharCode(0xBE, 0xEF))
    api.getVeinModuleTemplates.mockResolvedValue({ templates: [{ employee_id: 'rep-once', record: B64b, updated_at: 'v1' }] })
    await mod.syncVeinModule(port())
    await vi.waitFor(() => expect(callsFor('rep-once')).toHaveLength(3))
  })

  it('書き直しで送った分は、次の同期 (版が同じ) で重ねて送らない', async () => {
    api.getVeinModuleTemplates.mockResolvedValue({ templates: [{ employee_id: 'rep-w', record: B64, updated_at: 'v1' }] })
    await mod.syncVeinModule(port())
    await vi.waitFor(() => expect(callsFor('rep-w')).toHaveLength(1))
    await flush()
    db.loadVeinModuleEntries.mockResolvedValue([entry('rep-w', 10, { updatedAt: 'v1' })])
    await mod.syncVeinModule(port())
    await flush()
    expect(callsFor('rep-w')).toHaveLength(1)
  })

  it('送れなかったら報告済みにせず、次の同期で送り直す。覚えが壊れていても止まらない', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('rep-retry', 13, { updatedAt: 'v1' })])
    api.getVeinModuleTemplates.mockResolvedValue({ templates: [{ employee_id: 'rep-retry', record: B64, updated_at: 'v1' }] })
    api.postVeinDeviceSyncReport.mockRejectedValueOnce(new Error('NET'))
    await mod.syncVeinModule(port())
    await vi.waitFor(() => expect(callsFor('rep-retry')).toHaveLength(1))
    await flush()
    await mod.syncVeinModule(port())
    await vi.waitFor(() => expect(callsFor('rep-retry')).toHaveLength(2))
    await flush()
    localStorage.setItem('alc-vein-sync-reported:default', '{broken')
    await mod.syncVeinModule(port())
    await vi.waitFor(() => expect(callsFor('rep-retry')).toHaveLength(3))
    await flush()
    localStorage.setItem('alc-vein-sync-reported:default', 'null')
    await mod.syncVeinModule(port())
    await vi.waitFor(() => expect(callsFor('rep-retry')).toHaveLength(4))
  })

  it('覚えを書けなくても同期は続く (次の同期でもう一度送るだけ)', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('rep-nostore', 15, { updatedAt: 'v1' })])
    api.getVeinModuleTemplates.mockResolvedValue({ templates: [{ employee_id: 'rep-nostore', record: B64, updated_at: 'v1' }] })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('QUOTA') })
    expect(await mod.syncVeinModule(port())).toBe(true)
    await vi.waitFor(() => expect(callsFor('rep-nostore')).toHaveLength(1))
  })

  it('★ 報告が失敗しても同期は止めず、ログ 1 行だけ残す', async () => {
    api.postVeinDeviceSyncReport.mockImplementation(async (r: { employee_id: string }) => {
      if (r.employee_id === 'rep-fail') throw new Error('NET')
    })
    api.getVeinModuleTemplates.mockResolvedValue({
      templates: [
        { employee_id: 'rep-fail', record: B64, updated_at: 'v1' },
        { employee_id: 'rep-ok', record: B64, updated_at: 'v1' },
      ],
    })
    expect(await mod.syncVeinModule(port())).toBe(true)
    await vi.waitFor(() => expect(callsFor('rep-ok')).toHaveLength(1))
    await vi.waitFor(() => expect(console.warn).toHaveBeenCalledWith('[vein] 書き直しの報告を送れませんでした (同期は続ける):', expect.any(Error)))
    expect(callsFor('rep-fail')).toHaveLength(1)
    expect(db.putVeinModuleEntry).toHaveBeenCalledTimes(2)
    api.postVeinDeviceSyncReport.mockReset().mockResolvedValue(undefined)
  })

  it('免許証・社員番号で決まった人を枠へ書いたとき、覚えを消して書き直したときも報告する', async () => {
    api.getVeinModuleTemplate.mockResolvedValue({ employee_id: 'rep-2', record: B64, updated_at: 'v7' })
    expect(await mod.prepareVeinModuleRecord(port(), 'rep-2', 'manager-device')).toBe(10)
    await vi.waitFor(() => expect(callsFor('rep-2')).toHaveLength(1))
    expect(callsFor('rep-2')[0]).toEqual([expect.objectContaining({ slot: 10, record_updated_at: 'v7' }), 'manager-device'])
    db.loadVeinModuleEntries.mockResolvedValue([entry('rep-2', 14)])
    expect(await mod.relearnVeinModuleSlot(port(), 14)).toEqual({ rewritten: true, employeeId: 'rep-2' })
    await vi.waitFor(() => expect(callsFor('rep-2')).toHaveLength(2))
    expect(callsFor('rep-2')[1]).toEqual([expect.objectContaining({ slot: 14 }), 'default'])
  })
})

// 記録を世代で持つサーバー (Refs ippoan/alc-app#745): 承認待ちの世代 (`pending_own`) をこの端末だけに配る
describe('世代 (generation_state)', () => {
  const B64 = btoa(String.fromCharCode(0xDE, 0xED))

  it('★ 同期は承認待ちの世代 (pending_own) を枠に書かず、承認済みと取り違えない', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([
      entry('same', 10, { updatedAt: 'v-new', approved: false, native: true }),
      entry('older', 11, { updatedAt: 'v-old' }),
    ])
    api.getVeinModuleTemplates.mockResolvedValue({
      templates: [
        // この端末の登録した世代 (手元の記録と同じ版): 承認待ちのまま持ち続ける
        { employee_id: 'same', record: B64, updated_at: 'v-new', generation: 3, generation_state: 'pending_own' },
        // 手元には承認済みの古い世代: 承認待ちの新しい世代では書き直さない
        { employee_id: 'older', record: B64, updated_at: 'v-new', generation: 4, generation_state: 'pending_own' },
        // 手元に何も無い: 承認待ちの世代は書かない (照合に使えない)
        { employee_id: 'fresh', record: B64, updated_at: 'v-new', generation: 1, generation_state: 'pending_own' },
      ],
    })
    const p = port()
    expect(await mod.syncVeinModule(p)).toBe(true)
    expect(p.syncWrite).not.toHaveBeenCalled()
    expect(p.syncClear).not.toHaveBeenCalled()
    expect(db.putVeinModuleEntry).not.toHaveBeenCalled()
    expect(db.deleteVeinModuleEntry).not.toHaveBeenCalled()
  })

  it('★ 承認されて同じ版が承認済み (approved) で配られたら、承認済みにして世代の番号を覚える (枠は書き直さない)', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([
      entry('native', 10, { updatedAt: 'v-new', approved: false, native: true }),
      entry('plain', 11, { updatedAt: 'v-new', approved: false }),
    ])
    api.getVeinModuleTemplates.mockResolvedValue({
      templates: [
        { employee_id: 'native', record: B64, updated_at: 'v-new', registered_device_id: 'dev-a', generation: 3, generation_state: 'approved' },
        { employee_id: 'plain', record: B64, updated_at: 'v-new', registered_device_id: 'dev-a', generation: 5, generation_state: 'approved' },
      ],
    })
    const p = port()
    await mod.syncVeinModule(p)
    expect(p.syncWrite).not.toHaveBeenCalled()
    expect(db.putVeinModuleEntry).toHaveBeenCalledWith(entry('native', 10, { updatedAt: 'v-new', approved: true, native: true, registeredDeviceId: 'dev-a', generation: 3 }))
    expect(db.putVeinModuleEntry).toHaveBeenCalledWith(entry('plain', 11, { updatedAt: 'v-new', approved: true, registeredDeviceId: 'dev-a', generation: 5 }))
  })

  it('★ 承認待ちのまま残った native の記録は、別の版の承認済みの世代が配られたら (取り消し・先に別の世代が承認) 書き直す', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([
      entry('dead', 10, { updatedAt: 'v-mine', approved: false, native: true }),
      entry('live', 11, { updatedAt: 'v-mine', approved: true, native: true }),
    ])
    api.getVeinModuleTemplates.mockResolvedValue({
      templates: [
        { employee_id: 'dead', record: B64, updated_at: 'v-other', generation: 4, generation_state: 'approved' },
        // 承認済みの native はこれまでどおり残す
        { employee_id: 'live', record: B64, updated_at: 'v-other', generation: 4, generation_state: 'approved' },
      ],
    })
    const p = port()
    await mod.syncVeinModule(p)
    expect(p.syncWrite.mock.calls.map(c => c[0])).toEqual([10])
    expect(db.putVeinModuleEntry).toHaveBeenCalledWith(expect.objectContaining({ employeeId: 'dead', moduleId: 10, updatedAt: 'v-other', approved: true, generation: 4 }))
    expect(db.putVeinModuleEntry).not.toHaveBeenCalledWith(expect.objectContaining({ employeeId: 'live' }))
  })

  it('同期で書いた記録の世代の番号を対応表に残す。世代を知らない古いサーバーは無しのまま', async () => {
    api.getVeinModuleTemplates.mockResolvedValue({
      templates: [
        { employee_id: 'g', record: B64, updated_at: 'v1', generation: 2, generation_state: 'approved' },
        { employee_id: 'old', record: B64, updated_at: 'v1' },
      ],
    })
    await mod.syncVeinModule(port())
    expect(db.putVeinModuleEntry).toHaveBeenCalledWith(expect.objectContaining({ employeeId: 'g', generation: 2 }))
    expect(db.putVeinModuleEntry.mock.calls.find(c => c[0].employeeId === 'old')![0].generation).toBeUndefined()
  })

  it('用意・覚えを消す: 書いた記録の世代の番号を対応表に残す', async () => {
    api.getVeinModuleTemplate.mockResolvedValue({ employee_id: 'emp-1', record: B64, updated_at: 'v3', generation: 7, generation_state: 'approved' })
    expect(await mod.prepareVeinModuleRecord(port(), 'emp-1')).toBe(10)
    expect(db.putVeinModuleEntry).toHaveBeenCalledWith(expect.objectContaining({ employeeId: 'emp-1', generation: 7 }))
    db.putVeinModuleEntry.mockClear()
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 10)])
    expect(await mod.relearnVeinModuleSlot(port(), 10)).toEqual({ rewritten: true, employeeId: 'emp-1' })
    expect(db.putVeinModuleEntry).toHaveBeenCalledWith(expect.objectContaining({ moduleId: 10, generation: 7 }))
  })

  it('入れ替えを止めてあるサーバー (rotated: false) には枠を書き直さない (覚えを残す)', async () => {
    db.loadVeinModuleEntries.mockResolvedValue([entry('emp-1', 12)])
    api.rotateVeinModuleDeviceRecord.mockResolvedValue({ employee_id: 'emp-1', record: B64, updated_at: 'v9', rotated: false, generation: 2 })
    const p = port()
    expect(await mod.rotateVeinModuleRecord(p, { id: 12, record: new Uint8Array([7]) }, 'emp-1')).toBe(false)
    expect(p.syncWrite).not.toHaveBeenCalled()
    expect(db.deleteVeinModuleEntry).not.toHaveBeenCalled()
    expect(db.putVeinModuleEntry).not.toHaveBeenCalled()
  })

  it('登録の自動承認の行に世代の番号を添える (無ければ添えない)', async () => {
    const { snapshotVeinLines } = await import('~/utils/vein-line-log')
    mod.noteVeinEnrollApproval(12, { employee_id: 'e', updated_at: 'v1', device_record: true, approved: true, matched: 6, entries: 6, generation: 4 })
    expect(snapshotVeinLines()).toContain('OTHERS=- GEN=4')
  })
})
