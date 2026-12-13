import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref, readonly, nextTick } from 'vue'
import type { VueWrapper } from '@vue/test-utils'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import RegisterPage from '~/pages/register.vue'
import { BIOMETRIC_CONSENT_VERSION } from '~/utils/biometric-consent'

/**
 * register.vue の指静脈登録手順 (Refs ippoan/vein-match#20)。
 * 顔登録 (FaceAuth 実物は使わない) やドロップダウンの列挙は最小限に留め、
 * 「乗務員を選んだ後の指静脈ボタン」だけを見る。
 */

mockNuxtImport('useAuth', () => () => ({
  isAuthenticated: ref(true),
  isLoading: ref(false),
  accessToken: ref('admin-jwt'),
  deviceTenantId: ref('tenant-1'),
  refreshAccessToken: vi.fn(async () => {}),
}))

const veinIsConnected = ref(false)
const veinCapture = vi.fn(async () => 'AABBCC')
const veinSay = vi.fn(async () => {})
const veinSecurity = vi.fn(async (level?: number) => level ?? 1)
const veinModuleEnroll = vi.fn(async () => { throw new Error('TIMEOUT') })
const veinConnect = vi.fn(async () => true)
let veinIsSupported = true

mockNuxtImport('useVeinSerial', () => () => ({
  get isSupported() { return veinIsSupported },
  isConnected: readonly(veinIsConnected),
  connect: veinConnect,
  disconnect: vi.fn(async () => {}),
  capture: veinCapture,
  say: veinSay,
  security: veinSecurity,
  enroll: veinModuleEnroll,
  syncClear: vi.fn(async () => {}),
}))

const putVeinTemplateMock = vi.fn(async () => ({ employee_id: 'emp-1', updated_at: '2026-09-25T00:00:00Z' }))
const uploadFacePhotoMock = vi.fn(async (): Promise<string> => 'https://example.test/face.jpg')
const updateEmployeeFaceMock = vi.fn(async (): Promise<unknown> => ({}))
vi.mock('~/utils/face-event', () => ({ reportFaceEvent: vi.fn() }))
vi.mock('~/utils/face-db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/face-db')>()),
  getFaceDescriptor: vi.fn(async () => [0.5]),
}))

vi.mock('~/utils/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('~/utils/api')>()
  return {
    ...actual,
    getEmployees: vi.fn(async () => [{ id: 'emp-1', name: '山田太郎', code: 'D001' }]),
    putVeinTemplate: (...args: unknown[]) => putVeinTemplateMock(...(args as [string, string[]])),
    uploadFacePhoto: (...args: unknown[]) => (uploadFacePhotoMock as (...a: unknown[]) => Promise<string>)(...args),
    updateEmployeeFace: (...args: unknown[]) => (updateEmployeeFaceMock as (...a: unknown[]) => Promise<unknown>)(...args),
    // モジュール経路の登録は、撮り始める前に他の人の記録を取る (採点用。Refs ippoan/alc-app#745)
    getVeinModuleTemplates: vi.fn(async () => ({ templates: [] })),
  }
})
vi.mock('~/utils/vein-match', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/vein-match')>()),
  loadVeinWasm: vi.fn(async () => {}),
}))

// サーバー形式 (2 回読んで PUT) の登録を確かめる。今の本番はすべてモジュール経路
// (`usesVeinModule` が真) で、そちらは useVeinEnroll.test.ts で見る (Refs ippoan/alc-app#436)
const viaModule = vi.hoisted(() => ({ on: false }))
vi.mock('~/utils/vein-module', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/vein-module')>()),
  usesVeinModule: () => viaModule.on,
}))

async function mountRegister(): Promise<VueWrapper> {
  const wrapper = await mountSuspended(RegisterPage, { shallow: true })
  await nextTick()
  await nextTick()
  return wrapper as VueWrapper
}

function consentScreen(wrapper: VueWrapper) {
  return wrapper.findComponent({ name: 'BiometricConsent' })
}

/** 一覧から選ぶ。既定で続けて同意の画面で同意する (`consent: false` で同意の画面のまま) */
async function selectEmployee(wrapper: VueWrapper, opts: { consent?: boolean } = {}) {
  await wrapper.find('select').setValue('emp-1')
  await nextTick()
  if (opts.consent === false) return
  consentScreen(wrapper).vm.$emit('agree')
  await nextTick()
}

