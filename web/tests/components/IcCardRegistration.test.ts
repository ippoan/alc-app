import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import IcCardRegistration from '~/components/IcCardRegistration.vue'

// IC カードの登録: 免許証 → 顔認証 → カードをかざす → 登録。登録先は免許証と顔で確かめた本人だけ。
// 免許証の読み取り (NfcStatus) と顔認証 (FaceIdentityOption) は差し替え、段の移り方と送る中身を見る

const hub = vi.hoisted(() => ({
  handlers: new Set<(name: string, args: string[]) => void>(),
}))
mockNuxtImport('useUsbHub', () => () => ({
  nfc: {
    onEvent: (cb: (name: string, args: string[]) => void) => {
      hub.handlers.add(cb)
      return () => { hub.handlers.delete(cb) }
    },
  },
}))

const vein = vi.hoisted(() => ({ deviceInfo: { value: null as { caps: string[] } | null } }))
mockNuxtImport('useVeinSerial', () => () => vein)
const phoneValue = vi.hoisted(() => ({ wanted: (() => false) as () => boolean }))
mockNuxtImport('usePhoneNfcValue', () => (wanted: () => boolean) => { phoneValue.wanted = wanted })

const api = vi.hoisted(() => ({ byNfc: vi.fn(), byCode: vi.fn(), create: vi.fn(), lookup: vi.fn(), code: vi.fn(), verify: vi.fn() }))
vi.mock('~/utils/api', async importOriginal => ({
  ...await importOriginal<typeof import('~/utils/api')>(),
  getEmployeeByNfcId: api.byNfc,
  getEmployeeByCode: api.byCode,
  createTimecardCard: api.create,
  lookupEmployeeByCard: api.lookup,
  createEmployeePhoneCode: api.code,
  verifyPhoneTenkoAnswers: api.verify,
}))
const credential = vi.hoisted(() => ({ canIssuePhoneCredential: vi.fn(() => true), issuePhoneCredential: vi.fn() }))
vi.mock('~/utils/phone-credential', () => credential)

const NfcStub = { name: 'NfcStatus', props: { licenseOnly: Boolean, compact: Boolean }, emits: ['read'], template: '<div />' }
const PickerStub = { name: 'EmployeeCodePicker', props: ['modelValue'], emits: ['pick', 'submit', 'update:modelValue'], template: '<div />' }
const FaceStub = { name: 'FaceIdentityOption', props: ['employee', 'logContext', 'auto', 'failureHint'], emits: ['verified', 'back'], template: '<div data-testid="face" />' }

// 従業員・番号はすべて合成値
const EMP = { id: 'emp-1', name: 'テスト太郎', face_approval_status: 'approved' }
const LICENSE = '2024010120290101'
const CARD = '0a1b2c3d4e5f6071'

type Wrapper = Awaited<ReturnType<typeof mountSuspended>>
let wrapper: Wrapper

async function mountIt(props = {}) {
  wrapper = await mountSuspended(IcCardRegistration, { props, global: { stubs: { NfcStatus: NfcStub, FaceIdentityOption: FaceStub, EmployeeCodePicker: PickerStub } } })
}
async function readNfc(id: string, cardType?: string) {
  wrapper.findComponent(NfcStub).vm.$emit('read', id, undefined, 'bridge', cardType)
  await flushPromises()
}
async function tapUsb(name = 'TIMECARD', args = [`card_id=${CARD}`, 'card_kind=felica_idm']) {
  hub.handlers.forEach(h => h(name, args))
  await flushPromises()
}
async function toCardStep() {
  await readNfc(LICENSE, 'driver_license')
  wrapper.findComponent(FaceStub).vm.$emit('verified', { verified: true, similarity: 0.9 })
  await flushPromises()
}
const has = (id: string) => wrapper.find(`[data-testid="${id}"]`).exists()
const errorText = () => wrapper.find('[data-testid="ic-card-error"]').text()
const httpError = (status: number) => Object.assign(new Error(`API エラー: ${status}`), { status })

