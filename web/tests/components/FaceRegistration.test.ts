import { describe, it, expect, vi, beforeEach } from 'vitest'
import { nextTick } from 'vue'
import type { VueWrapper } from '@vue/test-utils'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import FaceRegistration from '~/components/FaceRegistration.vue'
import { employeeNotFoundByCode } from '~/utils/employee-lookup-messages'
import { FACE_MODEL_VERSION } from '~/composables/useFaceDetection'

/**
 * ハンバーガーの「顔の登録」(Refs #975)。カード / 社員番号 → 同意 → FaceAuth で撮って保存。
 * FaceAuth の中身 (カメラ・モデル) は FaceAuth.test.ts の領分で、ここは配線だけ。従業員はすべて合成値。
 */

const { getEmployeeByNfcIdMock, getEmployeeByCodeMock, uploadFacePhotoMock, updateEmployeeFaceMock, getFaceDescriptorMock } = vi.hoisted(() => ({
  getEmployeeByNfcIdMock: vi.fn(),
  getEmployeeByCodeMock: vi.fn(),
  uploadFacePhotoMock: vi.fn(),
  updateEmployeeFaceMock: vi.fn(),
  getFaceDescriptorMock: vi.fn(),
}))

vi.mock('~/utils/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/api')>()),
  getEmployeeByNfcId: getEmployeeByNfcIdMock,
  getEmployeeByCode: getEmployeeByCodeMock,
  uploadFacePhoto: uploadFacePhotoMock,
  updateEmployeeFace: updateEmployeeFaceMock,
}))
vi.mock('~/utils/face-db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/face-db')>()),
  getFaceDescriptor: getFaceDescriptorMock,
}))

const NfcStatusStub = { name: 'NfcStatus', template: '<div class="nfc-stub"><slot name="title" /></div>', emits: ['read'] }

async function mountFace(props: Record<string, unknown> = {}): Promise<VueWrapper> {
  const wrapper = await mountSuspended(FaceRegistration, {
    props,
    shallow: true,
    global: { stubs: { NfcStatus: NfcStatusStub, EmployeeCodeKeypad: false, EmployeeLookup: false } },
  })
  await nextTick()
  return wrapper as VueWrapper
}

const consent = (w: VueWrapper) => w.findComponent({ name: 'BiometricConsent' })
const faceAuth = (w: VueWrapper) => w.findComponent({ name: 'FaceAuth' })

async function tapCard(w: VueWrapper, nfcId = 'test-card-0001') {
  await w.findComponent(NfcStatusStub).vm.$emit('read', nfcId)
  await flushPromises()
}

async function agree(w: VueWrapper) {
  consent(w).vm.$emit('agree')
  await flushPromises()
}

beforeEach(() => {
  vi.clearAllMocks()
  getEmployeeByNfcIdMock.mockResolvedValue({ id: 'emp-1', name: '試験太郎' })
  getEmployeeByCodeMock.mockResolvedValue({ id: 'emp-2', name: '試験花子' })
  uploadFacePhotoMock.mockResolvedValue('https://example.test/face.jpg')
  updateEmployeeFaceMock.mockResolvedValue({})
  getFaceDescriptorMock.mockResolvedValue([0.1, 0.2])
})