function veinButton(wrapper: VueWrapper) {
  const button = wrapper.findAll('button').find(b => b.text().includes('指静脈'))
  if (!button) throw new Error('指静脈ボタンが見つかりません')
  return button
}

describe('pages/register — 指静脈登録', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    veinIsConnected.value = false
    veinIsSupported = true
    veinCapture.mockReset().mockResolvedValue('AABBCC')
    veinSay.mockReset().mockResolvedValue(undefined)
    veinConnect.mockReset().mockResolvedValue(true)
    putVeinTemplateMock.mockReset().mockResolvedValue({ employee_id: 'emp-1', updated_at: '2026-09-25T00:00:00Z' })
  })

  it('マウント時に veinSerial.connect() を呼ぶ', async () => {
    await mountRegister()
    expect(veinConnect).toHaveBeenCalled()
  })

  it('人を選ぶと、顔・指静脈の登録の前に同意の画面を出す。同意しなければ選び直しに戻り、選び直すと同意も取り直す', async () => {
    const wrapper = await mountRegister()
    await selectEmployee(wrapper, { consent: false })
    expect(consentScreen(wrapper).props('name')).toBe('山田太郎')
    expect(wrapper.findComponent({ name: 'FaceAuth' }).exists()).toBe(false)
    expect(wrapper.text()).not.toContain('指静脈の登録')
    // 同意しない → 選択を外す
    consentScreen(wrapper).vm.$emit('decline')
    await nextTick()
    expect(consentScreen(wrapper).exists()).toBe(false)
    expect((wrapper.find('select').element as HTMLSelectElement).value).toBe('')
    // 同意すると顔と指静脈の登録が出る
    await selectEmployee(wrapper)
    expect(wrapper.findComponent({ name: 'FaceAuth' }).exists()).toBe(true)
    expect(wrapper.text()).toContain('指静脈の登録')
    // 選び直すと同意の画面に戻る
    await wrapper.find('select').setValue('')
    await nextTick()
    await selectEmployee(wrapper, { consent: false })
    expect(consentScreen(wrapper).exists()).toBe(true)
  })

  it('顔をサーバーへ送れなければ理由と「再送信」を出し、押すと同じ写真で送り直す', async () => {
    uploadFacePhotoMock.mockReset().mockRejectedValueOnce(new Error('HTTP 401')).mockResolvedValue('https://example.test/face.jpg')
    updateEmployeeFaceMock.mockReset().mockResolvedValue({})
    const wrapper = await mountRegister()
    await selectEmployee(wrapper)
    const blob = new Blob(['x'])
    wrapper.findComponent({ name: 'FaceAuth' }).vm.$emit('registered', blob)
    await flushPromises()
    const err = wrapper.find('[data-testid="register-face-upload-error"]')
    expect(err.exists()).toBe(true)
    expect(err.text()).toContain('HTTP 401')
    expect(updateEmployeeFaceMock).not.toHaveBeenCalled()

    await wrapper.find('[data-testid="register-face-retry"]').trigger('click')
    await flushPromises()
    expect(uploadFacePhotoMock).toHaveBeenLastCalledWith(blob, 'default')
    expect(updateEmployeeFaceMock).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="register-face-upload-error"]').exists()).toBe(false)
  })

  it('顔登録の「× 中止」で人を選ぶところへ戻り、選び直すと同意も取り直す', async () => {
    const wrapper = await mountRegister()
    await selectEmployee(wrapper)
    wrapper.findComponent({ name: 'FaceAuth' }).vm.$emit('cancel')
    await nextTick()
    expect(wrapper.findComponent({ name: 'FaceAuth' }).exists()).toBe(false)
    expect((wrapper.find('select').element as HTMLSelectElement).value).toBe('')
    await selectEmployee(wrapper, { consent: false })
    expect(consentScreen(wrapper).exists()).toBe(true)
  })

  it('端末が未接続だとボタンが押せず、理由が出る', async () => {
    const wrapper = await mountRegister()
    await selectEmployee(wrapper)

    const button = veinButton(wrapper)
    expect(button.attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('Vein Station (指静脈読み取り端末) が接続されていません')
  })

  it('WebSerial 非対応でもボタンが押せず、理由が出る', async () => {
    veinIsSupported = false
    const wrapper = await mountRegister()
    await selectEmployee(wrapper)

    const button = veinButton(wrapper)
    expect(button.attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('WebSerial に対応していません')
  })

  it('接続済みなら押せる。2 回読んで PUT が呼ばれ、案内は PLACE→AGAIN→ENROLLED の順', async () => {
    veinIsConnected.value = true
    const wrapper = await mountRegister()
    await selectEmployee(wrapper)

    const button = veinButton(wrapper)
    expect(button.attributes('disabled')).toBeUndefined()

    veinCapture.mockResolvedValueOnce('HEX-FIRST').mockResolvedValueOnce('HEX-SECOND')
    await button.trigger('click')
    await flushPromises()

    expect(veinCapture).toHaveBeenCalledTimes(2)
    expect(putVeinTemplateMock).toHaveBeenCalledWith('emp-1', ['HEX-FIRST', 'HEX-SECOND'], BIOMETRIC_CONSENT_VERSION, 'default')
    expect(veinSay.mock.calls.map(c => c[0])).toEqual(['PLACE', 'AGAIN', 'ENROLLED'])
    expect(wrapper.text()).toContain('指静脈を登録しました')
  })

  it('1 回目の capture が失敗したら FAILED を案内し、理由を表示する (PUT は呼ばない)', async () => {
    veinIsConnected.value = true
    const wrapper = await mountRegister()
    await selectEmployee(wrapper)

    veinCapture.mockRejectedValueOnce(new Error('NO_FINGER'))
    await veinButton(wrapper).trigger('click')
    await flushPromises()

    expect(putVeinTemplateMock).not.toHaveBeenCalled()
    expect(veinSay.mock.calls.map(c => c[0])).toEqual(['PLACE', 'FAILED'])
    expect(wrapper.text()).toContain('NO_FINGER')
  })

  it('2 回目の capture が失敗したら FAILED を案内し、理由を表示する (PUT は呼ばない)', async () => {
    veinIsConnected.value = true
    const wrapper = await mountRegister()
    await selectEmployee(wrapper)

    veinCapture.mockResolvedValueOnce('HEX-FIRST').mockRejectedValueOnce(new Error('READ_FAIL'))
    await veinButton(wrapper).trigger('click')
    await flushPromises()

    expect(putVeinTemplateMock).not.toHaveBeenCalled()
    expect(veinSay.mock.calls.map(c => c[0])).toEqual(['PLACE', 'AGAIN', 'FAILED'])
    expect(wrapper.text()).toContain('READ_FAIL')
  })

  it('422 なら putVeinTemplate の message を表示する (FAILED も案内する)', async () => {
    veinIsConnected.value = true
    const wrapper = await mountRegister()
    await selectEmployee(wrapper)

    putVeinTemplateMock.mockRejectedValueOnce(
      new Error('API エラー (422): {"error":"invalid_chara_hex","message":"特徴量が16進数ではありません"}'),
    )
    await veinButton(wrapper).trigger('click')
    await flushPromises()

    expect(veinSay.mock.calls.map(c => c[0])).toEqual(['PLACE', 'AGAIN', 'FAILED'])
    expect(wrapper.text()).toContain('特徴量が16進数ではありません')
    expect(wrapper.text()).not.toContain('指静脈を登録しました')
  })

  describe('★ 照合の厳しさ 1 で登録する口 (Refs ippoan/alc-app#745)', () => {
    afterEach(() => { viaModule.on = false })

    it('モジュール経路で「登録のときだけ 2」なら出し、押すと厳しくせずに登録する', async () => {
      viaModule.on = true
      veinIsConnected.value = true
    veinSecurity.mockClear()
      const wrapper = await mountRegister()
      await selectEmployee(wrapper)
      const loose = wrapper.find('[data-testid="vein-enroll-loose"]')
      expect(loose.exists()).toBe(true)
      await loose.trigger('click')
      await flushPromises()
      await vi.waitFor(() => expect(wrapper.text()).toContain('TIMEOUT'))
      expect(veinModuleEnroll).toHaveBeenCalled()
      expect(veinSecurity).not.toHaveBeenCalledWith(2)
    })

    it('モジュール経路でなければ出さない', async () => {
      veinIsConnected.value = true
    const wrapper = await mountRegister()
      await selectEmployee(wrapper)
      expect(wrapper.find('[data-testid="vein-enroll-loose"]').exists()).toBe(false)
    })
  })
})
