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

const api = vi.hoisted(() => ({ byNfc: vi.fn(), create: vi.fn(), lookup: vi.fn() }))
vi.mock('~/utils/api', async importOriginal => ({
  ...await importOriginal<typeof import('~/utils/api')>(),
  getEmployeeByNfcId: api.byNfc,
  createTimecardCard: api.create,
  lookupEmployeeByCard: api.lookup,
}))

const NfcStub = { name: 'NfcStatus', props: { licenseOnly: Boolean, compact: Boolean }, emits: ['read'], template: '<div />' }
const FaceStub = { name: 'FaceIdentityOption', props: ['employee', 'logContext', 'auto', 'failureHint'], emits: ['verified', 'back'], template: '<div data-testid="face" />' }

// 従業員・番号はすべて合成値
const EMP = { id: 'emp-1', name: 'テスト太郎', face_approval_status: 'approved' }
const LICENSE = '2024010120290101'
const CARD = '0a1b2c3d4e5f6071'

type Wrapper = Awaited<ReturnType<typeof mountSuspended>>
let wrapper: Wrapper

async function mountIt(props = {}) {
  wrapper = await mountSuspended(IcCardRegistration, { props, global: { stubs: { NfcStatus: NfcStub, FaceIdentityOption: FaceStub } } })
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
