import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, readonly, defineComponent, h } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useVeinEnroll, veinErrorMessage, VEIN_ENROLL_COLLISION_RETRY_NOTICE, VEIN_ENROLL_FULL_MESSAGE, VEIN_ENROLL_RETAKE_MESSAGE } from '~/composables/useVeinEnroll'
import { VEIN_RECORD_BROKEN } from '~/composables/useVeinSerial'
import { VEIN_IDENTIFY_KEEP_UNSUPPORTED } from '~/utils/vein-module'
import { BIOMETRIC_CONSENT_VERSION } from '~/utils/biometric-consent'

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
const veinIdentify = vi.fn()
const veinIdentifyKeep = vi.fn()
const veinSecurity = vi.fn(async (level?: number) => level ?? 1)

mockNuxtImport('useVeinSerial', () => () => ({
  isSupported: true,
  isConnected: readonly(veinIsConnected),
  connect: vi.fn(async () => true),
  capture: veinCapture,
  say: veinSay,
  enroll: veinEnroll,
  syncClear: veinSyncClear,
  identify: veinIdentify,
  identifyKeep: veinIdentifyKeep,
  security: veinSecurity,
}))

const { putVeinTemplateMock, putVeinModuleRecordMock, getEmployeeByIdMock, postVeinEnrollCollisionMock } = vi.hoisted(() => ({
  putVeinTemplateMock: vi.fn(),
  putVeinModuleRecordMock: vi.fn(),
  getEmployeeByIdMock: vi.fn(),
  postVeinEnrollCollisionMock: vi.fn(),
}))
vi.mock('~/utils/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/api')>()),
  putVeinTemplate: putVeinTemplateMock,
  putVeinModuleRecord: putVeinModuleRecordMock,
  getEmployeeById: getEmployeeByIdMock,
  postVeinEnrollCollision: postVeinEnrollCollisionMock,
}))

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
    viaModule.on = false
    veinSecurity.mockClear()
    localStorage.removeItem('alc-vein-security-level')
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
    expect(vein.error.value).toBe('指静脈登録エラー')
    expect(vein.registering.value).toBe(false)
    vein.reset()
    expect(vein.error.value).toBeNull()
  })

  describe('モジュール経路: モジュールに登録する (M-b、Refs ippoan/alc-app#436)', () => {
    const RECORD = new Uint8Array([0xDE, 0xED, 0xDE, 0xED])

    beforeEach(() => {
      viaModule.on = true
      veinEnroll.mockReset().mockResolvedValue(RECORD)
      veinSyncClear.mockReset().mockResolvedValue(undefined)
      putVeinModuleRecordMock.mockReset().mockResolvedValue({ employee_id: 'emp-test-1', updated_at: '2026-10-21T00:00:00Z' })
      db.loadVeinModuleEntries.mockReset().mockResolvedValue([
        { employeeId: 'emp-other', moduleId: 10, updatedAt: 'v1', approved: true },
      ])
      db.putVeinModuleEntry.mockReset().mockResolvedValue(undefined)
      db.deleteVeinModuleEntry.mockReset().mockResolvedValue(undefined)
    })

    it('★ 既定 (登録のときだけ 2) は、登録の間だけモジュールを 2 にして終わったら 1 に戻す (Refs ippoan/alc-app#745)', async () => {
      const vein = await setup()
      expect(vein.strictEnroll.value).toBe(true)
      const order: string[] = []
      veinSecurity.mockImplementation(async (level?: number) => { order.push(`security ${level ?? 'read'}`); return level ?? 2 })
      veinEnroll.mockImplementation(async () => { order.push('enroll'); return RECORD })
      await vein.enroll('emp-test-1')
      expect(order).toEqual(['security 2', 'enroll', 'security read', 'security 1'])
      expect(vein.registered.value).toBe(true)
    })

    it('★ loose ならモジュールを厳しくせず、ふだんの厳しさのまま登録する', async () => {
      const vein = await setup()
      await vein.enroll('emp-test-1', { loose: true })
      expect(veinSecurity).not.toHaveBeenCalledWith(2)
      expect(veinEnroll).toHaveBeenCalled()
      expect(vein.registered.value).toBe(true)
    })

    it('厳しさを「変えない」にした端末は strictEnroll が偽', async () => {
      localStorage.setItem('alc-vein-security-level', 'keep')
      const vein = await setup()
      expect(vein.strictEnroll.value).toBe(false)
    })

    it('空いている ID に VEIN ENROLL → 記録を預ける → 対応表に承認待ちで入れる。置き直しの案内を出す', async () => {
      const vein = await setup()
      let seenNotice: string | null = null
      let oldFirmwareNotice: string | null = null
      veinEnroll.mockImplementation(async (_id: number, onPlace: (n: number, total?: number) => void) => {
        onPlace(2)
        oldFirmwareNotice = vein.notice.value
        onPlace(3, 6)
        seenNotice = vein.notice.value
        return RECORD
      })
      await vein.enroll('emp-test-1')

      expect(veinEnroll).toHaveBeenCalledWith(11, expect.any(Function))
      // 合計はファームが名乗ったもの。名乗らない古いファームは回目だけ
      expect(seenNotice).toBe('もう一度置いてください (3/6)')
      expect(oldFirmwareNotice).toBe('もう一度置いてください (2 回目)')
      expect(db.deleteVeinModuleEntry).toHaveBeenCalledWith('emp-test-1')
      expect(putVeinModuleRecordMock).toHaveBeenCalledWith('emp-test-1', RECORD, BIOMETRIC_CONSENT_VERSION, 'default')
      // モジュールの中で登録した記録なので native (同期が書き直して指紋互換の部分を消さないため)
      expect(db.putVeinModuleEntry).toHaveBeenCalledWith({
        employeeId: 'emp-test-1', moduleId: 11, updatedAt: '2026-10-21T00:00:00Z', approved: false, native: true,
      })
      expect(vein.outcome.value).toBe('pending')
      expect(veinSay.mock.calls.map(c => c[0])).toEqual(['PLACE', 'ENROLLED'])
      expect(veinCapture).not.toHaveBeenCalled()
      expect(putVeinTemplateMock).not.toHaveBeenCalled()
      expect(vein.registered.value).toBe(true)
      expect(vein.notice.value).toBeNull()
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
      expect(snapshotVeinLines()).toMatch(/PC VEIN ENROLL APPROVAL \d+ AUTO=1 MATCHED=6\/6 BLOCKED=- OTHERS=-/)
      expect(snapshotVeinLines()).toMatch(/PC VEIN ENROLL APPROVAL \d+ AUTO=0 MATCHED=5\/6 BLOCKED=near_other OTHERS=1\/2/)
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
      expect(veinEnroll).toHaveBeenCalledWith(100, expect.any(Function))
    })

    it('10〜100 が承認待ちで埋まっていれば読み取らずに「これ以上登録できません」(承認済みなら枠を譲らせる)', async () => {
      db.loadVeinModuleEntries.mockResolvedValue(
        Array.from({ length: 91 }, (_, i) => ({ employeeId: `e${i}`, moduleId: 10 + i, updatedAt: 'v1', approved: false })),
      )
      const vein = await setup()
      await vein.enroll('emp-test-1')
      expect(veinEnroll).not.toHaveBeenCalled()
      expect(vein.error.value).toBe(VEIN_ENROLL_FULL_MESSAGE)
    })

    it('ERR VEIN RETAKE は「もう一度、最初から登録してください」で終える (繰り返さない)', async () => {
      veinEnroll.mockRejectedValue(new Error('RETAKE'))
      const vein = await setup()
      await vein.enroll('emp-test-1')
      expect(veinEnroll).toHaveBeenCalledTimes(1)
      expect(vein.error.value).toBe(VEIN_ENROLL_RETAKE_MESSAGE)
      expect(veinSyncClear).not.toHaveBeenCalled()
      expect(veinSay).toHaveBeenLastCalledWith('FAILED')
    })

    it('記録の行が壊れていたらモジュールから消して撮り直し (消せなくても続ける)', async () => {
      veinEnroll.mockRejectedValue(new Error(VEIN_RECORD_BROKEN))
      veinSyncClear.mockRejectedValue(new Error('RC=01'))
      const vein = await setup()
      await vein.enroll('emp-test-1')
      expect(veinSyncClear).toHaveBeenCalledWith(11)
      expect(vein.error.value).toBe(VEIN_ENROLL_RETAKE_MESSAGE)
    })

    it('ほかの読み取りの失敗は reason のまま', async () => {
      veinEnroll.mockRejectedValue(new Error('TIMEOUT'))
      const vein = await setup()
      await vein.enroll('emp-test-1')
      expect(vein.error.value).toBe('TIMEOUT')
      expect(putVeinModuleRecordMock).not.toHaveBeenCalled()
    })

    it('★ 失敗は理由をコンソールと診断ログに残す。意味の分かる理由のコードは文言にする (コードは添える)', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      diag.appendDiag.mockClear()
      veinEnroll.mockRejectedValue(new Error('RC=11'))
      const vein = await setup()
      await vein.enroll('emp-test-1')
      expect(vein.error.value).toBe('静脈が写りませんでした。指を奥までまっすぐ置き、動かさずに、もう一度登録してください (RC=11)')
      expect(diag.appendDiag).toHaveBeenCalledWith('[vein] 登録に失敗: RC=11')
      expect(warn).toHaveBeenCalledWith('[vein] 登録に失敗: RC=11 (status=- code=-)')
      warn.mockRestore()
    })

    it('★ サーバーが断った理由 (状態・コード) を機体ログ (R2) とコンソールに揃えて残す (Refs ippoan/alc-app#813)', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      putVeinModuleRecordMock.mockRejectedValueOnce(
        new Error('API エラー (422): {"error":"consent_required",\n"message":"同意が要ります"}'),
      )
      const vein = await setup()
      await vein.enroll('emp-test-1')
      const { snapshotVeinLines } = await import('~/utils/vein-line-log')
      const line = snapshotVeinLines().split('\n').filter(l => l.includes('PC VEIN ENROLL FAILED')).at(-1)!
      expect(line.slice(line.indexOf('PC VEIN'))).toBe('PC VEIN ENROLL FAILED STATUS=422 CODE=consent_required API エラー (422): {"error":"consent_required", "message":"同意が要ります"}')
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^\[vein\] 登録に失敗: .* \(status=422 code=consent_required\)$/s))
      // 長い文言は 160 文字で切る
      putVeinModuleRecordMock.mockRejectedValueOnce(new Error('x'.repeat(300)))
      await vein.enroll('emp-test-1')
      const long = snapshotVeinLines().split('\n').at(-1)!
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
        expect(vein.error.value).toBe('試験 二郎 さんの登録と一致したため登録できませんでした。管理者に知らせました。管理者が対応したら、もう一度登録してください')
        expect(diag.appendDiag).toHaveBeenCalledWith('PC VEIN COLLISION 10 SENT')
        // 機体ログには相手の氏名を書かず、RC=0A とだけ残す (Refs ippoan/alc-app#813)
        const { snapshotVeinLines } = await import('~/utils/vein-line-log')
        const failed = snapshotVeinLines().split('\n').filter(l => l.includes('PC VEIN ENROLL FAILED')).at(-1)!
        expect(failed.endsWith('PC VEIN ENROLL FAILED STATUS=- CODE=- RC=0A')).toBe(true)
        expect(snapshotVeinLines()).not.toContain('試験 二郎')
        expect(veinSay.mock.calls.map(c => c[0])).toEqual(['PLACE', 'AGAIN', 'FAILED'])
        expect(vein.notice.value).toBeNull()
      })

      it('知らせる管理者が居なければ「管理者に連絡してください」。氏名が引けなければ「別の人」', async () => {
        postVeinEnrollCollisionMock.mockResolvedValue({ sent: false, reason: 'no_recipients' })
        getEmployeeByIdMock.mockRejectedValue(new Error('API エラー (404)'))
        const vein = await setup()
        await vein.enroll('emp-test-1')
        expect(vein.error.value).toBe('別の人の登録と一致したため登録できませんでした。管理者に連絡してください。管理者が対応したら、もう一度登録してください')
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

      it('照合が外れる・読めない・対応表に無い ID・本人なら知らせず、今までの 0A の文言', async () => {
        const vein = await setup()
        veinIdentify.mockResolvedValueOnce(null)
        await vein.enroll('emp-test-1')
        expect(vein.error.value).toBe(ZERO_A)
        expect(diag.appendDiag).toHaveBeenCalledWith('PC VEIN COLLISION NOMATCH UNKNOWN')
        veinIdentify.mockRejectedValueOnce(new Error('TIMEOUT'))
        await vein.enroll('emp-test-1')
        expect(vein.error.value).toBe(ZERO_A)
        veinIdentify.mockResolvedValueOnce(42)
        await vein.enroll('emp-test-1')
        expect(diag.appendDiag).toHaveBeenCalledWith('PC VEIN COLLISION 42 UNKNOWN')
        // 本人の前の枠 (登録し直し) に当たった
        db.loadVeinModuleEntries.mockResolvedValue([{ employeeId: 'emp-test-1', moduleId: 15, updatedAt: 'v1', approved: true }])
        veinIdentify.mockResolvedValueOnce(15)
        await vein.enroll('emp-test-1')
        expect(diag.appendDiag).toHaveBeenCalledWith('PC VEIN COLLISION 15 UNKNOWN')
        expect(vein.error.value).toBe(ZERO_A)
        expect(postVeinEnrollCollisionMock).not.toHaveBeenCalled()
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
          const vein = await setup()
          await vein.enroll('emp-test-1')
          expect(veinIdentify).not.toHaveBeenCalled()
          expect(postVeinEnrollCollisionMock).not.toHaveBeenCalled()
          expect(vein.error.value).toBe(ZERO_A)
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
      expect(vein.error.value).toBe(VEIN_ENROLL_FULL_MESSAGE)
      expect(db.putVeinModuleEntry).not.toHaveBeenCalled()
    })

    it('ほかの保存の失敗はサーバーの理由を出す (記録はモジュールから消す)', async () => {
      putVeinModuleRecordMock.mockRejectedValue(
        new Error('API エラー (422): {"error":"invalid_module_record","message":"記録が空です"}'),
      )
      const vein = await setup()
      await vein.enroll('emp-test-1')
      expect(veinSyncClear).toHaveBeenCalledWith(11)
      expect(vein.error.value).toBe('記録が空です')
    })
  })
})

describe('veinErrorMessage', () => {
  it('RC の既知のコードは文言 + コード、未知のコード・ほかの理由・Error でないものはそのまま', () => {
    expect(veinErrorMessage(new Error('RC=09'))).toBe('途中で違う指が置かれました。同じ指で、もう一度最初から登録してください (RC=09)')
    expect(veinErrorMessage(new Error('RC=0a'))).toBe('この指は、この端末にすでに別の登録があります。別の人として登録されていないか、指を確かめてください (RC=0A)')
    expect(veinErrorMessage(new Error('RC=0c'))).toBe('RC=0c')
    expect(veinErrorMessage(new Error('NO_FINGER'))).toBe('NO_FINGER')
    expect(veinErrorMessage('x')).toBe('指静脈登録エラー')
  })
})
