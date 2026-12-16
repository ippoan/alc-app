import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref, readonly, defineComponent, h } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { REPORT_SHOT_IMAGES_MAX, useVeinEnroll, VEIN_ENROLL_CHOICE_TIMEOUT_MESSAGE, VEIN_ENROLL_CHOICE_TIMEOUT_MS, VEIN_ENROLL_CONFIRM_FAIL_MESSAGE, veinBrightnessLevel, veinErrorMessage, VEIN_ENROLL_COLLISION_RETRY_NOTICE, VEIN_ENROLL_FULL_MESSAGE, VEIN_ENROLL_KEEP_OLD_MESSAGE, VEIN_ENROLL_NEAR_OTHER_MESSAGE, VEIN_ENROLL_NOT_ENOUGH_MESSAGE, VEIN_ENROLL_OTHERS_UNAVAILABLE_MESSAGE, VEIN_ENROLL_RETAKE_MESSAGE, VEIN_ENROLL_RETRY_HINT, VEIN_ENROLL_BUSY_MESSAGE, VEIN_ENROLL_FINGER_WAIT_MS, VEIN_ENROLL_FINGER_WAIT_UNSUPPORTED_MS, VEIN_ENROLL_NO_CAPTURE_MESSAGE } from '~/composables/useVeinEnroll'
import { VEIN_RECORD_BROKEN, VEIN_REPLACE_FINGER_NOTICE } from '~/composables/useVeinSerial'
import { VEIN_IDENTIFY_KEEP_UNSUPPORTED, veinRecordHash } from '~/utils/vein-module'
import { VEIN_ENROLL_KEEP, VEIN_ENROLL_MAX_SHOTS } from '~/utils/vein-enroll-score'
import { BIOMETRIC_CONSENT_VERSION } from '~/utils/biometric-consent'

/** 登録 1 回ごとの番号 (`run=<uuid>`、Refs ippoan/alc-app-s3#390) */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
/** 行の形を確かめる既存のテスト向けに、登録の番号 (` run=<uuid>`) を外す (番号そのものは専用のテストで見る) */
const stripRun = (lines: string): string => lines.replace(/ run=[0-9a-f-]{36}/g, '')

/** 登録の失敗の文言 (最後に薬指の案内が付く。Refs ippoan/alc-app#953) */
const withHint = (m: string) => `${m}\n${VEIN_ENROLL_RETRY_HINT}`

/**
 * 指静脈の登録手順 (Refs ippoan/vein-match#20)。画面からは押せない呼び方
 * (未接続・読み取り中の 2 度押し・Error でない失敗) をここで確かめる。
 * 画面の手順そのものは register.test.ts / VeinRegistration.test.ts。
 */

const veinIsConnected = ref(true)
const veinCapture = vi.fn(async () => 'AABBCC')
const veinSay = vi.fn(async () => {})

const veinEnroll = vi.fn()
const veinSyncClear = vi.fn()
const veinSyncWrite = vi.fn()
const veinLogUpload = vi.fn()
vi.mock('~/composables/useVeinLogUpload', () => ({ useVeinLogUpload: () => ({ upload: veinLogUpload }) }))
const enqueueVeinTendMock = vi.fn()
vi.mock('~/utils/vein-tend-queue', () => ({ enqueueVeinTend: (job: unknown) => enqueueVeinTendMock(job) }))
const veinIdentify = vi.fn()
const veinIdentifyKeep = vi.fn()
const veinSecurity = vi.fn(async (level?: number) => level ?? 1)
/**
 * 指の置き直しの合図 (`EVT VEIN FINGER`)。既定 (`auto`) は待ち始めるとすぐ合図が来る (置き直しを待つ既存のテストを止めない)。
 * `auto: false` なら `place()` で合図を送る。`unsupported` は見張りの無いファーム
 */
const finger = { auto: true, unsupported: false, cbs: new Set<() => void>(), place() { for (const cb of [...this.cbs]) cb() } }

mockNuxtImport('useVeinSerial', () => () => ({
  isSupported: true,
  isConnected: readonly(veinIsConnected),
  connect: vi.fn(async () => true),
  capture: veinCapture,
  say: veinSay,
  enroll: veinEnroll,
  syncClear: veinSyncClear,
  syncWrite: veinSyncWrite,
  identify: veinIdentify,
  identifyKeep: veinIdentifyKeep,
  security: veinSecurity,
  onFingerPlaced: (cb: () => void) => {
    finger.cbs.add(cb)
    if (finger.auto) queueMicrotask(() => { if (finger.cbs.has(cb)) cb() })
    return () => { finger.cbs.delete(cb) }
  },
  fingerWatchUnsupported: () => finger.unsupported,
}))

const { putVeinTemplateMock, putVeinModuleRecordMock, getEmployeeByIdMock, postVeinEnrollCollisionMock, postVeinEnrollReportMock, postVeinDeviceSyncReportMock, getVeinModuleTemplatesMock, getVeinModuleTemplateOrExclusionMock } = vi.hoisted(() => ({
  getVeinModuleTemplateOrExclusionMock: vi.fn(),
  postVeinEnrollReportMock: vi.fn(),
  getVeinModuleTemplatesMock: vi.fn(),
  putVeinTemplateMock: vi.fn(),
  putVeinModuleRecordMock: vi.fn(),
  getEmployeeByIdMock: vi.fn(),
  postVeinEnrollCollisionMock: vi.fn(),
  postVeinDeviceSyncReportMock: vi.fn(async () => {}),
}))
vi.mock('~/utils/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/api')>()),
  putVeinTemplate: putVeinTemplateMock,
  putVeinModuleRecord: putVeinModuleRecordMock,
  getEmployeeById: getEmployeeByIdMock,
  postVeinEnrollCollision: postVeinEnrollCollisionMock,
  postVeinEnrollReport: postVeinEnrollReportMock,
  postVeinDeviceSyncReport: postVeinDeviceSyncReportMock,
  getVeinModuleTemplates: getVeinModuleTemplatesMock,
  getVeinModuleTemplateOrExclusion: getVeinModuleTemplateOrExclusionMock,
}))

// 採点に使う wasm は偽物に差し替える。記録は 1 バイト目が「だれの指か」の印で、同じ印どうしだけ線を越える
// (別の印は線を越えない)。`scoreTable['<登録データの印>><撮影の印>']` で点数を上書きできる (線 C の確認用)
const fakeWasm = vi.hoisted(() => ({
  scoreTable: {} as Record<string, [number, number, number] | null>,
  unreadable: new Set<number>(),
  /** 記録の印 → 中の本の印の並び (無ければ 1 本入り) */
  books: {} as Record<number, number[]>,
  /** 粗い比較の点数 (`<登録データの印>><撮影の印>`。無ければ 0) */
  coarse: {} as Record<string, number | null>,
  /** 記録の印 (既定: 組み直した記録 (先頭が DE ED DE ED) は 5 バイト目 = 先頭の枚、ほかは 1 バイト目) */
  recordTag: (enroll: Uint8Array): number => enroll[0] === 0xDE ? enroll[4]! : enroll[0]!,
}))
const defaultRecordTag = fakeWasm.recordTag
vi.mock('~/vendor/vein-match/vein_match_wasm', () => ({
  chara_verify_shot: (enroll: Uint8Array, shot: Uint8Array) => {
    const tag = fakeWasm.recordTag(enroll)
    const key = `${tag}>${shot[0]}`
    const scores = key in fakeWasm.scoreTable ? fakeWasm.scoreTable[key] : (tag === shot[0] ? [80, 80, 90] : [10, 10, 10])
    if (scores === null) return undefined
    return { matched: scores[2] >= 69, score0: scores[0], score1: scores[1], score2: scores[2], free: () => {} }
  },
  coarse_score: (enroll: Uint8Array, shot: Uint8Array) => {
    const tag = fakeWasm.recordTag(enroll)
    const v = fakeWasm.coarse[`${tag}>${shot[0]}`]
    return v === null ? undefined : (v ?? 0)
  },
  template_charas: (record: Uint8Array) => {
    if (fakeWasm.unreadable.has(record[0]!)) return undefined
    const books = fakeWasm.books[record[0]!] ?? [record[0]!]
    const out = new Uint8Array(0x448 * books.length)
    books.forEach((b, i) => out.fill(b, i * 0x448, (i + 1) * 0x448))
    return out
  },
  create_template_b64: (hexes: string[]) => btoa(String.fromCharCode(0xDE, 0xED, 0xDE, 0xED, ...hexes.map(h => Number.parseInt(h.slice(0, 2), 16)))),
}))
vi.mock('~/utils/vein-match', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/vein-match')>()),
  loadVeinWasm: vi.fn(async () => {}),
}))

/** 撮った 1 枚の記録 (印 `tag`) */
const shotRecord = (tag: number) => new Uint8Array([tag])
/** 印の並びから組み直した記録 (偽の `create_template_b64` の形) */
const composed = (tags: number[]) => new Uint8Array([0xDE, 0xED, 0xDE, 0xED, ...tags])
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))

// モジュール経路の判定 (usesVeinModule) と手元の対応表 (Refs ippoan/alc-app#436)。ID の割り振りは本物 (vein-module.test.ts)
const diag = vi.hoisted(() => ({ appendDiag: vi.fn() }))
vi.mock('~/utils/serialDiagLog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/serialDiagLog')>()),
  ...diag,
}))

const viaModule = vi.hoisted(() => ({ on: false }))
vi.mock('~/utils/vein-module', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/vein-module')>()),
  usesVeinModule: () => viaModule.on,
}))
const db = vi.hoisted(() => ({
  loadVeinModuleEntries: vi.fn(),
  putVeinModuleEntry: vi.fn(),
  deleteVeinModuleEntry: vi.fn(),
}))
vi.mock('~/utils/vein-db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/vein-db')>()),
  ...db,
}))

/** 既定で同意の画面で同意した状態にする (`consent: false` で同意前のまま) */
async function setup(opts: { consent?: boolean } = {}) {
  let vein!: ReturnType<typeof useVeinEnroll>
  await mountSuspended(defineComponent({
    setup() { vein = useVeinEnroll(); return () => h('div') },
  }))
  if (opts.consent !== false) vein.agreeConsent()
  return vein
}

