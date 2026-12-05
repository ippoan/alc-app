import { describe, it, expect, vi, beforeEach } from 'vitest'
import { defineComponent, ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import AlcoholInspection from '~/components/AlcoholInspection.vue'

// 検知器の点検: 点検用の乗務員 (99999) を引いて (無ければサーバーが作る) 測定を始め、アルコールだけを測って
// 保存する。点呼の記録は作らない (`record_as_tenko` を送らない)。メールはサーバーが保存で送る

const ensureInspectionEmployeeMock = vi.fn()
const startMeasurementMock = vi.fn()
const updateMeasurementMock = vi.fn()
const uploadFacePhotoMock = vi.fn()

vi.mock('~/utils/api', () => ({
  uploadFacePhoto: (b: Blob) => uploadFacePhotoMock(b),
  ensureInspectionEmployee: () => ensureInspectionEmployeeMock(),
  startMeasurement: (id: string) => startMeasurementMock(id),
  updateMeasurement: (id: string, data: Record<string, unknown>) => updateMeasurementMock(id, data),
}))

const syncStep = vi.fn()
const sendResult = vi.fn()
const sendMeasurementId = vi.fn()
mockNuxtImport('useCoreS3Stage', () => () => ({ syncStep, sendResult, sendMeasurementId }))

// 撮影・録画 (通常点呼と同じ部品)。measuring の瞬間の写真があればそれ、無ければ snapshot
const MEASURING_PHOTO = new Blob(['m'], { type: 'image/jpeg' })
const SNAPSHOT_PHOTO = new Blob(['s'], { type: 'image/jpeg' })
const rec = {
  startCamera: vi.fn(async () => true),
  stopCamera: vi.fn(),
  onAlcStateChange: vi.fn(),
  takeMeasuringPhoto: vi.fn((): Blob | null => MEASURING_PHOTO),
  snapshot: vi.fn(async (): Promise<Blob | null> => SNAPSHOT_PHOTO),
  finishRecording: vi.fn(async () => {}),
  uploadRecording: vi.fn(),
  reset: vi.fn(),
}
mockNuxtImport('useBlowVideoRecording', () => () => ({
  videoRef: ref(null),
  isCameraActive: ref(true),
  isRecording: ref(true),
  ...rec,
}))

const AlcMeasurementStub = defineComponent({
  name: 'AlcMeasurement',
  props: { employeeId: { type: String, default: '' } },
  emits: ['result', 'stateChange'],
  template: '<div data-testid="alc-measurement-stub" />',
})

const MEASURED_AT = new Date('2026-12-05T03:00:00Z')
function measured(alcoholValue: number) {
  return { employeeId: 'emp-99999', alcoholValue, resultType: alcoholValue > 0 ? 'over' : 'normal', deviceUseCount: 12, measuredAt: MEASURED_AT }
}

async function mountIt() {
  return mountSuspended(AlcoholInspection, { global: { stubs: { AlcMeasurement: AlcMeasurementStub } } })
}

async function startAndMeasure(alcoholValue: number) {
  const w = await mountIt()
  await w.find('[data-testid="inspection-start"]').trigger('click')
  await flushPromises()
  w.findComponent(AlcMeasurementStub).vm.$emit('result', measured(alcoholValue))
  await flushPromises()
  return w
}

describe('AlcoholInspection', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ensureInspectionEmployeeMock.mockResolvedValue({ id: 'emp-99999', name: '点検用' })
    startMeasurementMock.mockResolvedValue({ id: 'm-1' })
    updateMeasurementMock.mockResolvedValue({})
    uploadFacePhotoMock.mockResolvedValue('https://files.example/face.jpg')
    rec.takeMeasuringPhoto.mockReturnValue(MEASURING_PHOTO)
    rec.snapshot.mockResolvedValue(SNAPSHOT_PHOTO)
  })

  it('最初は説明と「点検を始める」だけ (段は待機として CoreS3 に送る)', async () => {
    const w = await mountIt()
    expect(w.find('[data-testid="inspection-start"]').text()).toBe('点検を始める')
    expect(w.findComponent(AlcMeasurementStub).exists()).toBe(false)
    expect(syncStep).toHaveBeenCalledWith('nfc')
  })

  it('始めると点検用の乗務員の名義で測定を始め、アルコールの測定へ進む', async () => {
    const w = await mountIt()
    await w.find('[data-testid="inspection-start"]').trigger('click')
    await flushPromises()
    expect(ensureInspectionEmployeeMock).toHaveBeenCalledTimes(1)
    expect(startMeasurementMock).toHaveBeenCalledWith('emp-99999')
    expect(sendMeasurementId).toHaveBeenCalledWith('m-1')
    expect(syncStep).toHaveBeenLastCalledWith('measuring')
    expect(w.text()).toContain('点検用')
    expect(w.findComponent(AlcMeasurementStub).props('employeeId')).toBe('emp-99999')
  })

  it('検知した測定は写真を保存して載せ、点呼の記録を作らずに保存する (メールはサーバーが写真を添付して送る)', async () => {
    const w = await startAndMeasure(0.15)
    expect(uploadFacePhotoMock).toHaveBeenCalledWith(MEASURING_PHOTO)
    expect(rec.snapshot).not.toHaveBeenCalled()
    expect(rec.finishRecording).toHaveBeenCalledWith('emp-99999', 'm-1')
    expect(updateMeasurementMock).toHaveBeenCalledWith('m-1', {
      status: 'completed',
      alcohol_value: 0.15,
      result_type: 'over',
      device_use_count: 12,
      measured_at: MEASURED_AT.toISOString(),
      face_photo_url: 'https://files.example/face.jpg',
    })
    expect(rec.uploadRecording).toHaveBeenCalledWith('m-1')
    expect(w.find('[data-testid="inspection-photo-saved"]').exists()).toBe(true)
    expect(w.text()).toContain('0.15 mg/L')
    expect(w.find('[data-testid="inspection-detected"]').exists()).toBe(true)
    expect(sendResult).toHaveBeenCalledTimes(1)
  })

  it('測定中に撮れていなければ結果の時点で撮る。どちらも撮れなければ写真なしで保存する', async () => {
    rec.takeMeasuringPhoto.mockReturnValue(null)
    await startAndMeasure(0.1)
    expect(uploadFacePhotoMock).toHaveBeenCalledWith(SNAPSHOT_PHOTO)

    vi.clearAllMocks()
    rec.takeMeasuringPhoto.mockReturnValue(null)
    rec.snapshot.mockRejectedValue(new Error('no camera'))
    updateMeasurementMock.mockResolvedValue({})
    const w = await startAndMeasure(0.1)
    expect(uploadFacePhotoMock).not.toHaveBeenCalled()
    expect(updateMeasurementMock.mock.calls[0]![1].face_photo_url).toBeUndefined()
    expect(w.find('[data-testid="inspection-photo-saved"]').exists()).toBe(false)
    expect(w.find('[data-testid="inspection-photo-failed"]').exists()).toBe(false)
  })

  it('写真を上げられなくても測定は保存し、写真が保存できなかったと出す', async () => {
    uploadFacePhotoMock.mockRejectedValue(new Error('upload'))
    const w = await startAndMeasure(0.1)
    expect(updateMeasurementMock.mock.calls[0]![1].face_photo_url).toBeUndefined()
    expect(w.find('[data-testid="inspection-photo-failed"]').exists()).toBe(true)
    expect(w.find('[data-testid="inspection-detected"]').exists()).toBe(true)
  })

  it('測定の段でだけカメラを起こし、段の変わり目を録画に渡す', async () => {
    const w = await mountIt()
    expect(rec.startCamera).not.toHaveBeenCalled()
    await w.find('[data-testid="inspection-start"]').trigger('click')
    await flushPromises()
    expect(rec.startCamera).toHaveBeenCalledTimes(1)
    w.findComponent(AlcMeasurementStub).vm.$emit('stateChange', 'measuring')
    expect(rec.onAlcStateChange).toHaveBeenCalledWith('measuring')
    await w.find('[data-testid="inspection-cancel"]').trigger('click')
    expect(rec.stopCamera).toHaveBeenCalled()
    expect(rec.reset).toHaveBeenCalled()
  })

  it('検知しなかったらやり直しを促す', async () => {
    const w = await startAndMeasure(0)
    expect(w.find('[data-testid="inspection-not-detected"]').exists()).toBe(true)
    expect(w.find('[data-testid="inspection-detected"]').exists()).toBe(false)
  })

  it('保存に失敗したらメールは送られていないと出す', async () => {
    updateMeasurementMock.mockRejectedValue(new Error('boom'))
    const w = await startAndMeasure(0.2)
    expect(w.find('[data-testid="inspection-save-error"]').text()).toContain('メールは送られていません')
    expect(rec.uploadRecording).not.toHaveBeenCalled()
    expect(w.find('[data-testid="inspection-detected"]').exists()).toBe(false)
  })

  it('「もう一度点検する」で最初に戻る', async () => {
    const w = await startAndMeasure(0.2)
    await w.find('[data-testid="inspection-again"]').trigger('click')
    expect(w.find('[data-testid="inspection-start"]').exists()).toBe(true)
    expect(w.findComponent(AlcMeasurementStub).exists()).toBe(false)
  })

  it('測定中のキャンセルで最初に戻る', async () => {
    const w = await mountIt()
    await w.find('[data-testid="inspection-start"]').trigger('click')
    await flushPromises()
    await w.find('[data-testid="inspection-cancel"]').trigger('click')
    expect(w.find('[data-testid="inspection-start"]').exists()).toBe(true)
  })

  it('乗務員を引けない・測定を始められないときは案内を出して最初の画面に留まる', async () => {
    ensureInspectionEmployeeMock.mockRejectedValueOnce(new Error('403'))
    const w = await mountIt()
    await w.find('[data-testid="inspection-start"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="inspection-start-error"]').text()).toContain('点検を始められませんでした')
    expect(startMeasurementMock).not.toHaveBeenCalled()

    startMeasurementMock.mockRejectedValueOnce(new Error('500'))
    await w.find('[data-testid="inspection-start"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="inspection-start-error"]').exists()).toBe(true)
    expect(w.findComponent(AlcMeasurementStub).exists()).toBe(false)
  })
})