describe('IcCardRegistration', () => {
  beforeEach(() => {
    api.byNfc.mockReset().mockResolvedValue(EMP)
    api.create.mockReset().mockResolvedValue({})
    api.lookup.mockReset()
  })
  afterEach(() => {
    wrapper.unmount()
    vi.useRealTimers()
  })

  it('★ 免許証 → 顔認証 → USB で読んだカードを、確かめた本人に登録する', async () => {
    await mountIt()
    expect(wrapper.findComponent(NfcStub).props('licenseOnly')).toBe(true)
    // 社員番号で始められるのは携帯だけ
    expect(wrapper.findComponent(PickerStub).exists()).toBe(false)
    await readNfc(LICENSE, 'driver_license')
    expect(api.byNfc).toHaveBeenCalledWith(LICENSE, 'default')
    const face = wrapper.findComponent(FaceStub)
    expect(face.props()).toMatchObject({ employee: EMP, logContext: { screen: 'kiosk' }, failureHint: 'もう一度お試しください' })
    face.vm.$emit('verified', { verified: true, similarity: 0.9 })
    await flushPromises()
    expect(has('ic-card-touch')).toBe(true)
    await tapUsb()
    expect(api.create).toHaveBeenCalledExactlyOnceWith({ employee_id: 'emp-1', card_id: CARD })
    expect(wrapper.find('[data-testid="ic-card-done"]').text()).toContain('ICカードを登録しました')
    // 番号は画面に出さない
    expect(wrapper.text()).not.toContain(CARD)
    await wrapper.find('[data-testid="ic-card-next"]').trigger('click')
    expect(has('ic-card-license')).toBe(true)
    expect(has('ic-card-name')).toBe(false)
  })

  it('NFC ブリッジで読んだカードも登録できる', async () => {
    await mountIt()
    await toCardStep()
    await readNfc(CARD)
    expect(api.create).toHaveBeenCalledExactlyOnceWith({ employee_id: 'emp-1', card_id: CARD })
  })

  it('★ 顔認証が済むまでは、かざしたカードを登録しない', async () => {
    await mountIt()
    await tapUsb()
    await readNfc(LICENSE, 'driver_license')
    await tapUsb()
    expect(api.create).not.toHaveBeenCalled()
    expect(has('face')).toBe(true)
  })

  it('最初の段で免許証でないカードを読んだら照会しない', async () => {
    await mountIt()
    await readNfc(CARD)
    expect(api.byNfc).not.toHaveBeenCalled()
    expect(errorText()).toContain('先に運転免許証')
  })

  it.each([['none', '未登録'], ['pending', '承認待ち'], ['rejected', '却下']])('★ 顔が %s の人は先へ進めない', async (status, text) => {
    api.byNfc.mockResolvedValue({ ...EMP, face_approval_status: status })
    await mountIt()
    await readNfc(LICENSE, 'driver_license')
    expect(errorText()).toContain(text)
    expect(has('ic-card-license')).toBe(true)
  })

  it('免許証が未登録なら理由を出す', async () => {
    api.byNfc.mockRejectedValue(httpError(404))
    await mountIt()
    await readNfc(LICENSE, 'driver_license')
    expect(errorText()).toContain('乗務員に登録されていません')
  })

  it('照会の途中の 2 回目の読み取りは無視する', async () => {
    api.byNfc.mockReturnValue(new Promise(() => {}))
    await mountIt()
    await readNfc(LICENSE, 'driver_license')
    await readNfc(LICENSE, 'driver_license')
    expect(api.byNfc).toHaveBeenCalledTimes(1)
  })

  it('顔認証をやめたら最初に戻る', async () => {
    await mountIt()
    await readNfc(LICENSE, 'driver_license')
    wrapper.findComponent(FaceStub).vm.$emit('back')
    await flushPromises()
    expect(has('ic-card-license')).toBe(true)
  })

  it('★ カードの段で免許証・ほかの行・形の違う番号が来ても登録しない', async () => {
    await mountIt()
    await toCardStep()
    await readNfc(LICENSE, 'driver_license')
    expect(errorText()).toContain('免許証ではなく')
    await tapUsb('NFC_LICENSE', ['issue=20240101', 'expiry=20290101'])
    await tapUsb('TIMECARD', [`card_id=${CARD}`, 'card_kind=license'])
    await tapUsb('TIMECARD', ['card_id=zz', 'card_kind=felica_idm'])
    expect(api.create).not.toHaveBeenCalled()
    expect(has('ic-card-touch')).toBe(true)
  })

  it('登録の途中の 2 回目のタッチは送らない', async () => {
    api.create.mockReturnValue(new Promise(() => {}))
    await mountIt()
    await toCardStep()
    await tapUsb()
    await tapUsb()
    expect(api.create).toHaveBeenCalledTimes(1)
  })

  it('409 で持ち主が本人なら「すでに登録されています」', async () => {
    api.create.mockRejectedValue(httpError(409))
    api.lookup.mockResolvedValue(EMP)
    await mountIt()
    await toCardStep()
    await tapUsb()
    expect(wrapper.find('[data-testid="ic-card-done"]').text()).toContain('すでに登録されています')
  })

  it.each([
    ['ほかの人', () => api.lookup.mockResolvedValue({ id: 'emp-2', name: 'テスト花子' })],
    ['照会できない', () => api.lookup.mockRejectedValue(httpError(404))],
  ])('★ 409 で持ち主が%sなら、名前を出さずに止めて最初へ戻す', async (_label, arrange) => {
    api.create.mockRejectedValue(httpError(409))
    arrange()
    await mountIt()
    await toCardStep()
    await tapUsb()
    expect(errorText()).toBe('このカードは登録済みです。運行管理者に確認してください')
    expect(wrapper.text()).not.toContain('テスト花子')
    expect(has('ic-card-license')).toBe(true)
  })

  it('通信の失敗は登録済みと言わない', async () => {
    api.create.mockRejectedValue(new Error('network'))
    await mountIt()
    await toCardStep()
    await tapUsb()
    expect(errorText()).toContain('登録できませんでした')
    expect(api.lookup).not.toHaveBeenCalled()
  })

  it('★ カードを 1 分かざさなければ最初に戻り、次の人のカードを前の人に付けない', async () => {
    await mountIt()
    vi.useFakeTimers()
    await toCardStep()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(errorText()).toContain('時間が過ぎた')
    await tapUsb()
    expect(api.create).not.toHaveBeenCalled()
  })

  it('閉じるボタンで close を出し、unmount で読み取りの購読を外す', async () => {
    await mountIt({ closeLabel: '戻る' })
    const close = wrapper.find('[data-testid="ic-card-close"]')
    expect(close.text()).toBe('戻る')
    await close.trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
    wrapper.unmount()
    expect(hub.handlers.size).toBe(0)
  })
})

