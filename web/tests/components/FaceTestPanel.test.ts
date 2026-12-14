import { describe, it, expect, vi, beforeEach } from 'vitest'
import { nextTick } from 'vue'
import type { VueWrapper } from '@vue/test-utils'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import FaceTestPanel from '~/components/FaceTestPanel.vue'

/**
 * ハンバーガーの「顔認証の確認」(Refs ippoan/alc-app#1015)。カード / 社員番号 → FaceAuth で照合だけ → 結果。
 * FaceAuth の中身は FaceAuth.test.ts の領分で、ここは配線だけ。従業員はすべて合成値
 */

const { getEmployeeByNfcIdMock, getEmployeeByCodeMock, sendDiagNowMock } = vi.hoisted(() => ({
  getEmployeeByNfcIdMock: vi.fn(),
  getEmployeeByCodeMock: vi.fn(),
  sendDiagNowMock: vi.fn(),
}))
vi.mock('~/utils/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/api')>()),
  getEmployeeByNfcId: getEmployeeByNfcIdMock,
  getEmployeeByCode: getEmployeeByCodeMock,
}))
vi.mock('~/utils/diag-send', () => ({ sendDiagNow: sendDiagNowMock }))

const NfcStatusStub = { name: 'NfcStatus', template: '<div class="nfc-stub"><slot name="title" /></div>', emits: ['read'] }

async function mountPanel(props: Record<string, unknown> = {}): Promise<VueWrapper> {
  const wrapper = await mountSuspended(FaceTestPanel, {
    props,
    shallow: true,
    global: { stubs: { NfcStatus: NfcStatusStub, EmployeeCodeKeypad: false, EmployeeLookup: false } },
  })
  await nextTick()
  return wrapper as VueWrapper
}

const faceAuth = (w: VueWrapper) => w.findComponent({ name: 'FaceAuth' })

async function tapCard(w: VueWrapper) {
  await w.findComponent(NfcStatusStub).vm.$emit('read', 'test-card-0001')
  await flushPromises()
}

beforeEach(() => {
  vi.clearAllMocks()
  getEmployeeByNfcIdMock.mockResolvedValue({ id: 'emp-1', name: '試験太郎' })
  sendDiagNowMock.mockResolvedValue('12:00:00 3 行 送信 (kiosk:1)')
})

describe('FaceTestPanel', () => {
  it('★ 人を決めると FaceAuth を verify・allowMasked・debug で出す (logContext・demoMode は渡さない。同意の画面も出さない)', async () => {
    const w = await mountPanel()
    expect(faceAuth(w).exists()).toBe(false)
    await tapCard(w)
    expect(w.findComponent({ name: 'BiometricConsent' }).exists()).toBe(false)
    const fa = faceAuth(w)
    expect(fa.props()).toMatchObject({ employeeId: 'emp-1', mode: 'verify', allowMasked: true, debug: true })
    expect(fa.props('logContext')).toBeUndefined()
    expect(fa.props('demoMode')).toBeFalsy()
    expect(w.text()).toContain('試験太郎さん')
  })

  it('★ 一致: 一致度とマスクなし・マスクありを大きく出す。「もう一度」で照合の画面を作り直す', async () => {
    const w = await mountPanel()
    await tapCard(w)
    faceAuth(w).vm.$emit('result', { verified: true, similarity: 0.81, unmasked: 0.81, masked: 0.52 })
    await nextTick()
    const result = w.find('[data-testid="face-test-result"]')
    expect(result.text()).toContain('一致')
    expect(result.text()).toContain('一致度 81%')
    expect(w.find('[data-testid="face-test-detail"]').text()).toBe('マスクなし 81% / マスクあり 52%')
    expect(faceAuth(w).exists()).toBe(false)
    await w.find('[data-testid="face-test-again"]').trigger('click')
    expect(faceAuth(w).exists()).toBe(true)
    expect(faceAuth(w).props('employeeId')).toBe('emp-1')
  })

  it('不一致・一致度の内訳が無い (マスクありが端末に無い)', async () => {
    const w = await mountPanel()
    await tapCard(w)
    faceAuth(w).vm.$emit('result', { verified: false, similarity: 0.42, unmasked: 0.42, masked: null })
    await nextTick()
    expect(w.find('[data-testid="face-test-result"]').text()).toContain('不一致')
    expect(w.find('[data-testid="face-test-detail"]').text()).toBe('マスクなし 42% / マスクあり この端末に無し')
  })

  it('内訳の無い結果はマスクなしも -', async () => {
    const w = await mountPanel()
    await tapCard(w)
    faceAuth(w).vm.$emit('result', { verified: false, similarity: 0 })
    await nextTick()
    expect(w.find('[data-testid="face-test-detail"]').text()).toBe('マスクなし - / マスクあり この端末に無し')
  })

  it('「別の人」・「× 中止」で人の特定に戻る', async () => {
    const w = await mountPanel()
    await tapCard(w)
    faceAuth(w).vm.$emit('result', { verified: true, similarity: 0.9 })
    await nextTick()
    await w.find('[data-testid="face-test-other"]').trigger('click')
    expect(w.findComponent(NfcStatusStub).exists()).toBe(true)
    await tapCard(w)
    faceAuth(w).vm.$emit('cancel')
    await nextTick()
    expect(faceAuth(w).exists()).toBe(false)
    expect(w.findComponent(NfcStatusStub).exists()).toBe(true)
  })

  it('★ 「ログ送信」は sendDiagNow (flushDiagOutbox の withHistory) を呼んで結果を出す。送っている間は押せない', async () => {
    let done!: (v: string) => void
    sendDiagNowMock.mockReturnValueOnce(new Promise(r => { done = r }))
    const w = await mountPanel()
    await w.find('[data-testid="face-test-send-log"]').trigger('click')
    expect(sendDiagNowMock).toHaveBeenCalledWith(String(useRuntimeConfig().public.signalingUrl))
    expect(w.find('[data-testid="face-test-send-log"]').text()).toBe('送信中...')
    expect(w.find('[data-testid="face-test-send-log"]').attributes('disabled')).toBeDefined()
    done('12:00:00 3 行 送信 (kiosk:1)')
    await flushPromises()
    expect(w.find('[data-testid="face-test-send-result"]').text()).toBe('12:00:00 3 行 送信 (kiosk:1)')
    expect(w.find('[data-testid="face-test-send-log"]').text()).toBe('ログ送信')
  })

  it('閉じるボタンは開いた画面の文言で close を出す。席から開いたら人の特定は席の鍵', async () => {
    const w = await mountPanel({ scope: 'manager-device', closeLabel: '運行管理者の画面に戻る' })
    expect(w.findComponent({ name: 'EmployeeLookup' }).props('scope')).toBe('manager-device')
    const close = w.find('[data-testid="face-test-close"]')
    expect(close.text()).toBe('運行管理者の画面に戻る')
    await close.trigger('click')
    expect(w.emitted('close')).toEqual([[]])
    const plain = await mountPanel()
    expect(plain.find('[data-testid="face-test-close"]').text()).toBe('通常点呼に戻る')
  })
})
