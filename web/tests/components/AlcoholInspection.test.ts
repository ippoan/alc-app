import { describe, it, expect, vi, beforeEach } from 'vitest'
import { defineComponent } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import AlcoholInspection from '~/components/AlcoholInspection.vue'

// 検知器の点検: 点検用の乗務員 (99999) を引いて (無ければサーバーが作る) 測定を始め、アルコールだけを測って
// 保存する。点呼の記録は作らない (`record_as_tenko` を送らない)。メールはサーバーが保存で送る

const ensureInspectionEmployeeMock = vi.fn()
const startMeasurementMock = vi.fn()
const updateMeasurementMock = vi.fn()

vi.mock('~/utils/api', () => ({
  ensureInspectionEmployee: () => ensureInspectionEmployeeMock(),
  startMeasurement: (id: string) => startMeasurementMock(id),
  updateMeasurement: (id: string, data: Record<string, unknown>) => updateMeasurementMock(id, data),
}))

const syncStep = vi.fn()
const sendResult = vi.fn()
const sendMeasurementId = vi.fn()
mockNuxtImport('useCoreS3Stage', () => () => ({ syncStep, sendResult, sendMeasurementId }))

const AlcMeasurementStub = defineComponent({
  name: 'AlcMeasurement',
  props: { employeeId: { type: String, default: '' } },
  emits: ['result'],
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

  it('検知した測定は点呼の記録を作らずに保存し、メールが届くと出す', async () => {
    const w = await startAndMeasure(0.15)
    expect(updateMeasurementMock).toHaveBeenCalledWith('m-1', {
      status: 'completed',
      alcohol_value: 0.15,
      result_type: 'over',
      device_use_count: 12,
      measured_at: MEASURED_AT.toISOString(),
    })
    expect(w.text()).toContain('0.15 mg/L')
    expect(w.find('[data-testid="inspection-detected"]').exists()).toBe(true)
    expect(sendResult).toHaveBeenCalledTimes(1)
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