describe('IcCardRegistration (携帯)', () => {
  const start = () => wrapper.find('[data-testid="phone-register-start"]')
  const press = async () => {
    await start().trigger('click')
    await flushPromises()
  }
  async function toPhoneStep() {
    await mountIt({ kind: 'phone' })
    await toCardStep()
  }
  beforeEach(() => {
    api.byNfc.mockReset().mockResolvedValue(EMP)
    api.create.mockReset()
    api.code.mockReset().mockResolvedValue({ code: 'CODE' })
    credential.canIssuePhoneCredential.mockReset().mockReturnValue(true)
    credential.issuePhoneCredential.mockReset().mockResolvedValue(true)
  })
  afterEach(() => {
    wrapper.unmount()
    vi.useRealTimers()
  })

  it('★ 免許証 → 顔認証の後にだけ、確かめた本人のコードを出して携帯へ渡す', async () => {
    await mountIt({ kind: 'phone' })
    expect(wrapper.find('h2').text()).toBe('携帯の登録')
    expect(start().exists()).toBe(false)
    await toCardStep()
    expect(api.code).not.toHaveBeenCalled()
    await press()
    expect(api.code).toHaveBeenCalledExactlyOnceWith('emp-1')
    expect(credential.issuePhoneCredential).toHaveBeenCalledWith('CODE', expect.any(AbortSignal))
    expect(wrapper.find('[data-testid="ic-card-done"]').text()).toContain('携帯を登録しました')
    expect(wrapper.text()).not.toContain('CODE')
  })

  it('★ 今の社員証 (USB・NFC ブリッジ) か社員番号でも始められる。顔認証が済むまでは、携帯へ進まない', async () => {
    const picker = () => wrapper.findComponent(PickerStub).vm
    api.lookup.mockReset().mockResolvedValue(EMP)
    api.byCode.mockReset().mockResolvedValue(EMP)
    const ways: [() => unknown, typeof api.lookup, unknown[]][] = [
      [() => tapUsb(), api.lookup, [CARD, 'default']],
      [() => readNfc(CARD, 'other'), api.lookup, [CARD, 'default']],
      [() => picker().$emit('submit', '1234'), api.byCode, ['1234']],
      [() => picker().$emit('pick', { ...EMP, code: '5678' }), api.byCode, ['5678']],
    ]
    for (const [begin, called, args] of ways) {
      await mountIt({ kind: 'phone' })
      expect(wrapper.findComponent(NfcStub).props('licenseOnly')).toBe(false)
      await begin()
      await flushPromises()
      expect(called).toHaveBeenLastCalledWith(...args)
      expect(wrapper.findComponent(FaceStub).props('employee')).toEqual(EMP)
      expect(start().exists()).toBe(false)
      wrapper.findComponent(FaceStub).vm.$emit('verified', { verified: true, similarity: 0.9 })
      await flushPromises()
      await press()
      expect(api.code).toHaveBeenLastCalledWith('emp-1')
      wrapper.unmount()
    }
    expect(api.create).not.toHaveBeenCalled()
    await mountIt({ kind: 'phone' })
  })

  it('★ 顔が承認されていない人・見つからない人は、社員番号でも社員証でも進めない', async () => {
    await mountIt({ kind: 'phone' })
    const submit = async () => {
      wrapper.findComponent(PickerStub).vm.$emit('submit', '1234')
      await flushPromises()
    }
    for (const status of ['pending', 'rejected', 'none']) {
      api.byCode.mockReset().mockResolvedValue({ ...EMP, face_approval_status: status })
      await submit()
      expect(errorText(), status).toContain('顔が登録・承認されてから')
      expect(has('face'), status).toBe(false)
    }
    api.byCode.mockRejectedValue(httpError(404))
    await submit()
    expect(errorText()).toContain('1234')
    api.lookup.mockReset().mockRejectedValue(httpError(404))
    await tapUsb()
    expect(errorText()).toContain('このカードは登録されていません')
    expect(has('face')).toBe(false)
  })

  it('★ 携帯の段でカードをかざしても、カードを登録しない', async () => {
    await toPhoneStep()
    await tapUsb()
    expect(api.create).not.toHaveBeenCalled()
    expect(start().exists()).toBe(true)
  })

  it('★ 渡せなかったら登録したと言わず、もう一度押せる。1 分押さなければ最初に戻る', async () => {
    await toPhoneStep()
    vi.useFakeTimers()
    credential.issuePhoneCredential.mockResolvedValueOnce(false)
    await press()
    expect(errorText()).toContain('「社員証」と出ていれば、登録は済んでいます')
    expect(start().attributes('disabled')).toBeUndefined()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(errorText()).toContain('時間が過ぎた')
    expect(has('ic-card-license')).toBe(true)
  })

  it.each([[404, '在籍していない人'], [500, '通信を確かめて']])('コードを出せない (%i) ときは理由を出す', async (status, text) => {
    api.code.mockRejectedValue(httpError(status))
    await toPhoneStep()
    await press()
    expect(errorText()).toContain(text)
    expect(credential.issuePhoneCredential).not.toHaveBeenCalled()
  })

  it('★ 携帯を待つのは 3 分まで。画面を閉じたら Chrome の画面も閉じ、後から戻さない', async () => {
    const signals: AbortSignal[] = []
    credential.issuePhoneCredential.mockImplementation((_code: string, signal: AbortSignal) => {
      signals.push(signal)
      return new Promise<boolean>(resolve => signal.addEventListener('abort', () => resolve(false)))
    })
    await toPhoneStep()
    vi.useFakeTimers()
    await press()
    // 待っている間は、1 分で最初に戻さない
    await vi.advanceTimersByTimeAsync(179_000)
    expect(signals[0]!.aborted).toBe(false)
    expect(start().text()).toContain('待っています')
    await vi.advanceTimersByTimeAsync(1000)
    expect(signals[0]!.aborted).toBe(true)
    await press()
    wrapper.unmount()
    await flushPromises()
    expect(signals[1]!.aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('古い Chrome では押せず、最新にするよう案内する', async () => {
    credential.canIssuePhoneCredential.mockReturnValue(false)
    await toPhoneStep()
    expect(start().attributes('disabled')).toBeDefined()
    expect(has('phone-register-unsupported')).toBe(true)
  })

  describe('登録の直後に、かざして確かめる', () => {
    const HEX = '0011223344556677' + '5a' + '01020304' + '1a664f74fa377b48d065d762'
    const ANSWER = { value: '0011223344556677', status: 0x5A, nonce: '01020304', mac: '1a664f74fa377b48d065d762' }
    const emit = (name: string, args: string[]) => hub.handlers.forEach(h => h(name, args))
    const suica = (id = CARD, kind = 'felica_idm') => emit('TIMECARD', [`card_id=${id}`, `card_kind=${kind}`])
    const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)
    const text = (id: string) => wrapper.find(`[data-testid="${id}"]`).text()
    /** 携帯を置いて、見きわめが終わるまで */
    async function tapPhone() {
      emit('PHONE', [HEX])
      await wait(2000)
    }
    beforeEach(async () => {
      vein.deviceInfo.value = { caps: ['HCE'] }
      api.verify.mockReset().mockResolvedValue([{ index: 0, employee_id: 'emp-1' }])
      api.lookup.mockReset().mockRejectedValue(httpError(404))
      await toPhoneStep()
      vi.useFakeTimers()
      await press()
      expect(has('phone-check')).toBe(true)
      expect(phoneValue.wanted()).toBe(true)
    })
    afterEach(() => { vein.deviceInfo.value = null })

    it('★ 一緒に読めた Suica を 1 回で覚えさせる。先に届いても後に届いてもよい。カードは登録しない', async () => {
      suica()
      emit('PHONE', ['壊れた行'])
      emit('PHONE', [HEX])
      await wait(1000)
      expect(has('phone-check-busy')).toBe(true)
      // 置いたまま何度届いても 1 回ぶん
      emit('PHONE', [HEX])
      suica()
      suica(LICENSE, 'license')
      emit('TIMECARD', [])
      emit('BOOT', [])
      await wait(1000)
      expect(api.verify.mock.calls).toEqual([[[ANSWER]], [[ANSWER], CARD]])
      expect(api.lookup.mock.calls).toEqual([[CARD, 'default']])
      expect(api.create).not.toHaveBeenCalled()
      expect(text('ic-card-done')).toContain('携帯を登録しました')
      expect(text('phone-check-result')).toContain('次から無視します')
      expect(phoneValue.wanted()).toBe(false)
      expect(vi.getTimerCount()).toBe(0)
      // 終わった後の読み取りは使わない
      suica()
      await tapPhone()
      expect(api.verify).toHaveBeenCalledTimes(2)
      await wrapper.find('[data-testid="ic-card-next"]').trigger('click')
      expect(has('phone-check-result')).toBe(false)
    })

    it('Suica が無い携帯・ずっと前に読めたカードは、何も覚えない', async () => {
      suica()
      await wait(3001)
      await tapPhone()
      expect(text('phone-check-result')).toContain('付いていませんでした')
      expect(api.verify).toHaveBeenCalledTimes(1)
    })

    it('本人の登録済みカードは、そのまま使える', async () => {
      api.lookup.mockResolvedValue({ id: 'emp-1' })
      suica()
      await tapPhone()
      expect(text('phone-check-result')).toContain('登録済み')
      expect(api.verify).toHaveBeenCalledTimes(1)
    })

    it.each([
      ['検算が通らない', () => api.verify.mockResolvedValue([]), '確かめられませんでした'],
      ['別の人の携帯', () => api.verify.mockResolvedValue([{ index: 0, employee_id: 'emp-2' }]), '登録した人の携帯ではありません'],
      ['別の人の登録済みカード', () => api.lookup.mockResolvedValue({ id: 'emp-2' }), '人が違います'],
      ['カードを照会できない', () => api.lookup.mockRejectedValue(httpError(503)), '通信を確かめて'],
      ['カードが 2 枚', () => suica('ffff'), '2 枚以上'],
    ])('★ %s → 覚えずに、もう一度かざしてもらう', async (_name, arrange, message) => {
      arrange()
      suica()
      await tapPhone()
      expect(text('phone-check-message')).toContain(message)
      expect(api.verify).toHaveBeenCalledTimes(1)
      // やり直せる。前の回のカードは持ち越さない
      api.verify.mockResolvedValue([{ index: 0, employee_id: 'emp-1' }])
      await tapPhone()
      expect(text('phone-check-result')).toContain('付いていませんでした')
    })

    it('★ かざさなければ 1 分で終える。確かめずに終えてもよい。登録は済んでいる', async () => {
      await wait(60_000)
      expect(text('ic-card-done')).toContain('携帯を登録しました')
      expect(has('phone-check-result')).toBe(false)
    })

    it('確かめる途中で終えたら、後から結果で上書きしない', async () => {
      emit('PHONE', [HEX])
      await wait(100)
      await wrapper.find('[data-testid="phone-check-skip"]').trigger('click')
      await wait(5000)
      expect(has('ic-card-done')).toBe(true)
      expect(has('phone-check-result')).toBe(false)
    })
  })
})