describe('useVeinEnroll', () => {
  beforeEach(() => {
    veinIsConnected.value = true
    veinCapture.mockReset().mockResolvedValue('AABBCC')
    veinSay.mockReset().mockResolvedValue(undefined)
    putVeinTemplateMock.mockReset().mockResolvedValue({ employee_id: 'emp-test-1', updated_at: '2026-10-18T00:00:00Z' })
    postVeinEnrollReportMock.mockReset().mockResolvedValue({ sent: true })
    veinLogUpload.mockReset()
    viaModule.on = false
    veinSecurity.mockClear()
    localStorage.removeItem('alc-vein-security-level')
    finger.auto = true
    finger.unsupported = false
    finger.cbs.clear()
  })

  it('同意の前は何もせず、同意した版を登録の要求に載せる。reset で同意も外す', async () => {
    const vein = await setup({ consent: false })
    expect(vein.consented.value).toBe(false)
    await vein.enroll('emp-test-1')
    expect(veinSay).not.toHaveBeenCalled()
    expect(putVeinTemplateMock).not.toHaveBeenCalled()
    vein.agreeConsent()
    expect(vein.consented.value).toBe(true)
    await vein.enroll('emp-test-1')
    expect(putVeinTemplateMock).toHaveBeenCalledWith('emp-test-1', ['AABBCC', 'AABBCC'], BIOMETRIC_CONSENT_VERSION, 'default')
    vein.reset()
    expect(vein.consented.value).toBe(false)
  })

  it('未接続なら何もしない', async () => {
    veinIsConnected.value = false
    const vein = await setup()
    await vein.enroll('emp-test-1')
    expect(veinSay).not.toHaveBeenCalled()
  })

  it('読み取り中の 2 度目は無視する', async () => {
    const vein = await setup()
    const first = vein.enroll('emp-test-1')
    await vein.enroll('emp-test-1')
    await first
    expect(putVeinTemplateMock).toHaveBeenCalledTimes(1)
    expect(vein.registered.value).toBe(true)
  })

  it('Error でない失敗は既定の文言にし、FAILED の案内が失敗しても握り潰す', async () => {
    const vein = await setup()
    putVeinTemplateMock.mockRejectedValueOnce('boom')
    veinSay.mockImplementation(async (x: string) => { if (x === 'FAILED') throw new Error('NO_PORT') })
    await vein.enroll('emp-test-1')
    await flushPromises()
    expect(vein.error.value).toBe(withHint('指静脈登録エラー'))
    // 失敗の種類を問わず、最後の行に薬指の案内が付く (Refs ippoan/alc-app#953)
    expect(vein.error.value!.split('\n').at(-1)).toBe('通らないときは薬指で登録してください')
    expect(vein.registering.value).toBe(false)
    vein.reset()
    expect(vein.error.value).toBeNull()
  })

  describe('モジュール経路: モジュールに登録する (M-b、Refs ippoan/alc-app#436)', () => {
    // 既定は、毎回「本人の指」(印 1) を撮り、他の人 (印 9) とは似ていない。6 枚撮って組んだ記録は印 1 が 6 つ
    const RECORD = composed([1, 1, 1, 1, 1, 1])

    beforeEach(() => {
      viaModule.on = true
      veinEnroll.mockReset().mockImplementation(async () => shotRecord(1))
      veinSyncClear.mockReset().mockResolvedValue(undefined)
      veinSyncWrite.mockReset().mockResolvedValue(undefined)
      fakeWasm.scoreTable = {}
      fakeWasm.unreadable.clear()
      fakeWasm.books = {}
      fakeWasm.coarse = {}
      fakeWasm.recordTag = defaultRecordTag
      veinLogUpload.mockReset().mockResolvedValue(true)
      getVeinModuleTemplatesMock.mockReset().mockResolvedValue({ templates: [{ employee_id: 'emp-other', record: b64(shotRecord(9)), updated_at: 'v1' }] })
      // 既定は今の記録が無い (初回の登録。比べない)
      getVeinModuleTemplateOrExclusionMock.mockReset().mockResolvedValue({ template: undefined, excluded: false, trimmed: false })
      localStorage.removeItem('alc-vein-enroll-line')
      putVeinModuleRecordMock.mockReset().mockResolvedValue({ employee_id: 'emp-test-1', updated_at: '2026-10-21T00:00:00Z' })
      db.loadVeinModuleEntries.mockReset().mockResolvedValue([
        { employeeId: 'emp-other', moduleId: 10, updatedAt: 'v1', approved: true },
      ])
      db.putVeinModuleEntry.mockReset().mockResolvedValue(undefined)
      postVeinDeviceSyncReportMock.mockClear()
      db.deleteVeinModuleEntry.mockReset().mockResolvedValue(undefined)
    })

    it('★ 既定 (登録のときだけ 2) は、登録の間だけモジュールを 2 にして終わったら 1 に戻す (Refs ippoan/alc-app#745)', async () => {
      const vein = await setup()
      expect(vein.strictEnroll.value).toBe(true)
      const order: string[] = []
      veinSecurity.mockImplementation(async (level?: number) => { order.push(`security ${level ?? 'read'}`); return level ?? 2 })
      veinEnroll.mockImplementation(async () => { order.push('enroll'); return shotRecord(1) })
      await vein.enroll('emp-test-1')
      // 6 枚の後の照合の撮影 3 回も、厳しくした間に撮る
      expect(order).toEqual(['security 2', ...Array(9).fill('enroll'), 'security read', 'security 1'])
      expect(vein.registered.value).toBe(true)
    })

    it('★ loose ならモジュールを厳しくせず、ふだんの厳しさのまま登録する', async () => {
      const vein = await setup()
      await vein.enroll('emp-test-1', { loose: true })
      expect(veinSecurity).not.toHaveBeenCalledWith(2)
      expect(veinEnroll).toHaveBeenCalled()
      expect(vein.registered.value).toBe(true)
    })

    it('★ ファームが撮影ごとに出す明るさ (VEIN CAPLOG) を brightness に持ち、機体ログに段階を残す', async () => {
      const vein = await setup()
      const seen: unknown[] = []
      let n = 0
      veinEnroll.mockImplementation(async (_id: number, _onPlace: unknown, _templates: number, onCap?: (cap: { gray: number | null }) => void) => {
        n++
        onCap?.({ gray: n === 1 ? null : n === 2 ? 26 : n === 3 ? 213 : 78 })
        seen.push(vein.brightness.value)
        return shotRecord(1)
      })
      await vein.enroll('emp-test-1')
      expect(veinEnroll.mock.calls[0]![2]).toBe(1)
      expect(seen.slice(0, 4)).toEqual([null, { gray: 26, level: 'dark' }, { gray: 213, level: 'bright' }, { gray: 78, level: 'ok' }])
      const { snapshotVeinLines } = await import('~/utils/vein-line-log')
      expect(stripRun(snapshotVeinLines())).toContain('PC VEIN ENROLL CAP shot=2 gray=26 level=dark')
      // 次の登録の始めと reset で消す
      vein.reset()
      expect(vein.brightness.value).toBeNull()
    })

    it('明るさの段階の境目', () => {
      expect(veinBrightnessLevel(34)).toBe('dark')
      expect(veinBrightnessLevel(35)).toBe('ok')
      expect(veinBrightnessLevel(170)).toBe('ok')
      expect(veinBrightnessLevel(171)).toBe('bright')
    })

    it('厳しさを「変えない」にした端末は strictEnroll が偽', async () => {
      localStorage.setItem('alc-vein-security-level', 'keep')
      const vein = await setup()
      expect(vein.strictEnroll.value).toBe(false)
    })

    it('★ 撮影中にモジュールが撮り直しを求めたら (「配置を確認してください」の後)、置き直しの案内を出して記録に残す', async () => {
      const vein = await setup()
      const notices: (string | null)[] = []
      let first = true
      veinEnroll.mockImplementation(async (...args: unknown[]) => {
        if (first) {
          first = false
          ;(args[4] as () => void)()
          notices.push(vein.notice.value)
        }
        return shotRecord(1)
      })
      await vein.enroll('emp-test-1')
      expect(notices).toEqual([VEIN_REPLACE_FINGER_NOTICE])
      const { snapshotVeinLines } = await import('~/utils/vein-line-log')
      expect(snapshotVeinLines()).toMatch(/PC VEIN ENROLL AGAIN run=\S+ shot=1$/m)
    })

    it('空いている ID に 1 枚ずつ VEIN ENROLL → 6 枚で組み直してモジュールへ書く → 記録を預ける → 対応表に承認待ちで入れる', async () => {
      const vein = await setup()
      const notices: (string | null)[] = []
      veinEnroll.mockImplementation(async () => { notices.push(vein.notice.value); return shotRecord(1) })
      await vein.enroll('emp-test-1')

      // 1 枚ずつ (本数 1)、同じ枠 (11) に撮る。6 枚の後に照合の撮影を 3 回 (案内は同じ)
      expect(veinEnroll.mock.calls).toEqual(Array.from({ length: 9 }, () => [11, undefined, 1, expect.any(Function), expect.any(Function)]))
      expect(notices).toEqual([null, ...[2, 3, 4, 5, 6, 7, 8, 9].map(n => `もう一度置いてください (${n} 枚目)`)])
      expect(db.deleteVeinModuleEntry).toHaveBeenCalledWith('emp-test-1')
      // 組んだ記録を、撮った最後の 1 枚の代わりに枠へ書き、同じ記録を預ける
      expect(veinSyncWrite).toHaveBeenCalledWith(11, RECORD)
      expect(putVeinModuleRecordMock).toHaveBeenCalledWith('emp-test-1', RECORD, BIOMETRIC_CONSENT_VERSION, 'default')
      // この端末で撮った枚から組んだ記録なので native (同期が他の端末の記録に書き直さないため)
      // 枠に書いた記録の hash を対応表に持たせ、書いた直後にも報告する (同期が端末の持つ記録として報告する元)
      const recordHash = await veinRecordHash(btoa(String.fromCharCode(...RECORD)))
      expect(db.putVeinModuleEntry).toHaveBeenCalledWith({
        employeeId: 'emp-test-1', moduleId: 11, updatedAt: '2026-10-21T00:00:00Z', approved: false, native: true, recordHash,
      })
      await vi.waitFor(() => expect(postVeinDeviceSyncReportMock).toHaveBeenCalledTimes(1))
      expect(postVeinDeviceSyncReportMock).toHaveBeenCalledWith(
        { employee_id: 'emp-test-1', slot: 11, record_hash: recordHash, record_updated_at: '2026-10-21T00:00:00Z', written_at: expect.stringMatching(/^\d{4}-/) },
        'default',
      )
      expect(vein.outcome.value).toBe('pending')
      expect(veinSay.mock.calls.map(c => c[0])).toEqual(['PLACE', ...Array(8).fill('AGAIN'), 'ENROLLED'])
      expect(veinCapture).not.toHaveBeenCalled()
      expect(putVeinTemplateMock).not.toHaveBeenCalled()
      expect(vein.registered.value).toBe(true)
      expect(vein.notice.value).toBeNull()
      expect(veinSyncClear).not.toHaveBeenCalled()
      // 他の人の記録は全員分取る (本人の記録は採点の相手にしない)
      expect(getVeinModuleTemplatesMock).toHaveBeenCalledWith('default')
    })

    describe('★ 採点: 撮るごとに本人の他の枚・他の人の記録と比べ、悪い枚を抜いて置き足す (Refs ippoan/alc-app#745)', () => {
      /** 撮る枚の印の並びを順に返す (尽きたら印 1) */
      function takes(tags: number[]) {
        const queue = [...tags]
        veinEnroll.mockImplementation(async () => shotRecord(queue.shift() ?? 1))
      }
      beforeEach(async () => {
        const { clearVeinLines } = await import('~/utils/vein-line-log')
        clearVeinLines()
      })
      async function lines(withOthers = false): Promise<string[]> {
        const { snapshotVeinLines } = await import('~/utils/vein-line-log')
        return stripRun(snapshotVeinLines()).split('\n').map(l => l.slice(l.indexOf('PC VEIN'))).filter(l => l.startsWith('PC VEIN ENROLL') && (withOthers || !/^PC VEIN ENROLL OTHER[S ]/.test(l)))
      }

      it('★ 撮るごとの判定と「あと N 枚」。最初の 3 枚は判定待ち (比べる相手が少ない) で、6 枚そろったら終わる', async () => {
        const vein = await setup()
        const seen: string[] = []
        veinEnroll.mockImplementation(async () => {
          seen.push(`${vein.shots.value.map(s => s.state).join(',')}|${vein.remaining.value}`)
          return shotRecord(1)
        })
        await vein.enroll('emp-test-1')
        // 撮る前に見えているのは直前までの判定。1 枚目は相手が居ないので判定待ち、2 枚目からは 1 枚目と合うので ○
        // 6 枚の後の照合の撮影は「確認の撮影」
        expect(seen).toEqual(['|6', 'pending|5', 'ok,ok|4', 'ok,ok,ok|3', 'ok,ok,ok,ok|2', 'ok,ok,ok,ok,ok|1', 'ok,ok,ok,ok,ok,ok|0', 'ok,ok,ok,ok,ok,ok,check|0', 'ok,ok,ok,ok,ok,ok,check,check|0'])
        expect(vein.shots.value.map(s => s.state)).toEqual(['ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'check', 'check', 'check'])
        expect(vein.remaining.value).toBe(0)
      })

      it('★ 本人の他の枚のどれとも合わない枚は、4 枚撮ってから抜く。抜いた分を置き足し、6 枚そろったら組む (撮影 7 回)', async () => {
        takes([1, 1, 1, 2, 1, 1, 1])
        const vein = await setup()
        await vein.enroll('emp-test-1')
        expect(veinEnroll).toHaveBeenCalledTimes(10)
        expect(await lines()).toEqual([
          'PC VEIN ENROLL SCORE n=1 bad=- total=1',
          'PC VEIN ENROLL SCORE n=2 bad=- total=2',
          'PC VEIN ENROLL SCORE n=3 bad=- total=3',
          'PC VEIN ENROLL SCORE n=3 bad=4:self total=4',
          'PC VEIN ENROLL SCORE n=4 bad=- total=5',
          'PC VEIN ENROLL SCORE n=5 bad=- total=6',
          'PC VEIN ENROLL SCORE n=6 bad=- total=7',
          'PC VEIN ENROLL CONFIRM shot=8 new=pass:0 old=- streak=1',
          'PC VEIN ENROLL CONFIRM shot=9 new=pass:0 old=- streak=2',
          'PC VEIN ENROLL CONFIRM shot=10 new=pass:0 old=- streak=3',
          'PC VEIN ENROLL CHECK med=1:0,2:0,3:0,5:0,6:0,7:0',
          'PC VEIN ENROLL BASELINE old=- new=3/3:0 pick=new confirm=3',
          'PC VEIN ENROLL DONE kept=6 shots=10 LINE=A',
        ])
        expect(veinSyncWrite).toHaveBeenCalledWith(11, composed([1, 1, 1, 1, 1, 1]))
        expect(vein.shots.value.map(s => `${s.state}:${s.reason}`)).toEqual(['ok:null', 'ok:null', 'ok:null', 'ng:self', 'ok:null', 'ok:null', 'ok:null', 'check:null', 'check:null', 'check:null'])
      })

      it('最初の 3 枚のうちは、本人の他の枚と合わなくても抜かない (4 枚目で判定する)', async () => {
        takes([1, 2, 1, 1, 1, 1, 1])
        const vein = await setup()
        await vein.enroll('emp-test-1')
        const log = await lines()
        // 2 枚目 (印 2) は 4 枚目で初めて「どの枚とも合わない」と決まって抜かれる
        expect(log[1]).toBe('PC VEIN ENROLL SCORE n=2 bad=- total=2')
        expect(log[3]).toBe('PC VEIN ENROLL SCORE n=3 bad=2:self total=4')
        expect(veinEnroll).toHaveBeenCalledTimes(10)
      })

      it('★ 他の人の記録に線を越える枚は、撮った時点で抜く (相手の枠を残す)。氏名・乗務員 id は書かない', async () => {
        // 3 枚目が他の人 (枠 10) に似ている。枠が対応表に無い人 (印 8) に似た 5 枚目は '?'
        getVeinModuleTemplatesMock.mockResolvedValue({ templates: [
          { employee_id: 'emp-other', record: b64(shotRecord(7)), updated_at: 'v1' },
          { employee_id: 'emp-nowhere', record: b64(shotRecord(8)), updated_at: 'v1' },
          // 本人の前の記録 (登録し直し) は他の人にしない。印 1 の撮影は他の人と見なされない
          { employee_id: 'emp-test-1', record: b64(shotRecord(1)), updated_at: 'v1' },
        ] })
        db.loadVeinModuleEntries.mockResolvedValue([{ employeeId: 'emp-other', moduleId: 10, updatedAt: 'v1', approved: true }])
        takes([1, 1, 7, 1, 8, 1, 1, 1])
        const vein = await setup()
        await vein.enroll('emp-test-1')
        const log = await lines()
        expect(log[2]).toBe('PC VEIN ENROLL SCORE n=2 bad=3:other:10 total=3')
        expect(log[4]).toBe('PC VEIN ENROLL SCORE n=3 bad=5:other:? total=5')
        expect(log.at(-1)).toBe('PC VEIN ENROLL DONE kept=6 shots=11 LINE=A')
        expect(vein.shots.value[2]).toEqual({ n: 3, state: 'ng', reason: 'other' })
        expect(veinSyncWrite).toHaveBeenCalledWith(11, composed([1, 1, 1, 1, 1, 1]))
      })

      it('★ 10 回撮っても 6 枚そろわなければ失敗: 理由を出し、何も保存せず、枠も空ける。FAIL の行は 1 本だけ', async () => {
        // 毎回ちがう指 (どの枚とも合わない) → 4 枚目で全部抜かれ、以後も比べる相手が足りず 6 枚に届かない
        takes([1, 2, 3, 4, 5, 6, 7 + 10, 8 + 10, 9 + 10, 10 + 10])
        const vein = await setup()
        await vein.enroll('emp-test-1')
        expect(veinEnroll).toHaveBeenCalledTimes(10)
        expect(vein.error.value).toBe(withHint(VEIN_ENROLL_NOT_ENOUGH_MESSAGE))
        expect(vein.registered.value).toBe(false)
        expect(putVeinModuleRecordMock).not.toHaveBeenCalled()
        expect(veinSyncWrite).not.toHaveBeenCalled()
        expect(veinSyncClear).toHaveBeenCalledWith(11)
        expect(db.putVeinModuleEntry).not.toHaveBeenCalled()
        const log = await lines()
        expect(log.filter(l => l.includes('FAIL'))).toHaveLength(1)
        expect(log.at(-1)).toMatch(/^PC VEIN ENROLL FAIL reason=not_enough kept=\d total=10 self=\d+ other=0$/)
        expect(veinSay).toHaveBeenLastCalledWith('FAILED')
      })

      it('他の人に似た枚で 6 枚そろわなかったときは、その旨の文言にする', async () => {
        getVeinModuleTemplatesMock.mockResolvedValue({ templates: [{ employee_id: 'emp-other', record: b64(shotRecord(7)), updated_at: 'v1' }] })
        takes(Array(10).fill(7))
        const vein = await setup()
        await vein.enroll('emp-test-1')
        expect(vein.error.value).toBe(withHint(VEIN_ENROLL_NEAR_OTHER_MESSAGE))
        const log = await lines()
        expect(log.at(-1)).toBe('PC VEIN ENROLL FAIL reason=not_enough kept=0 total=10 self=0 other=10')
      })

      it('★ 本人の枚どうしの線は端末の設定で A / C を切り替えられる (C は A より緩い)', async () => {
        // 印 5 と印 1 の点数 (50, 50, 80): A (55/55/75) は越えず、C は越える
        fakeWasm.scoreTable = { '1>5': [50, 50, 80], '5>1': [50, 50, 80] }
        const queue = [1, 1, 1, 5, 1, 1, 1]
        veinEnroll.mockImplementation(async () => shotRecord(queue.shift() ?? 1))
        const vein = await setup()
        await vein.enroll('emp-test-1')
        // A: 4 枚目 (印 5) はどの枚とも合わず抜かれて 7 回
        expect((await lines()).at(-1)).toBe('PC VEIN ENROLL DONE kept=6 shots=10 LINE=A')

        localStorage.setItem('alc-vein-enroll-line', 'C')
        queue.splice(0, queue.length, 1, 1, 1, 5, 1, 1, 1, 1, 1)
        vein.reset()
        vein.agreeConsent()
        await vein.enroll('emp-test-1')
        // C: 印 5 も合うので 6 回 (と照合の 3 回) で終わる
        expect((await lines()).at(-1)).toBe('PC VEIN ENROLL DONE kept=6 shots=9 LINE=C')
      })

      it('★ 他の人の線は厳しい線 (s2 >= 76 かつ粗い比較 <= 30)。越えた枚の OTHER 行に coarse を出し、規則だけ越えた相手は NEAR で参考に出す (抜かない)', async () => {
        getVeinModuleTemplatesMock.mockResolvedValue({ templates: [
          { employee_id: 'abcdef12-0000', record: b64(shotRecord(6)), updated_at: 'v1' },
          { employee_id: '12345678-0000', record: b64(shotRecord(5)), updated_at: 'v1' },
        ] })
        // 撮影 (印 1) → 印 6 の人は s2=76・粗い比較 30 で他の人 / 印 5 の人は s2=75 (規則 A は越える) で NEAR
        fakeWasm.scoreTable = { '6>1': [60, 60, 76], '5>1': [60, 60, 75] }
        fakeWasm.coarse = { '6>1': 30, '5>1': 12 }
        const queue = [1]
        veinEnroll.mockImplementation(async () => shotRecord(queue.shift() ?? 2))
        const vein = await setup()
        await vein.enroll('emp-test-1')
        const log = await lines(true)
        expect(log).toContain('PC VEIN ENROLL OTHER shot=1 slot=? emp=abcdef12 scores=60,60,76 coarse=30 rule=A')
        expect(log).toContain('PC VEIN ENROLL NEAR shot=1 emp=12345678 scores=60,60,75 coarse=12')
        // 粗い比較が出せない相手は、規則を越えていれば NEAR に coarse=- で出る
        fakeWasm.coarse = { '6>1': 30, '5>1': null }
        queue.splice(0, queue.length, 1)
        await vein.enroll('emp-test-1')
        expect((await lines(true)).slice(log.length)).toContain('PC VEIN ENROLL NEAR shot=1 emp=12345678 scores=60,60,75 coarse=-')
        const logAfter = (await lines(true)).length
        // 粗い比較が 31 なら他の人にならず、NEAR に回る (抜かれない)
        fakeWasm.coarse = { '6>1': 31, '5>1': 12 }
        queue.splice(0, queue.length, 1)
        await vein.enroll('emp-test-1')
        const log2 = (await lines(true)).slice(logAfter)
        expect(log2.some(l => l.includes('PC VEIN ENROLL OTHER shot=1'))).toBe(false)
        expect(log2).toContain('PC VEIN ENROLL NEAR shot=1 emp=abcdef12 scores=60,60,76 coarse=31')
      })

      it('★ 登録が失敗したら (撮れない・足りない・例外すべて)、指静脈の行を R2 へ上げる。Vein Station が無ければ飛ばす', async () => {
        veinEnroll.mockRejectedValue(new Error('NO_FINGER'))
        const vein = await setup()
        await vein.enroll('emp-test-1')
        expect(veinLogUpload).toHaveBeenCalledWith('on_demand')

        // Vein Station が外れていれば、送らない
        veinLogUpload.mockClear()
        veinEnroll.mockImplementation(async () => { veinIsConnected.value = false; throw new Error('TIMEOUT') })
        vein.reset()
        vein.agreeConsent()
        await vein.enroll('emp-test-1')
        expect(veinLogUpload).not.toHaveBeenCalled()
        veinIsConnected.value = true

        veinLogUpload.mockClear()
        takes(Array.from({ length: 10 }, (_, i) => i + 20))
        vein.reset()
        vein.agreeConsent()
        await vein.enroll('emp-test-1')
        expect(vein.error.value).toBe(withHint(VEIN_ENROLL_NOT_ENOUGH_MESSAGE))
        expect(veinLogUpload).toHaveBeenCalledTimes(1)

        // 成功したときも上げる (失敗と同じ)。上げられなくても成功のまま
        veinLogUpload.mockClear()
        veinEnroll.mockImplementation(async () => shotRecord(1))
        vein.reset()
        vein.agreeConsent()
        await vein.enroll('emp-test-1')
        expect(vein.registered.value).toBe(true)
        await vi.waitFor(() => expect(veinLogUpload).toHaveBeenCalledWith('on_demand'))
        veinLogUpload.mockReset().mockRejectedValue(new Error('R2 down'))
        vein.reset()
        vein.agreeConsent()
        await vein.enroll('emp-test-1')
        expect(vein.registered.value).toBe(true)
        expect(vein.error.value).toBeNull()
        const { snapshotVeinLines } = await import('~/utils/vein-line-log')
        await vi.waitFor(() => expect(stripRun(snapshotVeinLines())).toContain('PC VEIN LOGUPLOAD FAILED R2 down'))
        // Error でない失敗も同じ
        veinLogUpload.mockReset().mockRejectedValue('R2 plain')
        vein.reset()
        vein.agreeConsent()
        await vein.enroll('emp-test-1')
        await vi.waitFor(() => expect(stripRun(snapshotVeinLines())).toContain('PC VEIN LOGUPLOAD FAILED R2 plain'))
        // Vein Station が無ければ成功でも送らない
        veinLogUpload.mockReset()
        veinEnroll.mockImplementation(async () => { veinIsConnected.value = false; return shotRecord(1) })
        vein.reset()
        vein.agreeConsent()
        await vein.enroll('emp-test-1')
        await flushPromises()
        expect(veinLogUpload).not.toHaveBeenCalled()
      })

      it('★ 終わりに結果を管理者へメールで知らせる (成功): 撮影回数・線・承認・枚ごとの判定・他の人と似た枚・参考。待たず、氏名は送らない', async () => {
        getVeinModuleTemplatesMock.mockResolvedValue({ templates: [
          { employee_id: 'abcdef12-0000-0000-0000-000000000001', record: b64(shotRecord(6)), updated_at: 'v1' },
          { employee_id: '12345678-0000-0000-0000-000000000002', record: b64(shotRecord(5)), updated_at: 'v1' },
        ] })
        fakeWasm.scoreTable = { '6>1': [60, 60, 76], '5>1': [60, 60, 75] }
        fakeWasm.coarse = { '6>1': 30, '5>1': null }
        const queue = [1]
        veinEnroll.mockImplementation(async () => shotRecord(queue.shift() ?? 2))
        // 送るのを待たない: 返らない送信でも登録は終わる
        postVeinEnrollReportMock.mockReturnValue(new Promise(() => {}))
        const vein = await setup()
        await vein.enroll('emp-test-1')
        expect(vein.registered.value).toBe(true)
        expect(postVeinEnrollReportMock).toHaveBeenCalledTimes(1)
        const [report, scope] = postVeinEnrollReportMock.mock.calls[0]!
        expect(scope).toBe('default')
        expect(report).toEqual({
          result: 'success',
          employee_id: 'emp-test-1',
          run_id: expect.stringMatching(UUID),
          shots: 10,
          kept: 6,
          line: 'A',
          outcome: 'pending',
          others_skipped: 0,
          shot_results: [
            { n: 1, verdict: 'other', rival: { employee_id: 'abcdef12-0000-0000-0000-000000000001', scores: [60, 60, 76], coarse: 30 } },
            ...[2, 3, 4, 5, 6, 7].map(n => ({ n, verdict: 'ok' })),
            // 記録に入れなかった照合の撮影は使わない枚 (self)
            ...[8, 9, 10].map(n => ({ n, verdict: 'self' })),
          ],
          near: [{ shot: 1, employee_id: '12345678-0000-0000-0000-000000000002', scores: [60, 60, 75], coarse: null }],
        })
      })

      it('★ 終わりに結果を管理者へメールで知らせる (失敗): 理由・自分の他の枚と合わない・他の人と似た。重複の文言 (氏名入り) は送らない', async () => {
        getVeinModuleTemplatesMock.mockResolvedValue({ templates: [{ employee_id: 'emp-other-full-id', record: b64(shotRecord(7)), updated_at: 'v1' }] })
        takes(Array(10).fill(7))
        const vein = await setup()
        await vein.enroll('emp-test-1')
        const report = postVeinEnrollReportMock.mock.calls[0]![0]
        expect(report).toMatchObject({ result: 'failure', employee_id: 'emp-test-1', reason: 'not_enough', shots: 10, kept: 0, line: 'A', others_skipped: 0 })
        expect(report.outcome).toBeUndefined()
        expect(report.shot_results).toHaveLength(10)
        expect(report.shot_results[0]).toEqual({ n: 1, verdict: 'other', rival: { employee_id: 'emp-other-full-id', scores: [80, 80, 90], coarse: 0 } })

        // 他の人の記録を取れない: 撮る前に止まるので撮影は無い
        postVeinEnrollReportMock.mockClear()
        getVeinModuleTemplatesMock.mockRejectedValue(new Error('offline'))
        vein.reset()
        vein.agreeConsent()
        await vein.enroll('emp-test-1')
        expect(postVeinEnrollReportMock.mock.calls[0]![0]).toEqual({ result: 'failure', employee_id: 'emp-test-1', run_id: expect.stringMatching(UUID), reason: 'others_unavailable', shot_images: [] })

        // 撮れなかった (例外): 文言を 1 行・64 文字までにして理由にする
        postVeinEnrollReportMock.mockClear()
        getVeinModuleTemplatesMock.mockResolvedValue({ templates: [] })
        veinEnroll.mockRejectedValue(new Error(`NO\nFINGER ${'x'.repeat(100)}`))
        vein.reset()
        vein.agreeConsent()
        await vein.enroll('emp-test-1')
        const thrown = postVeinEnrollReportMock.mock.calls[0]![0]
        expect(thrown.reason).toBe(`NO FINGER ${'x'.repeat(54)}`)
        expect(thrown.shots).toBeUndefined()
        // Error でない失敗
        postVeinEnrollReportMock.mockClear()
        veinEnroll.mockRejectedValue('boom')
        vein.reset()
        vein.agreeConsent()
        await vein.enroll('emp-test-1')
        expect(postVeinEnrollReportMock.mock.calls[0]![0].reason).toBe('boom')
      })

      it('★ 登録 1 回ごとに番号 (UUID) を作り、その回の PC VEIN ENROLL の行すべてに run= で入れ、報告の run_id にも載せる。回ごとに違う (Refs ippoan/alc-app-s3#390)', async () => {
        const { snapshotVeinLines, clearVeinLines } = await import('~/utils/vein-line-log')
        const runsOf = () => snapshotVeinLines().split('\n').filter(l => l.includes('PC VEIN ENROLL')).map(l => /PC VEIN ENROLL\S*(?: [A-Z_]+)? run=(\S+) /.exec(l)?.[1] ?? 'none')
        // 成功の回: OTHERS・CAP・OTHER・NEAR・SCORE・DONE
        getVeinModuleTemplatesMock.mockResolvedValue({ templates: [
          { employee_id: 'abcdef12-0000-0000-0000-000000000001', record: b64(shotRecord(6)), updated_at: 'v1' },
          { employee_id: '12345678-0000-0000-0000-000000000002', record: b64(shotRecord(5)), updated_at: 'v1' },
        ] })
        fakeWasm.scoreTable = { '6>1': [60, 60, 76], '5>1': [60, 60, 75] }
        fakeWasm.coarse = { '6>1': 30, '5>1': null }
        const queue = [1]
        veinEnroll.mockImplementation(async (_id: number, _t: unknown, _n: number, onCap?: (c: { gray: number | null }) => void) => {
          onCap?.({ gray: 50 })
          return shotRecord(queue.shift() ?? 2)
        })
        const vein = await setup()
        await vein.enroll('emp-test-1')
        expect(vein.registered.value).toBe(true)
        const first = runsOf()
        const kinds = snapshotVeinLines().split('\n').filter(l => l.includes('PC VEIN ENROLL ')).map(l => /PC VEIN ENROLL (\S+)/.exec(l)![1])
        expect(new Set(kinds)).toEqual(new Set(['OTHERS', 'CAP', 'SCORE', 'OTHER', 'NEAR', 'CONFIRM', 'CHECK', 'BASELINE', 'DONE']))
        expect(new Set(first).size).toBe(1)
        expect(first[0]).toMatch(UUID)
        expect(postVeinEnrollReportMock.mock.calls[0]![0].run_id).toBe(first[0])
        // 行の後ろの形は変えない (run= は種類の直後に入るだけ)
        expect(snapshotVeinLines()).toContain(`PC VEIN ENROLL DONE run=${first[0]} kept=6 shots=10 LINE=A`)
        // 失敗の回: MISS・FAIL (not_enough)・報告の失敗 (ENROLLREPORT FAILED)。番号は前の回と違う
        clearVeinLines()
        postVeinEnrollReportMock.mockClear().mockRejectedValue(new Error('offline'))
        getVeinModuleTemplatesMock.mockResolvedValue({ templates: [] })
        veinEnroll.mockRejectedValue(new Error('NO_FINGER'))
        vein.reset()
        vein.agreeConsent()
        await vein.enroll('emp-test-1')
        await flushPromises()
        const second = runsOf()
        expect(snapshotVeinLines()).toContain(`PC VEIN ENROLL FAIL run=${second[0]} reason=no_capture`)
        expect(snapshotVeinLines()).toContain(`PC VEIN ENROLLREPORT FAILED run=${second[0]} offline`)
        expect(new Set(second).size).toBe(1)
        expect(second[0]).toMatch(UUID)
        expect(second[0]).not.toBe(first[0])
        expect(postVeinEnrollReportMock.mock.calls[0]![0].run_id).toBe(second[0])
        // 撮る前の失敗 (FAIL others_unavailable) と、採点以外の失敗 (FAILED) にも入る
        clearVeinLines()
        postVeinEnrollReportMock.mockReset().mockResolvedValue({ sent: true })
        getVeinModuleTemplatesMock.mockRejectedValue(new Error('offline'))
        vein.reset()
        vein.agreeConsent()
        await vein.enroll('emp-test-1')
        const third = postVeinEnrollReportMock.mock.calls[0]![0].run_id
        expect(snapshotVeinLines()).toContain(`PC VEIN ENROLL FAIL run=${third} reason=others_unavailable`)
        clearVeinLines()
        postVeinEnrollReportMock.mockClear()
        getVeinModuleTemplatesMock.mockResolvedValue({ templates: [] })
        veinEnroll.mockRejectedValue(new Error('TIMEOUT'))
        vein.reset()
        vein.agreeConsent()
        await vein.enroll('emp-test-1')
        const fourth = postVeinEnrollReportMock.mock.calls[0]![0].run_id
        expect(snapshotVeinLines()).toContain(`PC VEIN ENROLL FAILED run=${fourth} STATUS=- CODE=- TIMEOUT`)
        expect(new Set([first[0], second[0], third, fourth]).size).toBe(4)
      })

      it('★ 失敗の報告にだけ、その回に撮った枚 (抜いた枚も) を撮った順に shot_images で添える。成功では付けない。撮影はログ・コンソールに出さない (Refs ippoan/alc-app-s3#390)', async () => {
        const { snapshotVeinLines } = await import('~/utils/vein-line-log')
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const log = vi.spyOn(console, 'log').mockImplementation(() => {})
        // 撮った枚は全部、他の人に似ているので抜かれる (10 回で失敗)。撮影の失敗 (MISS) は枚に数えない
        getVeinModuleTemplatesMock.mockResolvedValue({ templates: [{ employee_id: 'emp-other-full-id', record: b64(shotRecord(7)), updated_at: 'v1' }] })
        const results: Array<Error | null> = [null, new Error('NO_FINGER'), ...Array(8).fill(null)]
        veinEnroll.mockImplementation(async () => {
          const r = results.shift()
          if (r) throw r
          return new Uint8Array([7, 0xA0 + results.length, 0xF1])
        })
        const vein = await setup()
        await vein.enroll('emp-test-1')
        const report = postVeinEnrollReportMock.mock.calls[0]![0]
        expect(report).toMatchObject({ result: 'failure', reason: 'not_enough', shots: 9, kept: 0 })
        expect(report.shot_results.every((r: { verdict: string }) => r.verdict === 'other')).toBe(true)
        // n は撮った順 1 始まり。shot は記録のバイト列の base64。抜いた枚も全部
        expect(report.shot_images).toEqual([9, 7, 6, 5, 4, 3, 2, 1, 0].map((left, i) => ({ n: i + 1, shot: b64(new Uint8Array([7, 0xA0 + left, 0xF1])) })))
        // 撮影は機体ログ・診断ログ・コンソールに出さない
        const secrets = report.shot_images.map((s: { shot: string }) => s.shot)
        const outputs = [snapshotVeinLines(), JSON.stringify(diag.appendDiag.mock.calls), JSON.stringify(warn.mock.calls), JSON.stringify(log.mock.calls)]
        for (const out of outputs) for (const secret of secrets) expect(out).not.toContain(secret)
        // 撮るのは 10 回までなので、上限 (撮る総数の上限と同じ 15。サーバーの枚ごとの判定の上限 20 の内) に届かない
        expect(REPORT_SHOT_IMAGES_MAX).toBe(15)
        expect(REPORT_SHOT_IMAGES_MAX).toBeGreaterThanOrEqual(VEIN_ENROLL_MAX_SHOTS)
        // 成功の回は付けない
        postVeinEnrollReportMock.mockClear()
        getVeinModuleTemplatesMock.mockResolvedValue({ templates: [] })
        veinEnroll.mockImplementation(async () => shotRecord(1))
        vein.reset()
        vein.agreeConsent()
        await vein.enroll('emp-test-1')
        expect(vein.registered.value).toBe(true)
        expect(postVeinEnrollReportMock.mock.calls[0]![0]).not.toHaveProperty('shot_images')
        warn.mockRestore()
        log.mockRestore()
      })

      it('★ 結果の送信が失敗しても (404・通信) 登録は止めず、診断ログに残すだけ。相手の乗務員 id が無い枚は自分の枚と合わない扱い', async () => {
        postVeinEnrollReportMock.mockRejectedValue(new Error('API エラー (404)\nnot found'))
        const vein = await setup()
        await vein.enroll('emp-test-1')
        await flushPromises()
        expect(vein.registered.value).toBe(true)
        // 乗務員 id を持たない相手 (id が空) に似た枚は、メールに出せないので自分の他の枚と合わない扱い。参考にも出さない
        getVeinModuleTemplatesMock.mockResolvedValue({ templates: [{ employee_id: '', record: b64(shotRecord(6)), updated_at: 'v1' }] })
        fakeWasm.scoreTable = { '6>1': [60, 60, 76], '6>2': [60, 60, 75] }
        fakeWasm.coarse = { '6>1': 30, '6>2': 12 }
        postVeinEnrollReportMock.mockClear().mockResolvedValue({ sent: true })
        const queue = [1]
        veinEnroll.mockImplementation(async () => shotRecord(queue.shift() ?? 2))
        vein.reset()
        vein.agreeConsent()
        await vein.enroll('emp-test-1')
        const anon = postVeinEnrollReportMock.mock.calls[0]![0]
        expect(anon.shot_results[0]).toEqual({ n: 1, verdict: 'self' })
        expect(anon.near).toEqual([])
        const { snapshotVeinLines } = await import('~/utils/vein-line-log')
        expect(stripRun(snapshotVeinLines())).toContain('PC VEIN ENROLLREPORT FAILED API エラー (404) not found')
        postVeinEnrollReportMock.mockRejectedValue('plain failure')
        vein.reset()
        vein.agreeConsent()
        await vein.enroll('emp-test-1')
        await flushPromises()
        expect(stripRun(snapshotVeinLines())).toContain('PC VEIN ENROLLREPORT FAILED plain failure')
      })

      it('★ 登録し直しが要る人 (記録の中で合わない本が 3 本以上) は比べる相手から外す。良い相手には今までどおり other で抜く', async () => {
        // 印 7 の人: 本が 4 本とも別の印 (どの本とも合わない = 合わない本 4) → 外す。印 8 の人: 本が全部同じ印 (合わない本 0) → 残す
        fakeWasm.books = { 7: [71, 72, 73, 74], 8: [8, 8, 8, 8] }
        getVeinModuleTemplatesMock.mockResolvedValue({ templates: [
          { employee_id: 'emp-bad', record: b64(shotRecord(7)), updated_at: 'v1' },
          { employee_id: 'emp-good', record: b64(shotRecord(8)), updated_at: 'v1' },
        ] })
        // 撮影 1 と 3 は悪い相手 (印 7 = 本 71 など) には合わないが、念のため悪い相手に合う撮影 (印 7 そのもの) を混ぜる
        fakeWasm.scoreTable = { '7>2': [90, 90, 90], '7>1': [90, 90, 90] }
        db.loadVeinModuleEntries.mockResolvedValue([{ employeeId: 'emp-good', moduleId: 15, updatedAt: 'v1', approved: true }])
        takes([1, 8, 1, 1, 1, 1, 1])
        const vein = await setup()
        await vein.enroll('emp-test-1')
        const log = await lines(true)
        expect(log[0]).toBe('PC VEIN ENROLL OTHERS kept=1 skipped=1')
        // 悪い相手に合う撮影 (1) は other で抜かれない。良い相手 (印 8) に合う 2 枚目だけ other:15
        expect(log.some(l => l.includes('bad=2:other:15'))).toBe(true)
        // 誰と似ていたか: 枠・相手の id の頭 8 文字・点数・線 (氏名は書かない)
        expect(log).toContain('PC VEIN ENROLL OTHER shot=2 slot=15 emp=emp-good scores=80,80,90 coarse=0 rule=A')
        expect(log.filter(l => l.includes(':other:')).length).toBe(1)
        expect(vein.registered.value).toBe(true)
      })

      it('他の人の記録を取れなかったら、撮り始めず、今ある本人の記録も外さない', async () => {
        getVeinModuleTemplatesMock.mockRejectedValue(new Error('API エラー (503)'))
        const vein = await setup()
        await vein.enroll('emp-test-1')
        expect(vein.error.value).toBe(withHint(VEIN_ENROLL_OTHERS_UNAVAILABLE_MESSAGE))
        expect(veinEnroll).not.toHaveBeenCalled()
        expect(db.deleteVeinModuleEntry).not.toHaveBeenCalled()
        expect(veinSay).toHaveBeenLastCalledWith('FAILED')
        const log = await lines()
        expect(log.at(-1)).toBe('PC VEIN ENROLL FAIL reason=others_unavailable')
      })

      it('読めない撮影・読めない記録は線を越えない扱い。組み直せなければ失敗してモジュールの枠も空ける', async () => {
        // 印 3 の記録は特徴量を取り出せない (組み直しで失敗)。採点では他の印と合わないが、6 枚そろった後に組むときに分かる
        fakeWasm.scoreTable = { '3>3': null, '1>3': null, '3>1': null }
        takes([3, 3, 3, 3, 3, 3])
        fakeWasm.unreadable.add(3)
        const vein = await setup()
        await vein.enroll('emp-test-1')
        // 印 3 どうしも読めず (null) どの枚も合わないので、10 回まで撮って足りない
        expect(vein.error.value).toBe(withHint(VEIN_ENROLL_NOT_ENOUGH_MESSAGE))

        // 採点は通るが、組み直しで読めない
        fakeWasm.scoreTable = {}
        fakeWasm.unreadable.clear()
        fakeWasm.unreadable.add(1)
        veinSyncClear.mockClear()
        vein.reset(); vein.agreeConsent()
        await vein.enroll('emp-test-1')
        expect(vein.error.value).toBe(withHint('撮った指の記録を読めませんでした'))
        expect(veinSyncClear).toHaveBeenCalledWith(11)
        expect(putVeinModuleRecordMock).not.toHaveBeenCalled()
      })

      it('組んだ記録を枠へ書けなかったら、枠を空けて失敗する (預けない)', async () => {
        veinSyncWrite.mockRejectedValue(new Error('RC=01'))
        const vein = await setup()
        await vein.enroll('emp-test-1')
        expect(vein.error.value).toBe(withHint('RC=01'))
        expect(veinSyncClear).toHaveBeenCalledWith(11)
        expect(putVeinModuleRecordMock).not.toHaveBeenCalled()
      })

      describe('★ 6 枚の後の確かめの照合: 記録に入れない撮影で 3 回続けて合格するまで (Refs ippoan/alc-app-s3#390)', () => {
        const confirmLines = async () => (await lines()).filter(l => /CONFIRM|SWAP|CHECK|BASELINE|CHOICE|DONE/.test(l))
        const verdicts = () => postVeinEnrollReportMock.mock.calls[0]![0].shot_results.map((r: { n: number; verdict: string }) => `${r.n}:${r.verdict}`)

        it('★ 3 回続けて合格で終わる。確かめの撮影は記録に入れず、組む・書く・送るは 1 回。間は「確かめ k/3」の数を持つ (今の記録が無い人)', async () => {
          const vein = await setup()
          const streaks: Array<number | null> = []
          veinEnroll.mockImplementation(async () => {
            streaks.push(vein.confirmStreak.value)
            return shotRecord(1)
          })
          await vein.enroll('emp-test-1')
          expect(vein.registered.value).toBe(true)
          expect(veinEnroll).toHaveBeenCalledTimes(9)
          expect(streaks).toEqual([null, null, null, null, null, null, 0, 1, 2])
          expect(vein.confirmStreak.value).toBeNull()
          expect(await confirmLines()).toEqual([
            'PC VEIN ENROLL CONFIRM shot=7 new=pass:0 old=- streak=1',
            'PC VEIN ENROLL CONFIRM shot=8 new=pass:0 old=- streak=2',
            'PC VEIN ENROLL CONFIRM shot=9 new=pass:0 old=- streak=3',
            'PC VEIN ENROLL CHECK med=1:0,2:0,3:0,4:0,5:0,6:0',
            'PC VEIN ENROLL BASELINE old=- new=3/3:0 pick=new confirm=3',
            'PC VEIN ENROLL DONE kept=6 shots=9 LINE=A',
          ])
          expect(vein.baselineCompare.value).toEqual({ old: null, next: { passes: 3, worst: 0, total: 3 } })
          expect(veinSyncWrite).toHaveBeenCalledTimes(1)
          expect(veinSyncWrite).toHaveBeenCalledWith(11, RECORD)
          expect(putVeinModuleRecordMock).toHaveBeenCalledTimes(1)
          expect(vein.strictChoice.value).toBeNull()
          expect(verdicts()).toEqual(['1:ok', '2:ok', '3:ok', '4:ok', '5:ok', '6:ok', '7:self', '8:self', '9:self'])
          vein.reset()
          expect(vein.baselineCompare.value).toBeNull()
        })

        it('★ 2 回合格しても 3 回続かなければ採らない (本番 02:32: 弱い記録を 2 回だけの測りで採った例)。外れたら数え直す', async () => {
          // 9 枚目 (印 6) は記録に合わず、本人の枚ともゆるい線で合わない (組み直しに使えない)
          takes([1, 1, 1, 1, 1, 1, 1, 1, 6, 1, 1, 1])
          const vein = await setup()
          await vein.enroll('emp-test-1')
          expect(vein.registered.value).toBe(true)
          expect(veinEnroll).toHaveBeenCalledTimes(12)
          expect(await confirmLines()).toEqual([
            'PC VEIN ENROLL CONFIRM shot=7 new=pass:0 old=- streak=1',
            'PC VEIN ENROLL CONFIRM shot=8 new=pass:0 old=- streak=2',
            'PC VEIN ENROLL CONFIRM shot=9 new=fail:0 old=- streak=0',
            'PC VEIN ENROLL SWAP shot=9 replace=- cur=2/2:0 reason=loose',
            'PC VEIN ENROLL CONFIRM shot=10 new=pass:0 old=- streak=1',
            'PC VEIN ENROLL CONFIRM shot=11 new=pass:0 old=- streak=2',
            'PC VEIN ENROLL CONFIRM shot=12 new=pass:0 old=- streak=3',
            'PC VEIN ENROLL CHECK med=1:0,2:0,3:0,4:0,5:0,6:0',
            'PC VEIN ENROLL BASELINE old=- new=5/6:0 pick=new confirm=6',
            'PC VEIN ENROLL DONE kept=6 shots=12 LINE=A',
          ])
          expect(vein.baselineCompare.value).toEqual({ old: null, next: { passes: 5, worst: 0, total: 6 } })
        })

        it('★ 外れた撮影を候補に組み直し、数え直して新しい撮影で 3 回確かめる。測りに組み直しの材料 (入れた撮影) を混ぜない', async () => {
          // 1 枚目 (印 4) は本人とゆるい線で合う (6 枚に残る) が、それを先頭に組んだ記録は確かめの撮影 (印 1) に厳しい線で届かない
          fakeWasm.scoreTable = { '1>4': [80, 80, 90], '4>1': [80, 80, 72] }
          takes([4, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1])
          const vein = await setup()
          const streaks: Array<number | null> = []
          veinEnroll.mockImplementation(async () => {
            streaks.push(vein.confirmStreak.value)
            return shotRecord(streaks.length === 1 ? 4 : 1)
          })
          await vein.enroll('emp-test-1')
          expect(vein.registered.value).toBe(true)
          expect(veinEnroll).toHaveBeenCalledTimes(11)
          expect(streaks.slice(6)).toEqual([0, 0, 0, 1, 2])
          expect(await confirmLines()).toEqual([
            // 最初の確かめが外れた: 測る撮影が他に無いので入れない
            'PC VEIN ENROLL CONFIRM shot=7 new=fail:0 old=- streak=0',
            'PC VEIN ENROLL SWAP shot=7 replace=- cur=0/0:- reason=no_measure',
            // 2 回目も外れた: 7 枚目で測り、1 枚目の位置に入れると合格する
            'PC VEIN ENROLL CONFIRM shot=8 new=fail:0 old=- streak=0',
            'PC VEIN ENROLL SWAP shot=8 replace=1 cur=0/1:0 new=1/1:0',
            'PC VEIN ENROLL CONFIRM shot=9 new=pass:0 old=- streak=1',
            'PC VEIN ENROLL CONFIRM shot=10 new=pass:0 old=- streak=2',
            'PC VEIN ENROLL CONFIRM shot=11 new=pass:0 old=- streak=3',
            'PC VEIN ENROLL CHECK med=8:0,2:0,3:0,4:0,5:0,6:0',
            // 測りは記録に入れていない 7・9・10・11 枚目 (入れた 8 枚目は除く)
            'PC VEIN ENROLL BASELINE old=- new=4/4:0 pick=new confirm=5',
            'PC VEIN ENROLL DONE kept=6 shots=11 LINE=A',
          ])
          expect(vein.baselineCompare.value).toEqual({ old: null, next: { passes: 4, worst: 0, total: 4 } })
          expect(veinSyncWrite).toHaveBeenCalledTimes(1)
          expect(veinSyncWrite).toHaveBeenCalledWith(11, composed([1, 1, 1, 1, 1, 1]))
          expect(putVeinModuleRecordMock).toHaveBeenCalledTimes(1)
          expect(vein.shots.value.map(s => `${s.n}:${s.state}`)).toEqual(['1:ng', '2:ok', '3:ok', '4:ok', '5:ok', '6:ok', '7:check', '8:ok', '9:check', '10:check', '11:check'])
          expect(verdicts()).toEqual(['1:self', '2:ok', '3:ok', '4:ok', '5:ok', '6:ok', '7:self', '8:ok', '9:self', '10:self', '11:self'])
        })

        it('★ 入れると組み直す前より悪くなる候補は入れない (worse)。数え直しはする', async () => {
          // 印 7 の撮影は本人の枚とゆるい線で合うが、記録との粗い比較が遠い (確かめは外れる)。印 7 の入った記録は印 1 の撮影に遠い
          fakeWasm.scoreTable = { '1>7': [80, 80, 90], '7>1': [80, 80, 90] }
          fakeWasm.coarse = { '1>7': 50, '7>1': 40 }
          fakeWasm.recordTag = enroll => enroll[0] === 0xDE ? (enroll.includes(7) ? 7 : enroll[4]!) : enroll[0]!
          takes([1, 1, 1, 1, 1, 1, 1, 7, 1, 1, 1])
          const vein = await setup()
          await vein.enroll('emp-test-1')
          expect(vein.registered.value).toBe(true)
          expect(await confirmLines()).toEqual([
            'PC VEIN ENROLL CONFIRM shot=7 new=pass:0 old=- streak=1',
            'PC VEIN ENROLL CONFIRM shot=8 new=fail:50 old=- streak=0',
            'PC VEIN ENROLL SWAP shot=8 replace=- cur=1/1:0 new=0/1:40 reason=worse',
            'PC VEIN ENROLL CONFIRM shot=9 new=pass:0 old=- streak=1',
            'PC VEIN ENROLL CONFIRM shot=10 new=pass:0 old=- streak=2',
            'PC VEIN ENROLL CONFIRM shot=11 new=pass:0 old=- streak=3',
            'PC VEIN ENROLL CHECK med=1:0,2:0,3:0,4:0,5:0,6:0',
            'PC VEIN ENROLL BASELINE old=- new=4/5:50 pick=new confirm=5',
            'PC VEIN ENROLL DONE kept=6 shots=11 LINE=A',
          ])
          expect(veinSyncWrite).toHaveBeenCalledWith(11, RECORD)
        })

        it('★ 他の人に厳しい線で当たる候補 (other)・本人の枚とゆるい線で合わない候補 (loose) は入れない', async () => {
          // 8 枚目 (印 3) は他の人 (印 9) に厳しい線で当たる。9 枚目 (印 2) は本人の枚と合わない。どちらも記録には外れる
          fakeWasm.scoreTable = { '1>3': [80, 80, 72], '3>1': [80, 80, 90], '9>3': [80, 80, 90] }
          fakeWasm.coarse = { '9>3': 10 }
          takes([1, 1, 1, 1, 1, 1, 1, 3, 2, 1, 1, 1])
          const vein = await setup()
          await vein.enroll('emp-test-1')
          expect(vein.registered.value).toBe(true)
          const swaps = (await confirmLines()).filter(l => l.includes('SWAP'))
          expect(swaps).toEqual([
            'PC VEIN ENROLL SWAP shot=8 replace=- cur=1/1:0 reason=other',
            'PC VEIN ENROLL SWAP shot=9 replace=- cur=1/2:0 reason=loose',
          ])
          expect(veinSyncWrite).toHaveBeenCalledWith(11, RECORD)
          expect((await lines()).at(-2)).toBe('PC VEIN ENROLL BASELINE old=- new=4/6:0 pick=new confirm=6')
        })

        it('粗い比較を出せない確かめの撮影は fail:- と残し、最悪も測れない (-) として比べる', async () => {
          fakeWasm.coarse = { '1>5': null }
          takes([1, 1, 1, 1, 1, 1, 5, 1, 1, 1])
          const vein = await setup()
          await vein.enroll('emp-test-1')
          expect(vein.registered.value).toBe(true)
          expect(await lines()).toContain('PC VEIN ENROLL CONFIRM shot=7 new=fail:- old=- streak=0')
          expect(vein.baselineCompare.value).toEqual({ old: null, next: { passes: 3, worst: null, total: 4 } })
        })

        it('照合の撮影で 1 回だけの失敗は数えずに撮り直す (置いた回数には数える)。1 回だけの失敗でない失敗 (RETAKE) は登録を止め、枠を空ける', async () => {
          const results: Array<number | Error> = [1, 1, 1, 1, 1, 1, new Error('NO_FINGER'), 1, 1, 1]
          veinEnroll.mockImplementation(async () => {
            const r = results.shift()
            if (r instanceof Error) throw r
            return shotRecord(r ?? 1)
          })
          const vein = await setup()
          await vein.enroll('emp-test-1')
          expect(vein.registered.value).toBe(true)
          expect(await lines()).toContain('PC VEIN ENROLL MISS confirm=1 kept=6 reason=NO_FINGER')
          expect((await lines()).at(-1)).toBe('PC VEIN ENROLL DONE kept=6 shots=9 LINE=A')

          results.push(1, 1, 1, 1, 1, 1, new Error('RETAKE'))
          veinSyncWrite.mockClear()
          vein.reset()
          vein.agreeConsent()
          await vein.enroll('emp-test-1')
          expect(vein.registered.value).toBe(false)
          expect(vein.error.value).toBe(withHint(VEIN_ENROLL_RETAKE_MESSAGE))
          expect(veinSyncWrite).not.toHaveBeenCalled()
          expect(veinSyncClear).toHaveBeenCalledWith(11)
          expect(vein.confirmStreak.value).toBeNull()
        })

        describe('★ 撮る総数 15・置く回数 30 に届いても続けて合格しなければ選ばせる', () => {
          // 今の記録 (印 50) は承認済みで、この端末に配られている。確かめの撮影 (印 2) には今の記録だけが合う
          const OLD = { employee_id: 'emp-test-1', record: b64(shotRecord(50)), updated_at: 'v-old', generation: 3 }
          /**
           * 確かめの撮影が 2 回外れて 1 回合う (印 2 は記録にも本人の枚にも合わない) を繰り返し、3 回続けての合格にも
           * 3 回続けての不合格 (止める) にも届かないまま、撮る総数 15 で選ばせる所まで進める
           */
          async function untilChoice(opts: { old?: boolean } = {}) {
            if (opts.old) {
              getVeinModuleTemplateOrExclusionMock.mockResolvedValue({ template: OLD, excluded: false, trimmed: false })
              fakeWasm.scoreTable = { '50>2': [80, 80, 90] }
              fakeWasm.coarse = { '50>2': 25 }
            }
            takes([1, 1, 1, 1, 1, 1, ...Array.from({ length: 9 }, (_, i) => i % 3 === 2 ? 1 : 2)])
            const { clearVeinLines } = await import('~/utils/vein-line-log')
            clearVeinLines()
            const order: string[] = []
            veinSecurity.mockImplementation(async (level?: number) => { order.push(`security ${level ?? 'read'}`); return level ?? 2 })
            let vein!: ReturnType<typeof useVeinEnroll>
            const wrapper = await mountSuspended(defineComponent({ setup() { vein = useVeinEnroll(); return () => h('div') } }))
            vein.agreeConsent()
            // 選ばせていないときの返事は何もしない
            vein.chooseStrict('register')
            const done = vein.enroll('emp-test-1')
            await vi.waitFor(() => expect(vein.strictChoice.value).not.toBeNull())
            return { vein, wrapper, done, order }
          }
          /** 止めた後の共通の後始末: 組まず・預けず・枠を空け・登録の間だけの厳しさを戻す */
          function expectAborted(vein: ReturnType<typeof useVeinEnroll>, order: string[]) {
            expect(vein.registered.value).toBe(false)
            expect(vein.registering.value).toBe(false)
            expect(vein.strictChoice.value).toBeNull()
            expect(veinSyncWrite).not.toHaveBeenCalled()
            expect(putVeinModuleRecordMock).not.toHaveBeenCalled()
            expect(veinSyncClear).toHaveBeenCalledWith(11)
            expect(order.slice(-2)).toEqual(['security read', 'security 1'])
          }

          it('★ 今の記録が無い人は 2 択 (「もう一度」は上限で押せない・「今の記録を残す」は無い)。「それでも登録する」なら新しい記録で登録する (pick=none)', async () => {
            const { vein, done } = await untilChoice()
            expect(veinEnroll).toHaveBeenCalledTimes(15)
            expect(vein.strictChoice.value).toEqual({ canRetry: false, compare: { old: null, next: { passes: 3, worst: 0, total: 9 } } })
            expect(veinSyncWrite).not.toHaveBeenCalled()
            // 上限の「もう一度」と、今の記録が無いときの「今の記録を残す」は何もしない
            vein.chooseStrict('retry')
            vein.chooseStrict('keep_old')
            expect(vein.strictChoice.value).not.toBeNull()
            vein.chooseStrict('register')
            expect(vein.strictChoice.value).toBeNull()
            await done
            expect(vein.registered.value).toBe(true)
            expect(veinEnroll).toHaveBeenCalledTimes(15)
            expect((await confirmLines()).slice(-4)).toEqual([
              'PC VEIN ENROLL CHECK med=1:0,2:0,3:0,4:0,5:0,6:0',
              'PC VEIN ENROLL CHOICE register',
              'PC VEIN ENROLL BASELINE old=- new=3/9:0 pick=none confirm=9',
              'PC VEIN ENROLL DONE kept=6 shots=15 LINE=A',
            ])
            expect(vein.baselineCompare.value).toEqual({ old: null, next: { passes: 3, worst: 0, total: 9 } })
            expect(veinSyncWrite).toHaveBeenCalledTimes(1)
            expect(veinSyncWrite).toHaveBeenCalledWith(11, RECORD)
            const report = postVeinEnrollReportMock.mock.calls[0]![0]
            expect(report.shots).toBe(15)
            expect(report.shot_results).toHaveLength(15)
          })

          it('★ 今の記録がある人は 3 択: 記録に入れていない確かめの撮影の全部での新旧の比べを出す。「それでも登録する」は pick=none', async () => {
            const { vein, done } = await untilChoice({ old: true })
            expect(getVeinModuleTemplateOrExclusionMock).toHaveBeenCalledWith('emp-test-1', { scope: 'default' })
            expect(vein.strictChoice.value).toEqual({ canRetry: false, compare: { old: { passes: 6, worst: 25, total: 9 }, next: { passes: 3, worst: 0, total: 9 } } })
            expect(await lines()).toContain('PC VEIN ENROLL CONFIRM shot=7 new=fail:0 old=pass:25 streak=0')
            vein.chooseStrict('register')
            await done
            expect(vein.registered.value).toBe(true)
            expect((await confirmLines()).slice(-3, -1)).toEqual(['PC VEIN ENROLL CHOICE register', 'PC VEIN ENROLL BASELINE old=6/9:25 new=3/9:0 pick=none confirm=9'])
            expect(veinSyncWrite).toHaveBeenCalledWith(11, RECORD)
          })

          it('★ 「今の記録を残す」なら組んだ記録を預けず、今の記録を枠に書き戻して対応表に承認済みで入れ直す (pick=old)', async () => {
            const { vein, done } = await untilChoice({ old: true })
            vein.chooseStrict('keep_old')
            await done
            expect(vein.registered.value).toBe(false)
            expect(vein.error.value).toBe(VEIN_ENROLL_KEEP_OLD_MESSAGE)
            expect(veinSyncWrite).toHaveBeenCalledTimes(1)
            expect(veinSyncWrite).toHaveBeenCalledWith(11, shotRecord(50))
            expect(veinSyncClear).not.toHaveBeenCalled()
            expect(putVeinModuleRecordMock).not.toHaveBeenCalled()
            expect(db.putVeinModuleEntry).toHaveBeenCalledWith(expect.objectContaining({ employeeId: 'emp-test-1', moduleId: 11, updatedAt: 'v-old', approved: true, generation: 3 }))
            expect(veinSay).not.toHaveBeenCalledWith('FAILED')
            expect((await confirmLines()).slice(-2)).toEqual(['PC VEIN ENROLL CHOICE keep_old', 'PC VEIN ENROLL BASELINE old=6/9:25 new=3/9:0 pick=old confirm=9'])
            expect((await lines()).some(l => l.startsWith('PC VEIN ENROLL FAILED'))).toBe(false)
            await vi.waitFor(() => expect(postVeinEnrollReportMock).toHaveBeenCalled())
            expect(postVeinEnrollReportMock.mock.calls[0]![0]).toMatchObject({ result: 'failure', reason: 'keep_old' })
          })

          it('★ 確かめの撮影が失敗し続けても、置く回数 (失敗も数える) が 30 に届いたら選ばせる (測れた撮影が無ければ 0 回)', async () => {
            const queue = [1, 1, 1, 1, 1, 1]
            veinEnroll.mockImplementation(async () => {
              const tag = queue.shift()
              // 置き直しの要らない撮影の失敗 (置き直しの要る失敗は 3 回続くと止まる)
              if (tag === undefined) throw new Error('RC=0B')
              return shotRecord(tag)
            })
            const vein = await setup()
            const done = vein.enroll('emp-test-1')
            await vi.waitFor(() => expect(vein.strictChoice.value).not.toBeNull())
            expect(veinEnroll).toHaveBeenCalledTimes(30)
            expect(vein.strictChoice.value).toEqual({ canRetry: false, compare: { old: null, next: { passes: 0, worst: null, total: 0 } } })
            vein.chooseStrict('register')
            await done
            expect(vein.registered.value).toBe(true)
            expect(postVeinEnrollReportMock.mock.calls[0]![0].shots).toBe(6)
            expect((await lines()).filter(l => l.includes('MISS'))).toHaveLength(24)
          })

          it('★ reset で待ちを解き、登録しないで止める (画面に失敗の文言は出さない)', async () => {
            const { vein, done, order } = await untilChoice()
            vein.reset()
            await done
            expectAborted(vein, order)
            expect(vein.error.value).toBeNull()
            expect((await lines()).filter(l => l.includes('CHOICE'))).toEqual(['PC VEIN ENROLL CHOICE abort reason=reset'])
            await vi.waitFor(() => expect(postVeinEnrollReportMock).toHaveBeenCalled())
            expect(postVeinEnrollReportMock.mock.calls[0]![0]).toMatchObject({ result: 'failure', reason: 'choice_reset' })
            // 選ばせていないときの reset は何もしない (行を足さない)
            vein.reset()
            expect((await lines()).filter(l => l.includes('CHOICE'))).toHaveLength(1)
          })

          it('★ 画面を離れたら (unmount) 待ちを解き、登録しないで止める', async () => {
            const { vein, wrapper, done, order } = await untilChoice()
            wrapper.unmount()
            await done
            expectAborted(vein, order)
            expect(vein.error.value).toBeNull()
            expect((await lines()).filter(l => l.includes('CHOICE'))).toEqual(['PC VEIN ENROLL CHOICE abort reason=unmount'])
          })

          it('★ 60 秒返事が無ければ登録しないで止め、その旨を出す (今の記録は書き戻さず、枠を空ける)', async () => {
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
            try {
              const { vein, done, order } = await untilChoice({ old: true })
              // 待つ間の vi.waitFor も偽の時計を少し進めるので、境目は 1 秒の幅で見る
              await vi.advanceTimersByTimeAsync(VEIN_ENROLL_CHOICE_TIMEOUT_MS - 1000)
              expect(vein.strictChoice.value).not.toBeNull()
              await vi.advanceTimersByTimeAsync(1000)
              await done
              expectAborted(vein, order)
              expect(vein.error.value).toBe(withHint(VEIN_ENROLL_CHOICE_TIMEOUT_MESSAGE))
              expect((await lines()).filter(l => l.includes('CHOICE'))).toEqual(['PC VEIN ENROLL CHOICE abort reason=timeout'])
            }
            finally {
              vi.useRealTimers()
            }
          })

          it('返事をした後は 60 秒が過ぎても止めない', async () => {
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
            try {
              const { vein, done } = await untilChoice()
              vein.chooseStrict('register')
              await done
              await vi.advanceTimersByTimeAsync(VEIN_ENROLL_CHOICE_TIMEOUT_MS)
              expect(vein.registered.value).toBe(true)
              expect((await lines()).filter(l => l.includes('abort'))).toEqual([])
            }
            finally {
              vi.useRealTimers()
            }
          })
        })

        describe('★ 確かめの照合が 3 回続けて不合格なら、撮る総数の上限まで撮らずに止める (Refs yhonda-ohishi-alc/alc-app#676)', () => {
          // 今の記録 (印 50) は承認済みで、この端末に配られている
          const OLD = { employee_id: 'emp-test-1', record: b64(shotRecord(50)), updated_at: 'v-old', generation: 3 }

          it('★ (a) 3 回続けて不合格で止め、FAIL 行と文言を出す。登録の API は呼ばず、組んだ記録も書かない。今の記録が無い人は枠を空ける', async () => {
            // 印 2 は記録にも本人の枚にも合わない (組み直しに使えない)
            takes([1, 1, 1, 1, 1, 1, 2, 2, 2])
            const vein = await setup()
            await vein.enroll('emp-test-1')
            expect(vein.registered.value).toBe(false)
            expect(veinEnroll).toHaveBeenCalledTimes(9)
            expect(vein.error.value).toBe(withHint(VEIN_ENROLL_CONFIRM_FAIL_MESSAGE))
            expect(vein.strictChoice.value).toBeNull()
            const log = await lines()
            expect(log.filter(l => /CONFIRM|FAIL|BASELINE|DONE/.test(l))).toEqual([
              'PC VEIN ENROLL CONFIRM shot=7 new=fail:0 old=- streak=0',
              'PC VEIN ENROLL CONFIRM shot=8 new=fail:0 old=- streak=0',
              'PC VEIN ENROLL CONFIRM shot=9 new=fail:0 old=- streak=0',
              'PC VEIN ENROLL FAIL reason=confirm_fail kept=6 total=9 kept_old=0',
            ])
            expect(putVeinModuleRecordMock).not.toHaveBeenCalled()
            expect(veinSyncWrite).not.toHaveBeenCalled()
            expect(veinSyncClear).toHaveBeenCalledWith(11)
            expect(db.putVeinModuleEntry).not.toHaveBeenCalled()
            expect(veinSay).toHaveBeenCalledWith('FAILED')
            await vi.waitFor(() => expect(postVeinEnrollReportMock).toHaveBeenCalled())
            expect(postVeinEnrollReportMock.mock.calls[0]![0]).toMatchObject({ result: 'failure', reason: 'confirm_fail', shots: 9 })
          })

          it('(b) 不合格 2 回 → 合格 → 不合格 2 回では止めない (合格で数え直す)', async () => {
            takes([1, 1, 1, 1, 1, 1, 2, 2, 1, 2, 2, 1, 1, 1])
            const vein = await setup()
            await vein.enroll('emp-test-1')
            expect(vein.registered.value).toBe(true)
            expect(veinEnroll).toHaveBeenCalledTimes(14)
            expect((await lines()).some(l => l.includes('confirm_fail'))).toBe(false)
            expect((await lines()).at(-1)).toBe('PC VEIN ENROLL DONE kept=6 shots=14 LINE=A')
          })

          it('(c) 外れた撮影で組み直しが採られたら (記録が変わった) 数え直す', async () => {
            // 1 枚目 (印 4) を先頭に組んだ記録は確かめの撮影 (印 1) に厳しい線で届かない。2 回目の外れで 1 枚目と入れ替わる
            fakeWasm.scoreTable = { '1>4': [80, 80, 90], '4>1': [80, 80, 72] }
            takes([4, 1, 1, 1, 1, 1, 1, 1, 2, 2, 1, 1, 1])
            const vein = await setup()
            await vein.enroll('emp-test-1')
            expect(vein.registered.value).toBe(true)
            expect(veinEnroll).toHaveBeenCalledTimes(13)
            const log = (await lines()).filter(l => /CONFIRM|SWAP|FAIL/.test(l))
            // 7・8 枚目で 2 回外れ、8 枚目で組み直しが採られる。続く 9・10 枚目の外れは数え直した 1・2 回目
            expect(log.slice(0, 4)).toEqual([
              'PC VEIN ENROLL CONFIRM shot=7 new=fail:0 old=- streak=0',
              'PC VEIN ENROLL SWAP shot=7 replace=- cur=0/0:- reason=no_measure',
              'PC VEIN ENROLL CONFIRM shot=8 new=fail:0 old=- streak=0',
              'PC VEIN ENROLL SWAP shot=8 replace=1 cur=0/1:0 new=1/1:0',
            ])
            expect(log.filter(l => l.startsWith('PC VEIN ENROLL CONFIRM shot=9 ') || l.startsWith('PC VEIN ENROLL CONFIRM shot=10 '))).toEqual([
              'PC VEIN ENROLL CONFIRM shot=9 new=fail:0 old=- streak=0',
              'PC VEIN ENROLL CONFIRM shot=10 new=fail:0 old=- streak=0',
            ])
            expect(log.some(l => l.includes('confirm_fail'))).toBe(false)
            expect((await lines()).at(-1)).toBe('PC VEIN ENROLL DONE kept=6 shots=13 LINE=A')
          })

          it('★ (d) 今の記録がある人は、止めるときに今の記録を枠に書き戻して残す (枠を空けない。対応表も承認済みで入れ直す)', async () => {
            getVeinModuleTemplateOrExclusionMock.mockResolvedValue({ template: OLD, excluded: false, trimmed: false })
            takes([1, 1, 1, 1, 1, 1, 2, 2, 2])
            const vein = await setup()
            await vein.enroll('emp-test-1')
            expect(vein.registered.value).toBe(false)
            expect(vein.error.value).toBe(withHint(VEIN_ENROLL_CONFIRM_FAIL_MESSAGE))
            expect((await lines()).filter(l => l.includes('FAIL'))).toEqual(['PC VEIN ENROLL FAIL reason=confirm_fail kept=6 total=9 kept_old=1'])
            expect(veinSyncWrite).toHaveBeenCalledTimes(1)
            expect(veinSyncWrite).toHaveBeenCalledWith(11, shotRecord(50))
            expect(veinSyncClear).not.toHaveBeenCalled()
            expect(putVeinModuleRecordMock).not.toHaveBeenCalled()
            expect(db.putVeinModuleEntry).toHaveBeenCalledWith(expect.objectContaining({ employeeId: 'emp-test-1', moduleId: 11, updatedAt: 'v-old', approved: true, generation: 3 }))
            await vi.waitFor(() => expect(postVeinEnrollReportMock).toHaveBeenCalled())
            expect(postVeinEnrollReportMock.mock.calls[0]![0]).toMatchObject({ result: 'failure', reason: 'confirm_fail' })
          })
        })

        describe('今の記録との比べ', () => {
          const OLD = { employee_id: 'emp-test-1', record: b64(shotRecord(50)), updated_at: 'v-old', generation: 3 }

          it('★ 今の記録がある人も 3 回続けて合格で終わる。撮影ごとに今の記録の判定も残し、終わりに新旧を比べる (pick=new)', async () => {
            getVeinModuleTemplateOrExclusionMock.mockResolvedValue({ template: OLD, excluded: false, trimmed: false })
            const vein = await setup()
            await vein.enroll('emp-test-1')
            expect(vein.registered.value).toBe(true)
            expect((await confirmLines()).filter(l => /CONFIRM|BASELINE/.test(l))).toEqual([
              'PC VEIN ENROLL CONFIRM shot=7 new=pass:0 old=fail:0 streak=1',
              'PC VEIN ENROLL CONFIRM shot=8 new=pass:0 old=fail:0 streak=2',
              'PC VEIN ENROLL CONFIRM shot=9 new=pass:0 old=fail:0 streak=3',
              'PC VEIN ENROLL BASELINE old=0/3:0 new=3/3:0 pick=new confirm=3',
            ])
            expect(vein.baselineCompare.value).toEqual({ old: { passes: 0, worst: 0, total: 3 }, next: { passes: 3, worst: 0, total: 3 } })
          })

          it('この端末で除外中・取れないときは今の記録が無い人と同じ (old=-)', async () => {
            for (const got of [async () => ({ template: OLD, excluded: true, trimmed: false }), async () => { throw new TypeError('Failed to fetch') }]) {
              getVeinModuleTemplateOrExclusionMock.mockImplementationOnce(got)
              const vein = await setup()
              await vein.enroll('emp-test-1')
              expect(vein.registered.value).toBe(true)
              expect(vein.baselineCompare.value).toEqual({ old: null, next: { passes: 3, worst: 0, total: 3 } })
            }
            expect((await lines()).filter(l => l.includes('BASELINE'))).toEqual(Array(2).fill('PC VEIN ENROLL BASELINE old=- new=3/3:0 pick=new confirm=3'))
          })
        })
      })

      it('reset で判定の表示も戻す', async () => {
        const vein = await setup()
        await vein.enroll('emp-test-1')
        expect(vein.shots.value).toHaveLength(9)
        vein.reset()
        expect(vein.shots.value).toEqual([])
        expect(vein.remaining.value).toBe(VEIN_ENROLL_KEEP)
      })
    })

    it('サーバーが返した参考 (near) の行にも、その回の登録の番号を入れる (Refs ippoan/alc-app-s3#390)', async () => {
      putVeinModuleRecordMock.mockResolvedValueOnce({ employee_id: 'emp-test-1', updated_at: 'v-dev', near: [{ employee_id: 'emp-elsewhere', rule: 'A', scores: [60, 62, 80], coarse: 42 }] })
      const vein = await setup()
      await vein.enroll('emp-test-1')
      const run = postVeinEnrollReportMock.mock.calls[0]![0].run_id as string
      const { snapshotVeinLines } = await import('~/utils/vein-line-log')
      await vi.waitFor(() => expect(snapshotVeinLines()).toContain(`PC VEIN ENROLL NEAR run=${run} 11 OTHER=? RULE=A SCORES=60,62,80 COARSE=42`))
    })

    it('登録で作った世代の番号を対応表に残す (承認待ちの世代は承認待ちのまま)', async () => {
      putVeinModuleRecordMock.mockResolvedValueOnce({ employee_id: 'emp-test-1', updated_at: 'v-dev', generation: 4, generation_id: 'g-4', device_record: true, approved: false })
      const vein = await setup()
      await vein.enroll('emp-test-1')
      expect(db.putVeinModuleEntry).toHaveBeenCalledWith(expect.objectContaining({ employeeId: 'emp-test-1', approved: false, native: true, generation: 4 }))
    })

    it('★ 承認済みの記録が在る人を登録すると、合えば自動承認 (すぐ使える)、合わなければこの端末の分だけ承認待ち', async () => {
      putVeinModuleRecordMock.mockResolvedValueOnce({ employee_id: 'emp-test-1', updated_at: 'v-dev', device_record: true, approved: true, auto_approved: true, matched: 6, entries: 6 })
      const vein = await setup()
      await vein.enroll('emp-test-1')
      expect(db.putVeinModuleEntry).toHaveBeenCalledWith(expect.objectContaining({ employeeId: 'emp-test-1', updatedAt: 'v-dev', approved: true, native: true }))
      expect(vein.outcome.value).toBe('auto_approved')

      putVeinModuleRecordMock.mockResolvedValueOnce({ employee_id: 'emp-test-1', updated_at: 'v-dev2', device_record: true, approved: false, auto_approved: false, matched: 5, entries: 6, auto_approve_blocked: 'near_other', others_people: 1, others_matched: 2 })
      await vein.enroll('emp-test-1')
      const { snapshotVeinLines } = await import('~/utils/vein-line-log')
      expect(stripRun(snapshotVeinLines())).toMatch(/PC VEIN ENROLL APPROVAL \d+ AUTO=1 MATCHED=6\/6 BLOCKED=- OTHERS=-/)
      expect(stripRun(snapshotVeinLines())).toMatch(/PC VEIN ENROLL APPROVAL \d+ AUTO=0 MATCHED=5\/6 BLOCKED=near_other OTHERS=1\/2/)
      // 承認の行にも、その回の登録の番号 (報告の run_id と同じ) が入る (Refs ippoan/alc-app-s3#390)
      const runs = postVeinEnrollReportMock.mock.calls.map(c => c[0].run_id as string)
      for (const run of runs) expect(snapshotVeinLines()).toMatch(new RegExp(`PC VEIN ENROLL APPROVAL run=${run} \\d+ AUTO=`))
      expect(db.putVeinModuleEntry).toHaveBeenLastCalledWith(expect.objectContaining({ updatedAt: 'v-dev2', approved: false, native: true }))
      expect(vein.outcome.value).toBe('device_pending')
      vein.reset()
      expect(vein.outcome.value).toBeNull()
    })

    it('★ 10〜100 が埋まっていたら、一番長く使っていない承認済みの人の枠を譲らせる (その人は対応表から外す)', async () => {
      db.loadVeinModuleEntries.mockResolvedValue(
        Array.from({ length: 91 }, (_, i) => ({ employeeId: `e${i}`, moduleId: 10 + i, updatedAt: 'v1', approved: true, lastUsedAt: 100 - i })),
      )
      const vein = await setup()
      await vein.enroll('emp-test-1')
      expect(db.deleteVeinModuleEntry).toHaveBeenCalledWith('e90')
      expect(veinEnroll).toHaveBeenCalledWith(100, undefined, 1, expect.any(Function), expect.any(Function))
    })

    it('10〜100 が承認待ちで埋まっていれば読み取らずに「これ以上登録できません」(承認済みなら枠を譲らせる)', async () => {
      db.loadVeinModuleEntries.mockResolvedValue(
        Array.from({ length: 91 }, (_, i) => ({ employeeId: `e${i}`, moduleId: 10 + i, updatedAt: 'v1', approved: false })),
      )
      const vein = await setup()
      await vein.enroll('emp-test-1')
      expect(veinEnroll).not.toHaveBeenCalled()
      expect(vein.error.value).toBe(withHint(VEIN_ENROLL_FULL_MESSAGE))
    })

    it('ERR VEIN RETAKE は「もう一度、最初から登録してください」で終える (繰り返さない)', async () => {
      veinEnroll.mockRejectedValue(new Error('RETAKE'))
      const vein = await setup()
      await vein.enroll('emp-test-1')
      expect(veinEnroll).toHaveBeenCalledTimes(1)
      expect(vein.error.value).toBe(withHint(VEIN_ENROLL_RETAKE_MESSAGE))
      // 途中の記録はモジュールに残さない
      expect(veinSyncClear).toHaveBeenCalledWith(11)
      expect(veinSay).toHaveBeenLastCalledWith('FAILED')
    })

    it('記録の行が壊れていたらモジュールから消して撮り直し (消せなくても続ける)', async () => {
      veinEnroll.mockRejectedValue(new Error(VEIN_RECORD_BROKEN))
      veinSyncClear.mockRejectedValue(new Error('RC=01'))
      const vein = await setup()
      await vein.enroll('emp-test-1')
      expect(veinSyncClear).toHaveBeenCalledWith(11)
      expect(vein.error.value).toBe(withHint(VEIN_ENROLL_RETAKE_MESSAGE))
    })

    it('ほかの読み取りの失敗は reason のまま', async () => {
      veinEnroll.mockRejectedValue(new Error('TIMEOUT'))
      const vein = await setup()
      await vein.enroll('emp-test-1')
      expect(vein.error.value).toBe(withHint('TIMEOUT'))
      expect(putVeinModuleRecordMock).not.toHaveBeenCalled()
    })

    it('★ 失敗は理由をコンソールと診断ログに残す', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      diag.appendDiag.mockClear()
      veinEnroll.mockRejectedValue(new Error('TIMEOUT'))
      const vein = await setup()
      await vein.enroll('emp-test-1')
      expect(vein.error.value).toBe(withHint('TIMEOUT'))
      expect(diag.appendDiag).toHaveBeenCalledWith('[vein] 登録に失敗: TIMEOUT')
      expect(warn).toHaveBeenCalledWith('[vein] 登録に失敗: TIMEOUT (status=- code=-)')
      warn.mockRestore()
    })

    it('★ 1 回の撮影の失敗 (NO_FINGER・RC=11 等) では止めず、そろった枚を残して次を撮る。失敗の案内音は鳴らさない', async () => {
      const results: Array<Error | null> = [null, new Error('NO_FINGER'), null, new Error('RC=11'), null, null, null, null]
      veinEnroll.mockImplementation(async () => {
        const r = results.shift()
        if (r) throw r
        return shotRecord(1)
      })
      const vein = await setup()
      await vein.enroll('emp-test-1')
      expect(vein.registered.value).toBe(true)
      expect(veinEnroll).toHaveBeenCalledTimes(11)
      expect(veinSay.mock.calls.map(c => c[0])).not.toContain('FAILED')
      const { snapshotVeinLines } = await import('~/utils/vein-line-log')
      const lines = stripRun(snapshotVeinLines())
      expect(lines).toContain('PC VEIN ENROLL MISS try=2 kept=1 reason=NO_FINGER')
      expect(lines).toContain('PC VEIN ENROLL MISS try=4 kept=2 reason=RC=11')
    })

    it('撮影の失敗も置いた回数に数え、合計 10 回でそろわなければ失敗', async () => {
      // 置き直しの要らない撮影の失敗 (NO_FINGER・RC=11・RC=09 は 3 回続くと止まる)
      veinEnroll.mockRejectedValue(new Error('RC=0B'))
      const vein = await setup()
      await vein.enroll('emp-test-1')
      expect(veinEnroll).toHaveBeenCalledTimes(10)
      expect(vein.error.value).toBe(withHint(VEIN_ENROLL_NOT_ENOUGH_MESSAGE))
    })

    describe('★ 撮れなかった後は、指を抜いて置き直すまで撮らない (Refs ippoan/alc-app-s3#390)', () => {
      /** 撮影の結果を順に返す (Error は投げる。尽きたら本人の指) */
      function shotsInOrder(results: Array<Error | null>) {
        veinEnroll.mockImplementation(async () => {
          const r = results.shift()
          if (r) throw r
          return shotRecord(1)
        })
      }
      async function logLines(): Promise<string[]> {
        const { snapshotVeinLines } = await import('~/utils/vein-line-log')
        return stripRun(snapshotVeinLines()).split('\n').map(l => l.slice(l.indexOf('PC VEIN'))).filter(l => l.startsWith('PC VEIN ENROLL'))
      }
      /** 偽の時計で、条件が成り立つまで 0 ms ずつ進める (準備の `setTimeout(0)` も進める) */
      async function until(cond: () => boolean): Promise<void> {
        for (let i = 0; i < 500 && !cond(); i++) await vi.advanceTimersByTimeAsync(0)
        expect(cond()).toBe(true)
      }
      beforeEach(async () => {
        const { clearVeinLines } = await import('~/utils/vein-line-log')
        clearVeinLines()
      })
      // 失敗したテストの待ちを解き、走り残った登録が次のテストを BUSY にしないようにする
      afterEach(async () => {
        vi.useRealTimers()
        finger.auto = true
        finger.place()
        await flushPromises()
      })

      it('(a) NO_FINGER・RC=11・RC=09 の後は置き直しの案内を出し、指の合図 (EVT VEIN FINGER) が来るまで VEIN ENROLL を送らない。来たら音を鳴らさずに撮る', async () => {
        finger.auto = false
        shotsInOrder([null, new Error('NO_FINGER'), null, new Error('RC=11'), null, new Error('RC=09')])
        const vein = await setup()
        const done = vein.enroll('emp-test-1')
        for (const calls of [2, 4, 6]) {
          await vi.waitFor(() => expect(finger.cbs.size).toBe(1))
          await flushPromises()
          expect(veinEnroll).toHaveBeenCalledTimes(calls)
          expect(vein.notice.value).toBe(VEIN_REPLACE_FINGER_NOTICE)
          finger.place()
          await vi.waitFor(() => expect(veinEnroll.mock.calls.length).toBeGreaterThan(calls))
        }
        await done
        expect(vein.registered.value).toBe(true)
        const log = await logLines()
        expect(log).toContain('PC VEIN ENROLL MISS try=2 kept=1 reason=NO_FINGER')
        expect(log).toContain('PC VEIN ENROLL MISS try=6 kept=3 reason=RC=09')
        expect(log.filter(l => l === 'PC VEIN ENROLL WAIT_FINGER got=1')).toHaveLength(3)
        // 置き直しの後の撮影は「もう一度置いてください」を鳴らさない。ほか (撮れた後) は今までどおり AGAIN を鳴らす (置いた 12 回 − 最初の PLACE − 置き直し 3 回)
        expect(veinSay.mock.calls.filter(c => c[0] === 'AGAIN')).toHaveLength(12 - 1 - 3)
      })

      it('(b) 合図が 15 秒来なければ、その回も撮れなかったと数え (MISS)、もう一度待つ', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        try {
          finger.auto = false
          shotsInOrder([null, new Error('NO_FINGER')])
          const vein = await setup()
          const done = vein.enroll('emp-test-1')
          await until(() => finger.cbs.size === 1)
          await vi.advanceTimersByTimeAsync(VEIN_ENROLL_FINGER_WAIT_MS - 1)
          expect((await logLines()).some(l => l.startsWith('PC VEIN ENROLL WAIT_FINGER'))).toBe(false)
          await vi.advanceTimersByTimeAsync(1)
          await until(() => finger.cbs.size === 1)
          expect(veinEnroll).toHaveBeenCalledTimes(2)
          const log = await logLines()
          expect(log).toContain('PC VEIN ENROLL WAIT_FINGER got=0')
          expect(log).toContain('PC VEIN ENROLL MISS try=3 kept=1 reason=NO_FINGER_WAIT')
          finger.place()
          await vi.runAllTimersAsync()
          await done
          expect(vein.registered.value).toBe(true)
          // 撮った 1 回・NO_FINGER の 1 回・置き直しを待った後の 8 回 (待ちが切れた回は VEIN ENROLL を送らない)
          expect(veinEnroll).toHaveBeenCalledTimes(10)
        }
        finally {
          vi.useRealTimers()
        }
      })

      it('(c) 撮れなかった回 (置き直しの待ちが切れた回も) が 3 回続くと reason=no_capture で止め、登録しない', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        try {
          finger.auto = false
          shotsInOrder([null, null, new Error('NO_FINGER'), new Error('RC=11')])
          const vein = await setup()
          const done = vein.enroll('emp-test-1')
          await until(() => finger.cbs.size === 1)
          finger.place()
          await vi.advanceTimersByTimeAsync(0)
          await until(() => finger.cbs.size === 1)
          await vi.advanceTimersByTimeAsync(VEIN_ENROLL_FINGER_WAIT_MS)
          await vi.runAllTimersAsync()
          await done
          expect(veinEnroll).toHaveBeenCalledTimes(4)
          expect(vein.registered.value).toBe(false)
          expect(vein.error.value).toBe(withHint(VEIN_ENROLL_NO_CAPTURE_MESSAGE))
          expect(putVeinModuleRecordMock).not.toHaveBeenCalled()
          expect(veinSyncClear).toHaveBeenCalled()
          const log = await logLines()
          expect(log).toContain('PC VEIN ENROLL FAIL reason=no_capture kept=2 total=5')
          expect(log.some(l => l.startsWith('PC VEIN ENROLL FAILED'))).toBe(false)
          await vi.waitFor(() => expect(postVeinEnrollReportMock).toHaveBeenCalled())
          expect(postVeinEnrollReportMock.mock.calls[0]![0]).toMatchObject({ result: 'failure', reason: 'no_capture' })
        }
        finally {
          vi.useRealTimers()
        }
      })

      it('(d) 撮れた回で数え直す (続けて 3 回でなければ止めない)', async () => {
        shotsInOrder([new Error('NO_FINGER'), new Error('NO_FINGER'), null, new Error('RC=11'), new Error('RC=09')])
        const vein = await setup()
        await vein.enroll('emp-test-1')
        expect(vein.registered.value).toBe(true)
        const log = await logLines()
        expect(log.some(l => l.includes('reason=no_capture'))).toBe(false)
        expect(log.filter(l => l.startsWith('PC VEIN ENROLL WAIT_FINGER'))).toHaveLength(4)
      })

      it('(d) 確かめの撮影では、置き直しの要らない失敗 (RC=0B) でも数え直し、その後は待たずに AGAIN で撮る', async () => {
        shotsInOrder([null, null, null, null, null, null, new Error('NO_FINGER'), new Error('RC=09'), new Error('RC=0B'), new Error('RC=11'), new Error('NO_FINGER')])
        const vein = await setup()
        await vein.enroll('emp-test-1')
        expect(vein.registered.value).toBe(true)
        const log = await logLines()
        expect(log.some(l => l.includes('reason=no_capture'))).toBe(false)
        expect(log.filter(l => l.startsWith('PC VEIN ENROLL WAIT_FINGER'))).toHaveLength(4)
      })

      it('(c) 確かめの撮影でも、置き直しを待ち、続けて 3 回撮れなければ止める', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        try {
          finger.auto = false
          shotsInOrder([null, null, null, null, null, null, new Error('NO_FINGER')])
          const vein = await setup()
          const done = vein.enroll('emp-test-1')
          await until(() => finger.cbs.size === 1)
          await vi.advanceTimersByTimeAsync(VEIN_ENROLL_FINGER_WAIT_MS)
          await until(() => finger.cbs.size === 1)
          await vi.advanceTimersByTimeAsync(VEIN_ENROLL_FINGER_WAIT_MS)
          await vi.runAllTimersAsync()
          await done
          expect(veinEnroll).toHaveBeenCalledTimes(7)
          expect(vein.registered.value).toBe(false)
          const log = await logLines()
          expect(log).toContain('PC VEIN ENROLL MISS confirm=1 kept=6 reason=NO_FINGER')
          expect(log).toContain('PC VEIN ENROLL MISS confirm=1 kept=6 reason=NO_FINGER_WAIT')
          expect(log).toContain('PC VEIN ENROLL FAIL reason=no_capture kept=6 total=9')
        }
        finally {
          vi.useRealTimers()
        }
      })

      it('(e) 見張りの無いファーム (EVT VEIN FINGER UNSUPPORTED) は合図を待たず 3 秒待って撮る', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        try {
          finger.auto = false
          finger.unsupported = true
          shotsInOrder([null, new Error('NO_FINGER')])
          const vein = await setup()
          const done = vein.enroll('emp-test-1')
          await until(() => vein.notice.value === VEIN_REPLACE_FINGER_NOTICE)
          await vi.advanceTimersByTimeAsync(VEIN_ENROLL_FINGER_WAIT_UNSUPPORTED_MS - 1)
          expect(veinEnroll).toHaveBeenCalledTimes(2)
          await vi.advanceTimersByTimeAsync(1)
          await vi.runAllTimersAsync()
          await done
          expect(vein.registered.value).toBe(true)
          expect(finger.cbs.size).toBe(0)
          expect(await logLines()).toContain('PC VEIN ENROLL WAIT_FINGER got=0')
        }
        finally {
          vi.useRealTimers()
        }
      })
    })

    describe('★ 登録は画面をまたいで同時に 1 つだけ (Refs ippoan/alc-app-s3#390)', () => {
      it('(f) 走っている間の 2 つ目の開始 (別の画面) は始めずに捨て、BUSY に走っている run を残す', async () => {
        const { snapshotVeinLines, clearVeinLines } = await import('~/utils/vein-line-log')
        clearVeinLines()
        let release!: (r: Uint8Array) => void
        veinEnroll.mockImplementationOnce(() => new Promise<Uint8Array>((r) => { release = r }))
        const first = await setup()
        const second = await setup()
        const done = first.enroll('emp-test-1')
        await vi.waitFor(() => expect(veinEnroll).toHaveBeenCalledTimes(1))
        await second.enroll('emp-test-2')
        expect(veinEnroll).toHaveBeenCalledTimes(1)
        expect(second.registering.value).toBe(false)
        expect(second.error.value).toBe(VEIN_ENROLL_BUSY_MESSAGE)
        const run = /PC VEIN ENROLL OTHERS run=(\S+) /.exec(snapshotVeinLines())![1]
        expect(snapshotVeinLines()).toContain(`PC VEIN ENROLL BUSY run=${run}`)
        release(shotRecord(1))
        await done
        expect(first.registered.value).toBe(true)
        // 終わったら次を始められる
        second.reset()
        second.agreeConsent()
        await second.enroll('emp-test-2')
        expect(second.registered.value).toBe(true)
      })

      it('失敗した登録が行を上げている間に始まった次の登録の印は、前の登録の終わりで消さない', async () => {
        const { snapshotVeinLines, clearVeinLines } = await import('~/utils/vein-line-log')
        clearVeinLines()
        let uploaded!: () => void
        veinLogUpload.mockImplementationOnce(() => new Promise<boolean>((r) => { uploaded = () => r(true) }))
        veinEnroll.mockRejectedValueOnce(new Error('TIMEOUT'))
        const a = await setup()
        const b = await setup()
        const c = await setup()
        const failing = a.enroll('emp-test-1')
        await vi.waitFor(() => expect(veinLogUpload).toHaveBeenCalledTimes(1))
        let release!: (r: Uint8Array) => void
        veinEnroll.mockImplementationOnce(() => new Promise<Uint8Array>((r) => { release = r }))
        const running = b.enroll('emp-test-2')
        await vi.waitFor(() => expect(veinEnroll).toHaveBeenCalledTimes(2))
        uploaded()
        await failing
        await c.enroll('emp-test-3')
        expect(c.error.value).toBe(VEIN_ENROLL_BUSY_MESSAGE)
        const runs = [...snapshotVeinLines().matchAll(/PC VEIN ENROLL OTHERS run=(\S+) /g)].map(m => m[1])
        expect(snapshotVeinLines()).toContain(`PC VEIN ENROLL BUSY run=${runs[1]}`)
        release(shotRecord(1))
        await running
        expect(b.registered.value).toBe(true)
      })
    })

    it('★ サーバーが断った理由 (状態・コード) を機体ログ (R2) とコンソールに揃えて残す (Refs ippoan/alc-app#813)', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      putVeinModuleRecordMock.mockRejectedValueOnce(
        new Error('API エラー (422): {"error":"consent_required",\n"message":"同意が要ります"}'),
      )
      const vein = await setup()
      await vein.enroll('emp-test-1')
      const { snapshotVeinLines } = await import('~/utils/vein-line-log')
      const line = stripRun(snapshotVeinLines()).split('\n').filter(l => l.includes('PC VEIN ENROLL FAILED')).at(-1)!
      expect(line.slice(line.indexOf('PC VEIN'))).toBe('PC VEIN ENROLL FAILED STATUS=422 CODE=consent_required API エラー (422): {"error":"consent_required", "message":"同意が要ります"}')
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^\[vein\] 登録に失敗: .* \(status=422 code=consent_required\)$/s))
      // 長い文言は 160 文字で切る
      putVeinModuleRecordMock.mockRejectedValueOnce(new Error('x'.repeat(300)))
      await vein.enroll('emp-test-1')
      const long = stripRun(snapshotVeinLines()).split('\n').at(-1)!
      expect(long.endsWith(`PC VEIN ENROLL FAILED STATUS=- CODE=- ${'x'.repeat(160)}`)).toBe(true)
      warn.mockRestore()
    })

    describe('重複 (RC=0A) で止まったら相手を確かめて管理者へ知らせる (Refs ippoan/alc-app#745)', () => {
      const ZERO_A = 'この指は、この端末にすでに別の登録があります。別の人として登録されていないか、指を確かめてください (RC=0A)'
      beforeEach(() => {
        veinEnroll.mockRejectedValue(new Error('RC=0A'))
        veinIdentify.mockReset().mockResolvedValue(10)
        // 既定は KEEP を知らない古いファーム (素の照合に戻る)。KEEP の経路は下の describe
        veinIdentifyKeep.mockReset().mockRejectedValue(new Error(VEIN_IDENTIFY_KEEP_UNSUPPORTED))
        getEmployeeByIdMock.mockReset().mockResolvedValue({ id: 'emp-other', name: '試験 二郎' })
        postVeinEnrollCollisionMock.mockReset().mockResolvedValue({ sent: true, delivered: 1, failed: 0 })
        diag.appendDiag.mockClear()
        enqueueVeinTendMock.mockClear()
      })

      it('★ 同じ指を 1 回読み直し、当たった人 (B) を知らせて「B さんの登録と一致…管理者に知らせました」', async () => {
        const vein = await setup()
        let seen: string | null = null
        veinIdentify.mockImplementation(async () => { seen = vein.notice.value; return 10 })
        await vein.enroll('emp-test-1')
        expect(seen).toBe(VEIN_ENROLL_COLLISION_RETRY_NOTICE)
        // KEEP を知らないファームは素の照合を 1 回だけ (自動のやり直しや認証ログは付けない)。1 本は送らない
        expect(veinIdentifyKeep).toHaveBeenCalledTimes(1)
        expect(veinIdentify).toHaveBeenCalledTimes(1)
        expect(veinIdentify).toHaveBeenCalledWith()
        expect(postVeinEnrollCollisionMock).toHaveBeenCalledWith('emp-test-1', 'emp-other', 10, 'default', null)
        expect(getEmployeeByIdMock).toHaveBeenCalledWith('emp-other', 'default')
        expect(vein.error.value).toBe(withHint('試験 二郎 さんの登録と一致したため登録できませんでした。管理者に知らせました。管理者が対応したら、もう一度登録してください'))
        // 重複 (RC=0A) の失敗にも薬指の案内を付ける (Refs ippoan/alc-app#953)
        expect(vein.error.value!.endsWith(`\n${VEIN_ENROLL_RETRY_HINT}`)).toBe(true)
        expect(diag.appendDiag).toHaveBeenCalledWith('PC VEIN COLLISION 10 SENT')
        // 機体ログには相手の氏名を書かず、RC=0A とだけ残す (Refs ippoan/alc-app#813)
        const { snapshotVeinLines } = await import('~/utils/vein-line-log')
        const failed = stripRun(snapshotVeinLines()).split('\n').filter(l => l.includes('PC VEIN ENROLL FAILED')).at(-1)!
        expect(failed.endsWith('PC VEIN ENROLL FAILED STATUS=- CODE=- RC=0A')).toBe(true)
        // 結果のメールの理由も氏名の入った文言ではなく印だけ
        expect(postVeinEnrollReportMock.mock.calls[0]![0]).toMatchObject({ result: 'failure', reason: 'collision' })
        expect(JSON.stringify(postVeinEnrollReportMock.mock.calls)).not.toContain('試験 二郎')
        expect(stripRun(snapshotVeinLines())).not.toContain('試験 二郎')
        expect(veinSay.mock.calls.map(c => c[0])).toEqual(['PLACE', 'AGAIN', 'FAILED'])
        expect(vein.notice.value).toBeNull()
        // 確かめの照合で B の枠の覚えに A の指が入るので、持ち主 (B) の指でない件を消す手入れを預ける
        expect(enqueueVeinTendMock).toHaveBeenCalledTimes(1)
        expect(enqueueVeinTendMock.mock.calls[0]![0]).toMatchObject({ employeeId: 'emp-other', match: { id: 10, record: null }, rotate: false, authLogOnly: true, pruneStudy: true, scope: 'default' })
      })

      it('知らせる管理者が居なければ「管理者に連絡してください」。氏名が引けなければ「別の人」', async () => {
        postVeinEnrollCollisionMock.mockResolvedValue({ sent: false, reason: 'no_recipients' })
        getEmployeeByIdMock.mockRejectedValue(new Error('API エラー (404)'))
        const vein = await setup()
        await vein.enroll('emp-test-1')
        expect(vein.error.value).toBe(withHint('別の人の登録と一致したため登録できませんでした。管理者に連絡してください。管理者が対応したら、もう一度登録してください'))
        expect(diag.appendDiag).toHaveBeenCalledWith('PC VEIN COLLISION 10 no_recipients')
      })

      it('送れない (口が無い 404 等)・throttled でも文言は「管理者に知らせました」', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        postVeinEnrollCollisionMock.mockRejectedValueOnce(new Error('API エラー (404): not_found'))
        getEmployeeByIdMock.mockResolvedValue({ id: 'emp-other', name: '' })
        const vein = await setup()
        await vein.enroll('emp-test-1')
        expect(vein.error.value).toContain('別の人の登録と一致したため登録できませんでした。管理者に知らせました。')
        expect(diag.appendDiag).toHaveBeenCalledWith('PC VEIN COLLISION 10 ERR')
        postVeinEnrollCollisionMock.mockResolvedValueOnce({ sent: false, reason: 'throttled' })
        await vein.enroll('emp-test-1')
        expect(vein.error.value).toContain('管理者に知らせました。')
        expect(diag.appendDiag).toHaveBeenCalledWith('PC VEIN COLLISION 10 throttled')
        postVeinEnrollCollisionMock.mockResolvedValueOnce({ sent: false })
        await vein.enroll('emp-test-1')
        expect(diag.appendDiag).toHaveBeenCalledWith('PC VEIN COLLISION 10 NOT_SENT')
        warn.mockRestore()
      })

      it('照合が外れる・読めない・対応表に無い ID・本人なら知らせず、その 1 回だけの失敗にして続ける', async () => {
        const vein = await setup()
        const once0A = () => veinEnroll.mockReset()
          .mockRejectedValueOnce(new Error('RC=0A'))
          .mockImplementation(async () => shotRecord(1))
        once0A()
        veinIdentify.mockResolvedValueOnce(null)
        await vein.enroll('emp-test-1')
        expect(vein.registered.value).toBe(true)
        expect(vein.error.value).toBeNull()
        expect(diag.appendDiag).toHaveBeenCalledWith('PC VEIN COLLISION NOMATCH UNKNOWN')
        const { snapshotVeinLines } = await import('~/utils/vein-line-log')
        expect(stripRun(snapshotVeinLines())).toContain('PC VEIN ENROLL MISS try=1 kept=0 reason=RC=0A')
        once0A()
        veinIdentify.mockRejectedValueOnce(new Error('TIMEOUT'))
        await vein.enroll('emp-test-1')
        expect(vein.error.value).toBeNull()
        once0A()
        veinIdentify.mockResolvedValueOnce(42)
        await vein.enroll('emp-test-1')
        expect(diag.appendDiag).toHaveBeenCalledWith('PC VEIN COLLISION 42 UNKNOWN')
        // 本人の前の枠 (登録し直し) に当たった
        db.loadVeinModuleEntries.mockResolvedValue([{ employeeId: 'emp-test-1', moduleId: 15, updatedAt: 'v1', approved: true }])
        once0A()
        veinIdentify.mockResolvedValueOnce(15)
        await vein.enroll('emp-test-1')
        expect(diag.appendDiag).toHaveBeenCalledWith('PC VEIN COLLISION 15 UNKNOWN')
        expect(vein.error.value).toBeNull()
        expect(postVeinEnrollCollisionMock).not.toHaveBeenCalled()
        // 外れ・対応表に無い ID・本人の枠は手入れを預けない
        expect(enqueueVeinTendMock).not.toHaveBeenCalled()
      })

      describe('KEEP を知るファームは撮った A の 1 本を添える', () => {
        const RECORD = new Uint8Array([1, 2, 3])
        beforeEach(() => {
          veinIdentifyKeep.mockReset().mockResolvedValue({ id: 10, record: RECORD })
        })

        it('★ KEEP で 1 回読み、当たった人と撮った 1 本を送る (素の照合はしない)', async () => {
          const vein = await setup()
          await vein.enroll('emp-test-1')
          expect(veinIdentifyKeep).toHaveBeenCalledTimes(1)
          expect(veinIdentifyKeep).toHaveBeenCalledWith()
          expect(veinIdentify).not.toHaveBeenCalled()
          expect(postVeinEnrollCollisionMock).toHaveBeenCalledWith('emp-test-1', 'emp-other', 10, 'default', RECORD)
          expect(vein.error.value).toContain('試験 二郎 さんの登録と一致したため登録できませんでした。')
        })

        it('記録が撮れなくても (null) 1 本無しで知らせる', async () => {
          veinIdentifyKeep.mockResolvedValue({ id: 10, record: null })
          const vein = await setup()
          await vein.enroll('emp-test-1')
          expect(postVeinEnrollCollisionMock).toHaveBeenCalledWith('emp-test-1', 'emp-other', 10, 'default', null)
        })

        it('KEEP がほかの理由で失敗したら外れとして扱い、素の照合に戻さず知らせない', async () => {
          veinIdentifyKeep.mockRejectedValue(new Error('TIMEOUT'))
          veinEnroll.mockReset().mockRejectedValueOnce(new Error('RC=0A')).mockImplementation(async () => shotRecord(1))
          const vein = await setup()
          await vein.enroll('emp-test-1')
          expect(veinIdentify).not.toHaveBeenCalled()
          expect(postVeinEnrollCollisionMock).not.toHaveBeenCalled()
          expect(vein.registered.value).toBe(true)
          expect(diag.appendDiag).toHaveBeenCalledWith('PC VEIN COLLISION NOMATCH UNKNOWN')
        })
      })

      it('案内 AGAIN が鳴らせなくても読み直す', async () => {
        veinSay.mockImplementation(async (x: string) => { if (x === 'AGAIN') throw new Error('NO_PORT') })
        const vein = await setup()
        await vein.enroll('emp-test-1')
        expect(veinIdentify).toHaveBeenCalledTimes(1)
        expect(postVeinEnrollCollisionMock).toHaveBeenCalled()
      })
    })

    it('上限の 409 は「これ以上登録できません」。預からなかった記録はモジュールから消す', async () => {
      putVeinModuleRecordMock.mockRejectedValue(
        new Error('API エラー (409): {"error":"too_many_module_records","message":"上限です"}'),
      )
      const vein = await setup()
      await vein.enroll('emp-test-1')
      expect(veinSyncClear).toHaveBeenCalledWith(11)
      expect(vein.error.value).toBe(withHint(VEIN_ENROLL_FULL_MESSAGE))
      expect(db.putVeinModuleEntry).not.toHaveBeenCalled()
    })

    it('ほかの保存の失敗はサーバーの理由を出す (記録はモジュールから消す)', async () => {
      putVeinModuleRecordMock.mockRejectedValue(
        new Error('API エラー (422): {"error":"invalid_module_record","message":"記録が空です"}'),
      )
      const vein = await setup()
      await vein.enroll('emp-test-1')
      expect(veinSyncClear).toHaveBeenCalledWith(11)
      expect(vein.error.value).toBe(withHint('記録が空です'))
    })
  })
})

describe('veinErrorMessage', () => {
  it('RC の既知のコードは文言 + コード、未知のコード・ほかの理由・Error でないものはそのまま', () => {
    expect(veinErrorMessage(new Error('RC=11'))).toBe('静脈が写りませんでした。指を奥までまっすぐ置き、動かさずに、もう一度登録してください (RC=11)')
    expect(veinErrorMessage(new Error('RC=09'))).toBe('途中で違う指が置かれました。同じ指で、もう一度最初から登録してください (RC=09)')
    expect(veinErrorMessage(new Error('RC=0a'))).toBe('この指は、この端末にすでに別の登録があります。別の人として登録されていないか、指を確かめてください (RC=0A)')
    expect(veinErrorMessage(new Error('RC=0c'))).toBe('RC=0c')
    expect(veinErrorMessage(new Error('NO_FINGER'))).toBe('NO_FINGER')
    expect(veinErrorMessage('x')).toBe('指静脈登録エラー')
  })
})
