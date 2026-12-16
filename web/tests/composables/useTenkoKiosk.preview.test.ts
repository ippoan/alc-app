import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'

const deviceId = ref<string | null>(null)
mockNuxtImport('useAuth', () => () => ({ deviceId }))

// 画面確認はサーバーに 1 本も送らない。呼ばれたら失敗にするため、全部空の mock にして呼ばれていないことを見る
vi.mock('~/utils/api', async () => ({
  ...(await vi.importActual<typeof import('~/utils/api')>('~/utils/api')),
  getPendingSchedules: vi.fn(),
  startTenkoSession: vi.fn(),
  updateMeasurement: vi.fn(),
  submitMedical: vi.fn(),
  submitSelfDeclaration: vi.fn(),
  submitDailyInspection: vi.fn(),
  confirmInstruction: vi.fn(),
  submitReport: vi.fn(),
  cancelTenkoSession: vi.fn(),
  interruptTenkoSession: vi.fn(),
  escalateTenkoSessionToRemote: vi.fn(),
  uploadFacePhoto: vi.fn(),
  getCarryingItems: vi.fn(),
  submitCarryingItemChecks: vi.fn(),
  listTenkoSessions: vi.fn(),
  selfResumeTenkoSession: vi.fn(),
  updateTenkoSessionVehicle: vi.fn(),
  getMeasurements: vi.fn(),
}))

import { useTenkoKiosk } from '~/composables/useTenkoKiosk'
import * as api from '~/utils/api'
import { PREVIEW_EMPLOYEE_NAME } from '~/utils/tenko-preview'

const API_FNS = [
  'getPendingSchedules', 'startTenkoSession', 'updateMeasurement', 'submitMedical', 'submitSelfDeclaration',
  'submitDailyInspection', 'confirmInstruction', 'submitReport', 'cancelTenkoSession', 'interruptTenkoSession',
  'escalateTenkoSessionToRemote', 'uploadFacePhoto', 'getCarryingItems', 'submitCarryingItemChecks',
  'listTenkoSessions', 'selfResumeTenkoSession', 'updateTenkoSessionVehicle', 'getMeasurements',
] as const

function expectNoApiCalls() {
  for (const name of API_FNS) expect(vi.mocked(api[name]), name).not.toHaveBeenCalled()
}

describe('useTenkoKiosk 画面確認 (preview)', () => {
  beforeEach(() => vi.clearAllMocks())

  it('自動点呼 (業務前) は、段の操作だけで最初から完了まで移り、サーバーに送らない', async () => {
    const k = useTenkoKiosk({ preview: true })
    await k.identifyEmployee('x', 'y')
    expect(k.step.value).toBe('schedule_select')
    expect(k.employeeName.value).toBe(PREVIEW_EMPLOYEE_NAME)
    expect(k.selectedSchedule.value?.instruction).toContain('見本')
    await k.selectSchedule(k.pendingSchedules.value[0]!)
    expect(k.step.value).toBe('face_auth')
    await k.onFaceAuthComplete({ verified: true, similarity: 0 })
    expect(k.step.value).toBe('vehicle')
    await k.onVehicleSubmit({ vehicle_number: '1' })
    expect(k.step.value).toBe('medical')
    await k.onMedicalSubmit({})
    expect(k.step.value).toBe('self_declaration')
    await k.onSelfDeclarationSubmit({ illness: false, fatigue: false, sleep_deprivation: false })
    expect(k.step.value).toBe('daily_inspection')
    await k.onDailyInspectionSubmit({} as never)
    expect(k.step.value).toBe('carrying_items')
    expect(k.carryingItems.value.length).toBeGreaterThan(0)
    await k.onCarryingItemsSubmit([])
    expect(k.step.value).toBe('alcohol')
    expect(await k.onAlcoholMeasured('m', {})).toBe(false)
    expect(k.step.value).toBe('instruction')
    await k.onInstructionConfirm()
    expect(k.step.value).toBe('completed')
    expect(k.session.value?.status).toBe('completed')
    expectNoApiCalls()
  })

  it('業務後に切り替えると最初の段へ戻り、運行報告の段を通る', async () => {
    const k = useTenkoKiosk({ preview: true })
    k.previewGoTo('face_auth')
    k.previewSetType('post_operation')
    expect(k.step.value).toBe('nfc')
    expect(k.stepKeys.value).toContain('report')
    k.previewGoTo('report')
    expect(k.session.value?.tenko_type).toBe('post_operation')
    expect(k.session.value?.temperature).toBeNull()
    await k.onReportSubmit({} as never)
    // 業務後はサーバーの順: 運行報告の次が指示確認
    expect(k.step.value).toBe('instruction')
    await k.onInstructionConfirm()
    expect(k.step.value).toBe('completed')
    expectNoApiCalls()
  })

  it('遠隔点呼の完了は判定待ちのセッションで、予定は持たない', async () => {
    const k = useTenkoKiosk({ preview: true, remoteMode: true })
    await k.identifyEmployee('x', 'y')
    expect(k.step.value).toBe('face_auth')
    expect(k.selectedSchedule.value).toBeNull()
    k.previewGoTo('completed')
    expect(k.session.value?.status).toBe('judgment_pending')
    expect(k.session.value?.tenko_method).toBe('遠隔点呼')
    expectNoApiCalls()
  })

  it('中断・中止・最初の段へ戻る・段の一覧に無い段からの次へ', async () => {
    const k = useTenkoKiosk({ preview: true })
    await k.interrupt('r')
    expect(k.step.value).toBe('interrupted')
    await k.cancel('r')
    expect(k.step.value).toBe('cancelled')
    expect(k.session.value?.cancel_reason).toContain('見本')
    // 段の一覧に無い段 (中止) からの次へは完了
    k.previewNext()
    expect(k.step.value).toBe('completed')
    k.previewGoTo('nfc')
    expect(k.step.value).toBe('nfc')
    expect(k.employeeName.value).toBe('')
    expectNoApiCalls()
  })

  it('予定なし・再開・携行品の読み込み・遠隔への切り替えもサーバーに送らない', async () => {
    const k = useTenkoKiosk({ preview: true })
    k.previewGoTo('schedule_select')
    k.proceedWithoutSchedule()
    expect(k.step.value).toBe('face_auth')
    k.previewGoTo('schedule_select')
    await k.resumeSession(k.session.value!)
    expect(k.step.value).toBe('face_auth')
    k.carryingItems.value = []
    await k.loadCarryingItems()
    expect(k.carryingItems.value.length).toBeGreaterThan(0)
    await k.escalateToRemote('血圧計の故障')
    expect(k.isRemote.value).toBe(true)
    expect(k.escalationReason.value).toBe('血圧計の故障')
    k.previewGoTo('interrupted')
    await k.escalateVitalsToRemote()
    expect(k.step.value).not.toBe('interrupted')
    expectNoApiCalls()
  })

  it('画面確認でないときは本物の操作のまま (差し替えない)', async () => {
    vi.mocked(api.getPendingSchedules).mockResolvedValue([])
    const k = useTenkoKiosk()
    await k.identifyEmployee('emp-1', '本物')
    expect(api.getPendingSchedules).toHaveBeenCalled()
  })
})
