import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useSeatCardRead } from '~/composables/useSeatCardRead'

// 警告デバイスの合図 (連番 + 照会に送る id) と、USB の機体の行の受け口
const cardRead = ref<{ seq: number, lookupId: string } | null>(null)
const phoneRead = ref<{ args: string[] } | null>(null)
mockNuxtImport('useAlarmDevice', () => () => ({ cardRead, phoneRead }))
const valueWanted = vi.fn<(wanted: () => boolean, key: string) => void>()
mockNuxtImport('usePhoneNfcValue', () => (wanted: () => boolean, key: string) => valueWanted(wanted, key))
const phoneEnabled = ref(true)
mockNuxtImport('usePhoneNfcSetting', () => () => ({ enabled: phoneEnabled }))
const api = vi.hoisted(() => ({ verifyPhoneTenkoAnswers: vi.fn() }))
vi.mock('~/utils/api', async o => ({ ...(await o() as object), ...api }))
type HubEventHandler = (name: string, args: string[], source: string) => void
let hubHandler: HubEventHandler | null = null
const hubOff = vi.fn()
mockNuxtImport('useUsbHub', () => () => ({
  nfc: { onEvent: (cb: HubEventHandler) => { hubHandler = cb; return hubOff } },
}))

const active = ref(true)

function mountReader() {
  const onCard = vi.fn()
  const onPhone = vi.fn()
  const wrapper = mount(defineComponent({
    setup() {
      useSeatCardRead(onCard, { active: () => active.value, onPhone })
      return () => h('div')
    },
  }))
  return { wrapper, onCard, onPhone }
}

