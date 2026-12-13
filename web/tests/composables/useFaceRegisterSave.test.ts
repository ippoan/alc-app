import { describe, it, expect, vi, beforeEach } from 'vitest'
import { useFaceRegisterSave } from '~/composables/useFaceRegisterSave'
import { FACE_MODEL_VERSION } from '~/composables/useFaceDetection'

/** 顔の登録の後の保存 (register.vue と FaceRegistration の共通。Refs #975) */

const { uploadFacePhotoMock, updateEmployeeFaceMock, getFaceDescriptorMock } = vi.hoisted(() => ({
  uploadFacePhotoMock: vi.fn(),
  updateEmployeeFaceMock: vi.fn(),
  getFaceDescriptorMock: vi.fn(),
}))

vi.mock('~/utils/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/api')>()),
  uploadFacePhoto: uploadFacePhotoMock,
  updateEmployeeFace: updateEmployeeFaceMock,
}))
const reportFaceEventMock = vi.hoisted(() => vi.fn())
vi.mock('~/utils/face-event', () => ({ reportFaceEvent: reportFaceEventMock }))
vi.mock('~/utils/face-db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/face-db')>()),
  getFaceDescriptor: getFaceDescriptorMock,
}))

beforeEach(() => {
  vi.clearAllMocks()
  uploadFacePhotoMock.mockResolvedValue('https://example.test/face.jpg')
  updateEmployeeFaceMock.mockResolvedValue({})
  getFaceDescriptorMock.mockResolvedValue([0.5])
})

const CTX = { screen: 'kiosk' }

describe('useFaceRegisterSave', () => {
  it('★ 保存の成否を顔の履歴へ送る (kind=enroll、画面の鍵で)', async () => {
    const s = useFaceRegisterSave()
    await s.save('emp-1', null, { screen: 'manager', scope: 'manager-device' })
    expect(reportFaceEventMock).toHaveBeenLastCalledWith({ kind: 'enroll', result: 'success', employee_id: 'emp-1', screen: 'manager' }, 'manager-device')
    updateEmployeeFaceMock.mockRejectedValueOnce(new Error('HTTP 500'))
    await s.save('emp-2', null, CTX)
    expect(reportFaceEventMock).toHaveBeenLastCalledWith({ kind: 'enroll', result: 'failure', employee_id: 'emp-2', screen: 'kiosk' }, undefined)
    expect(reportFaceEventMock).toHaveBeenCalledTimes(2)
  })

  it('写真を上げ、端末の特徴量とモデルの版を社員に書く', async () => {
    const s = useFaceRegisterSave()
    const p = s.save('emp-1', new Blob(['x']), CTX)
    expect(s.uploading.value).toBe(true)
    await p
    expect(s.uploading.value).toBe(false)
    expect(uploadFacePhotoMock).toHaveBeenCalledWith(expect.any(Blob), 'default')
    expect(updateEmployeeFaceMock).toHaveBeenCalledWith('emp-1', 'https://example.test/face.jpg', [0.5], FACE_MODEL_VERSION, 'default')
    expect(s.uploadError.value).toBeNull()
  })

  it('写真が無ければ上げない。特徴量が端末に無ければ undefined で送る', async () => {
    getFaceDescriptorMock.mockResolvedValue(null)
    const s = useFaceRegisterSave()
    await s.save('emp-1', null, CTX)
    expect(uploadFacePhotoMock).not.toHaveBeenCalled()
    expect(updateEmployeeFaceMock).toHaveBeenCalledWith('emp-1', undefined, undefined, FACE_MODEL_VERSION, 'default')
  })

  it('失敗は投げずに uploadError に出す (Error でなければ既定の文言)。reset で消える', async () => {
    const s = useFaceRegisterSave()
    uploadFacePhotoMock.mockRejectedValueOnce(new Error('HTTP 500'))
    await s.save('emp-1', new Blob(['x']), CTX)
    expect(s.uploadError.value).toBe('HTTP 500')
    expect(s.uploading.value).toBe(false)

    updateEmployeeFaceMock.mockRejectedValueOnce('boom')
    await s.save('emp-1', null, CTX)
    expect(s.uploadError.value).toBe('顔写真アップロードエラー')

    s.reset()
    expect(s.uploadError.value).toBeNull()
  })

  it('★ 画面の鍵 (運行管理者席) で写真も特徴量も送る', async () => {
    const s = useFaceRegisterSave()
    await s.save('emp-1', new Blob(['x']), { screen: 'manager', scope: 'manager-device' })
    expect(uploadFacePhotoMock).toHaveBeenCalledWith(expect.any(Blob), 'manager-device')
    expect(updateEmployeeFaceMock).toHaveBeenCalledWith('emp-1', 'https://example.test/face.jpg', [0.5], FACE_MODEL_VERSION, 'manager-device')
  })

  it('★ retry: 送れなかった中身 (人・写真・画面の鍵) で送り直す。送れた後・reset の後・送信中は何もしない', async () => {
    const s = useFaceRegisterSave()
    const blob = new Blob(['x'])
    // 送るものが無い
    await s.retry()
    expect(uploadFacePhotoMock).not.toHaveBeenCalled()

    uploadFacePhotoMock.mockRejectedValueOnce(new Error('HTTP 401'))
    await s.save('emp-1', blob, { screen: 'manager', scope: 'manager-device' })
    expect(s.uploadError.value).toBe('HTTP 401')

    await s.retry()
    expect(uploadFacePhotoMock).toHaveBeenLastCalledWith(blob, 'manager-device')
    expect(updateEmployeeFaceMock).toHaveBeenCalledWith('emp-1', 'https://example.test/face.jpg', [0.5], FACE_MODEL_VERSION, 'manager-device')
    expect(s.uploadError.value).toBeNull()

    // 送れた後はもう送らない
    await s.retry()
    expect(uploadFacePhotoMock).toHaveBeenCalledTimes(2)

    // reset の後も送らない
    updateEmployeeFaceMock.mockRejectedValueOnce(new Error('HTTP 500'))
    await s.save('emp-2', null, CTX)
    s.reset()
    await s.retry()
    expect(updateEmployeeFaceMock).toHaveBeenCalledTimes(2)

    // 送信中に押されても重ねない
    let release: () => void = () => {}
    updateEmployeeFaceMock.mockRejectedValueOnce(new Error('HTTP 500'))
    await s.save('emp-3', null, CTX)
    updateEmployeeFaceMock.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve({}) }))
    const first = s.retry()
    await s.retry()
    release()
    await first
    expect(updateEmployeeFaceMock).toHaveBeenCalledTimes(4)
  })
})