describe('FaceRegistration', () => {
  it('★ カードで人を決める → 同意 → FaceAuth (register) が開き、撮ると写真と特徴量を保存して「登録しました」', async () => {
    const w = await mountFace()
    expect(w.text()).toContain('顔の登録')
    expect(consent(w).exists()).toBe(false)
    await tapCard(w)
    // 測定台の鍵 (scope 省略) で引く
    expect(getEmployeeByNfcIdMock).toHaveBeenCalledWith('test-card-0001', 'bp-station')
    expect(consent(w).exists()).toBe(true)
    expect(consent(w).props('name')).toBe('試験太郎')
    expect(faceAuth(w).exists()).toBe(false)

    await agree(w)
    expect(faceAuth(w).props('employeeId')).toBe('emp-1')
    expect(faceAuth(w).props('mode')).toBe('register')

    const blob = new Blob(['x'])
    faceAuth(w).vm.$emit('registered', blob)
    await flushPromises()
    expect(uploadFacePhotoMock).toHaveBeenCalledWith(blob, 'default')
    expect(updateEmployeeFaceMock).toHaveBeenCalledWith('emp-1', 'https://example.test/face.jpg', [0.1, 0.2], FACE_MODEL_VERSION, 'default')
    expect(w.find('[data-testid="face-registered"]').text()).toContain('試験太郎さん')
    expect(w.find('[data-testid="face-upload-error"]').exists()).toBe(false)

    // 次の人へ: 人の特定に戻り、同意も取り直す
    await w.find('[data-testid="face-next"]').trigger('click')
    expect(w.findComponent(NfcStatusStub).exists()).toBe(true)
    await tapCard(w)
    expect(consent(w).exists()).toBe(true)
  })

  it('社員番号でも決められ、運行管理者の画面からは席の鍵で引く', async () => {
    const w = await mountFace({ scope: 'manager-device' })
    for (const k of ['1', '2', 'submit']) await w.find(`[data-key="${k}"]`).trigger('click')
    await flushPromises()
    expect(getEmployeeByCodeMock).toHaveBeenCalledWith('12', 'manager-device')
    expect(consent(w).props('name')).toBe('試験花子')
  })

  it('見つからなければ理由を出し、同意の画面には進まない', async () => {
    getEmployeeByCodeMock.mockRejectedValue(Object.assign(new Error('API エラー (404): employee_not_found'), { status: 404 }))
    const w = await mountFace()
    for (const k of ['9', 'submit']) await w.find(`[data-key="${k}"]`).trigger('click')
    await flushPromises()
    expect(w.text()).toContain(employeeNotFoundByCode('9'))
    expect(consent(w).exists()).toBe(false)
  })

  it('同意しなければ登録せず人の特定に戻る。「別の人にする」でも戻る', async () => {
    const w = await mountFace()
    await tapCard(w)
    consent(w).vm.$emit('decline')
    await nextTick()
    expect(w.findComponent(NfcStatusStub).exists()).toBe(true)
    expect(faceAuth(w).exists()).toBe(false)

    await tapCard(w)
    await agree(w)
    await w.find('[data-testid="face-other"]').trigger('click')
    expect(w.findComponent(NfcStatusStub).exists()).toBe(true)
  })

  it('顔を撮る画面の「× 中止」で人の特定に戻り、同意も取り直す', async () => {
    const w = await mountFace()
    await tapCard(w)
    await agree(w)
    faceAuth(w).vm.$emit('cancel')
    await nextTick()
    expect(faceAuth(w).exists()).toBe(false)
    expect(w.findComponent(NfcStatusStub).exists()).toBe(true)
    expect(updateEmployeeFaceMock).not.toHaveBeenCalled()
    await tapCard(w)
    expect(consent(w).exists()).toBe(true)
  })

  it('写真が無くても特徴量は保存し、保存に失敗しても「登録しました」に進んで失敗を添える。保存中は閉じられない', async () => {
    let fail: (e: Error) => void = () => {}
    updateEmployeeFaceMock.mockImplementation(() => new Promise((_, reject) => { fail = reject }))
    const w = await mountFace()
    await tapCard(w)
    await agree(w)
    faceAuth(w).vm.$emit('registered', null)
    await flushPromises()
    expect(uploadFacePhotoMock).not.toHaveBeenCalled()
    expect(w.find('[data-testid="face-uploading"]').exists()).toBe(true)
    expect(w.find('[data-testid="face-close"]').exists()).toBe(false)
    expect(w.find('[data-testid="face-other"]').exists()).toBe(false)

    fail(new Error('HTTP 403'))
    await flushPromises()
    expect(w.find('[data-testid="face-registered"]').exists()).toBe(true)
    expect(w.find('[data-testid="face-upload-error"]').exists()).toBe(true)
    expect(w.find('[data-testid="face-upload-error"]').text()).toContain('HTTP 403')
    expect(w.find('[data-testid="face-close"]').exists()).toBe(true)

    // 再送信: 同じ人で送り直し、送れたら失敗の表示が消える
    updateEmployeeFaceMock.mockResolvedValue({})
    await w.find('[data-testid="face-retry"]').trigger('click')
    await flushPromises()
    expect(updateEmployeeFaceMock).toHaveBeenCalledTimes(2)
    expect(updateEmployeeFaceMock).toHaveBeenLastCalledWith('emp-1', undefined, [0.1, 0.2], FACE_MODEL_VERSION, 'default')
    expect(w.find('[data-testid="face-upload-error"]').exists()).toBe(false)
  })

  it('閉じるボタンは渡した文言で、押すと close', async () => {
    const w = await mountFace({ closeLabel: '運行管理者の画面に戻る' })
    const close = w.find('[data-testid="face-close"]')
    expect(close.text()).toBe('運行管理者の画面に戻る')
    await close.trigger('click')
    expect(w.emitted('close')).toHaveLength(1)
  })
})