describe('useSeatCardRead', () => {
  beforeEach(() => {
    cardRead.value = null
    hubHandler = null
    hubOff.mockClear()
  })

  it('警告デバイスのカードと、USB の機体のカードの行 (社員証・免許証) を同じ合図で渡す', async () => {
    const { wrapper, onCard } = mountReader()
    cardRead.value = { seq: 1, lookupId: '0123456789abcdef' }
    await nextTick()
    hubHandler!('TIMECARD', ['card_id=04a1b2c3', 'card_kind=nfca_uid'], 'vein-station')
    hubHandler!('NFC_LICENSE', ['issue=20230609', 'expiry=20280513'], 'cores3')
    expect(onCard.mock.calls).toEqual([['0123456789abcdef'], ['04a1b2c3'], ['2023060920280513']])
    wrapper.unmount()
  })

  it('カードでない行・合図が消えた (null) ときは渡さない', async () => {
    const { wrapper, onCard } = mountReader()
    hubHandler!('FC1200', ['state=ready'], 'vein-station')
    cardRead.value = { seq: 1, lookupId: '04a1b2c3' }
    await nextTick()
    onCard.mockClear()
    cardRead.value = null
    await nextTick()
    expect(onCard).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('unmount で USB の受け口を外し、その後の合図は渡さない', async () => {
    const { wrapper, onCard } = mountReader()
    const handler = hubHandler!
    wrapper.unmount()
    expect(hubOff).toHaveBeenCalledTimes(1)
    handler('TIMECARD', ['card_id=04a1b2c3', 'card_kind=nfca_uid'], 'vein-station')
    cardRead.value = { seq: 2, lookupId: '04a1b2c3' }
    await nextTick()
    expect(onCard).not.toHaveBeenCalled()
  })
})

describe('useSeatCardRead の携帯 (Refs ippoan/alc-app#1250)', () => {
  const ANSWER = '0011223344556677' + '5a' + '01020304' + 'ab'.repeat(12)
  const SUICA = ['card_id=0123456789abcdef', 'card_kind=felica_idm']
  let current: ReturnType<typeof mountReader>
  const flush = () => vi.advanceTimersByTimeAsync(0)
  beforeEach(() => {
    vi.useFakeTimers()
    cardRead.value = null
    phoneRead.value = null
    active.value = true
    phoneEnabled.value = true
    valueWanted.mockClear()
    api.verifyPhoneTenkoAnswers.mockReset().mockResolvedValue([{ index: 0, employee_id: 'e1', name: '', nfc_id: null, handle: '' }])
    current = mountReader()
  })
  afterEach(() => {
    current.wrapper.unmount()
    vi.useRealTimers()
  })

  it('★ 警告デバイスと USB の機体の答えを、席の鍵で検算して社員の id を渡す', async () => {
    phoneRead.value = { args: [ANSWER] }
    await flush()
    hubHandler!('PHONE', [ANSWER], 'vein-station')
    await flush()
    expect(api.verifyPhoneTenkoAnswers).toHaveBeenCalledWith([{ value: '0011223344556677', status: 0x5A, nonce: '01020304', mac: 'ab'.repeat(12) }], undefined, 'seat')
    expect(current.onPhone.mock.calls).toEqual([['e1'], ['e1']])
    phoneRead.value = null
    await flush()
    expect(api.verifyPhoneTenkoAnswers).toHaveBeenCalledTimes(2)
  })

  it('★ 検算が通ったら、一緒に読めた携帯の中のカードは捨てる。2 秒たてば次のカードを受ける', async () => {
    hubHandler!('PHONE', [ANSWER], 'vein-station')
    hubHandler!('TIMECARD', SUICA, 'vein-station')
    await flush()
    hubHandler!('TIMECARD', SUICA, 'vein-station')
    expect(current.onPhone).toHaveBeenCalledWith('e1')
    expect(current.onCard).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2000)
    hubHandler!('TIMECARD', SUICA, 'vein-station')
    expect(current.onCard).toHaveBeenCalledTimes(1)
  })

  it('★ 検算が通らなければ、一緒に読めたカードで見る。カードも無ければ null を渡す', async () => {
    api.verifyPhoneTenkoAnswers.mockResolvedValueOnce([])
    hubHandler!('PHONE', [ANSWER], 'vein-station')
    hubHandler!('TIMECARD', SUICA, 'vein-station')
    await flush()
    expect(current.onCard).toHaveBeenCalledWith('0123456789abcdef')
    expect(current.onPhone).not.toHaveBeenCalled()
    api.verifyPhoneTenkoAnswers.mockRejectedValueOnce(new Error('offline'))
    hubHandler!('PHONE', [ANSWER], 'vein-station')
    await flush()
    expect(current.onPhone).toHaveBeenCalledWith(null)
    // 失敗の後のカードはすぐ受ける
    hubHandler!('TIMECARD', SUICA, 'vein-station')
    expect(current.onCard).toHaveBeenCalledTimes(2)
  })

  it('★ 待つ間に新しくかざしたら、古い検算の結果は使わない', async () => {
    let first!: (v: unknown[]) => void
    api.verifyPhoneTenkoAnswers.mockImplementationOnce(() => new Promise((r) => { first = r }))
    hubHandler!('PHONE', [ANSWER], 'vein-station')
    hubHandler!('PHONE', [ANSWER], 'vein-station')
    await flush()
    first([{ index: 0, employee_id: 'old' }])
    await flush()
    expect(current.onPhone.mock.calls).toEqual([['e1']])
  })

  it('形の違う答え・設定がオフ・受けない間・unmount の後は検算しない。値を渡すのも受ける間だけ', async () => {
    const [wanted, key] = valueWanted.mock.calls[0]!
    expect(key).toBe('seat')
    expect(wanted()).toBe(true)
    hubHandler!('PHONE', ['zz'], 'vein-station')
    active.value = false
    expect(wanted()).toBe(false)
    hubHandler!('PHONE', [ANSWER], 'vein-station')
    active.value = true
    phoneEnabled.value = false
    expect(wanted()).toBe(false)
    hubHandler!('PHONE', [ANSWER], 'vein-station')
    phoneEnabled.value = true
    const handler = hubHandler!
    current.wrapper.unmount()
    handler('PHONE', [ANSWER], 'vein-station')
    await flush()
    expect(api.verifyPhoneTenkoAnswers).not.toHaveBeenCalled()
  })
})
