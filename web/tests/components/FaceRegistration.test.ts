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

const { getEmployeeByNfcIdMock, getEmployeeByCodeMock, uploadFacePhotoMock, updateEmployeeFaceMock, getFaceDescriptorMock, reportFaceEventMock } = vi.hoisted(() => ({
  reportFaceEventMock: vi.fn(),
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

vi.mock('~/utils/face-event', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/face-event')>()),
  reportFaceEvent: reportFaceEventMock,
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

async function choosePlain(w: VueWrapper) {
  await w.find('[data-testid="face-kind-plain"]').trigger('click')
  await flushPromises()
}

async function chooseMasked(w: VueWrapper) {
  await w.find('[data-testid="face-kind-masked"]').trigger('click')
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
    // 同意の後は種類を選ぶ (選ぶまでは撮らない)
    expect(faceAuth(w).exists()).toBe(false)
    expect(w.find('[data-testid="face-kind-plain"]').text()).toBe('マスクなしで登録')
    expect(w.find('[data-testid="face-kind-masked"]').text()).toBe('マスクありで登録')
    await choosePlain(w)
    expect(faceAuth(w).props('employeeId')).toBe('emp-1')
    expect(faceAuth(w).props('masked')).toBeFalsy()
    expect(faceAuth(w).props('mode')).toBe('register')

    const blob = new Blob(['x'])
    faceAuth(w).vm.$emit('registered', blob)
    await flushPromises()
    expect(uploadFacePhotoMock).toHaveBeenCalledWith(blob, 'default')
    expect(updateEmployeeFaceMock).toHaveBeenCalledWith('emp-1', 'https://example.test/face.jpg', [0.1, 0.2], FACE_MODEL_VERSION, 'default')
    expect(w.find('[data-testid="face-registered"]').text()).toContain('試験太郎さん')
    expect(w.find('[data-testid="face-upload-error"]').exists()).toBe(false)
    expect(reportFaceEventMock).toHaveBeenCalledWith(expect.objectContaining({ kind: 'enroll', result: 'success' }), undefined)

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
    await choosePlain(w)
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
    await choosePlain(w)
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

  describe('マスクありで登録 (この端末の中だけ。Refs ippoan/alc-app#1015)', () => {
    it('★ マスクを外して本人確認 (マスクなしとだけ照合) → マスクをつける案内 → masked で撮る → 端末にだけ登録。サーバーへは送らない', async () => {
      const w = await mountFace()
      await tapCard(w)
      await agree(w)
      await chooseMasked(w)
      expect(getFaceDescriptorMock).toHaveBeenCalledWith('emp-1', FACE_MODEL_VERSION)

      // 1: 本人確認。マスクありには当てない・デモ・記録の送り先は渡さない
      expect(w.find('[data-testid="face-masked-verify"]').text()).toContain('マスクを外して')
      const verify = faceAuth(w)
      expect(verify.props('mode')).toBe('verify')
      expect(verify.props('employeeId')).toBe('emp-1')
      expect(verify.props('allowMasked')).toBeFalsy()
      expect(verify.props('demoMode')).toBeFalsy()
      expect(verify.props('logContext')).toBeUndefined()
      verify.vm.$emit('result', { verified: true, similarity: 0.8 })
      await flushPromises()

      // 2: 案内と「撮る」(撮るまで FaceAuth は出さない)
      expect(faceAuth(w).exists()).toBe(false)
      expect(w.find('[data-testid="face-masked-guide"]').text()).toContain('マスクをつけてください')
      await w.find('[data-testid="face-masked-capture"]').trigger('click')

      // 3: masked で撮る
      const capture = faceAuth(w)
      expect(capture.props('mode')).toBe('register')
      expect(capture.props('masked')).toBe(true)
      capture.vm.$emit('registered', new Blob(['x']))
      await flushPromises()

      // 4: 完了。サーバー保存 (写真・特徴量) は呼ばない
      expect(w.find('[data-testid="face-masked-registered"]').text()).toContain('この端末にマスクありの顔を登録しました (この端末の顔認証でだけ使います)')
      expect(uploadFacePhotoMock).not.toHaveBeenCalled()
      expect(updateEmployeeFaceMock).not.toHaveBeenCalled()
      expect(reportFaceEventMock).not.toHaveBeenCalled()

      // 次の人へ: 人の特定に戻り、種類も選び直す
      await w.find('[data-testid="face-next"]').trigger('click')
      expect(w.findComponent(NfcStatusStub).exists()).toBe(true)
      await tapCard(w)
      await agree(w)
      expect(w.find('[data-testid="face-kind-masked"]').exists()).toBe(true)
    })

    it('★ 本人確認が合わなければ登録に進まない (FaceAuth が「やり直す」を出す)', async () => {
      const w = await mountFace()
      await tapCard(w)
      await agree(w)
      await chooseMasked(w)
      faceAuth(w).vm.$emit('result', { verified: false, similarity: 0.2 })
      await flushPromises()
      expect(faceAuth(w).props('mode')).toBe('verify')
      expect(w.find('[data-testid="face-masked-guide"]').exists()).toBe(false)
    })

    it('★ 端末にマスクなしの顔が無ければ照合せず「先にマスクなしで登録」。押すとマスクなしの登録へ', async () => {
      getFaceDescriptorMock.mockResolvedValue(null)
      const w = await mountFace()
      await tapCard(w)
      await agree(w)
      await chooseMasked(w)
      expect(faceAuth(w).exists()).toBe(false)
      expect(w.find('[data-testid="face-masked-need-plain"]').text()).toContain('先にマスクなしで登録してください')
      await w.find('[data-testid="face-masked-to-plain"]').trigger('click')
      expect(faceAuth(w).props('mode')).toBe('register')
      expect(faceAuth(w).props('masked')).toBeFalsy()
    })

    it('本人確認・撮る画面の「× 中止」で人の特定に戻る', async () => {
      const w = await mountFace()
      await tapCard(w)
      await agree(w)
      await chooseMasked(w)
      faceAuth(w).vm.$emit('cancel')
      await nextTick()
      expect(w.findComponent(NfcStatusStub).exists()).toBe(true)

      await tapCard(w)
      await agree(w)
      await chooseMasked(w)
      faceAuth(w).vm.$emit('result', { verified: true, similarity: 0.8 })
      await flushPromises()
      await w.find('[data-testid="face-masked-capture"]').trigger('click')
      faceAuth(w).vm.$emit('cancel')
      await nextTick()
      expect(w.findComponent(NfcStatusStub).exists()).toBe(true)
      expect(updateEmployeeFaceMock).not.toHaveBeenCalled()
    })
  })

  it('閉じるボタンは渡した文言で、押すと close', async () => {
    const w = await mountFace({ closeLabel: '運行管理者の画面に戻る' })
    const close = w.find('[data-testid="face-close"]')
    expect(close.text()).toBe('運行管理者の画面に戻る')
    await close.trigger('click')
    expect(w.emitted('close')).toHaveLength(1)
  })
})
