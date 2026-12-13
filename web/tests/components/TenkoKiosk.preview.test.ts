import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import TenkoKiosk from '~/components/TenkoKiosk.vue'

// 画面確認 (previewMode) は**実際の点呼を作らない**: サーバー・機器・カメラ・通話のどれにも触れないことを見る。
// 段の状態は本物の useTenkoKiosk (preview) が持つ

const api = vi.hoisted(() => ({
  startMeasurement: vi.fn(),
  updateMeasurement: vi.fn(),
  getTenkoSession: vi.fn(),
  cancelTenkoSession: vi.fn(),
  getEmployeeByNfcId: vi.fn(),
  getEmployeeByCode: vi.fn(),
  getPendingSchedules: vi.fn(),
  startTenkoSession: vi.fn(),
  submitMedical: vi.fn(),
  getCarryingItems: vi.fn(),
}))
vi.mock('~/utils/api', async importOriginal => ({
  ...(await importOriginal<typeof import('~/utils/api')>()),
  ...api,
}))

const failureReport = vi.hoisted(() => ({ reportFailure: vi.fn(), reportApiFailure: vi.fn() }))
vi.mock('~/utils/equipment-failure-report', async importOriginal => ({
  ...(await importOriginal<typeof import('~/utils/equipment-failure-report')>()),
  ...failureReport,
}))

const webRtc = { connect: vi.fn(async () => {}), disconnect: vi.fn(), startStreaming: vi.fn(async () => {}) }
mockNuxtImport('useWebRtc', () => () => ({
  isConnected: ref(false),
  isPeerConnected: ref(false),
  remoteStream: ref(null),
  error: ref(null),
  ...webRtc,
}))

const cameraStart = vi.fn(async () => {})
mockNuxtImport('useCamera', () => () => ({
  stream: ref(null),
  videoRef: ref(null),
  isActive: ref(false),
  start: cameraStart,
  stop: vi.fn(),
  takeSnapshotAsync: vi.fn(),
}))

const blow = {
  retryPendingUploads: vi.fn(async () => {}),
  startCamera: vi.fn(async () => true),
  finishRecording: vi.fn(async () => {}),
  uploadRecording: vi.fn(),
}
mockNuxtImport('useBlowVideoRecording', () => () => ({
  videoRef: ref(null),
  isCameraActive: ref(false),
  isRecording: ref(false),
  uploadStatus: ref(null),
  onAlcStateChange: vi.fn(),
  reset: vi.fn(),
  ...blow,
}))

const stage = { syncStep: vi.fn(), sendResult: vi.fn(), sendMeasurementId: vi.fn() }
mockNuxtImport('useCoreS3Stage', () => () => stage)

const otaConnect = vi.fn(async () => {})
mockNuxtImport('useTimecardWatch', () => () => ({ connect: otaConnect, disconnect: vi.fn() }))

const vein = {
  busy: ref(false),
  again: ref(false),
  error: ref<string | null>(null),
  reRegister: ref<string | null>(null),
  identify: vi.fn(async () => {}),
  prewrite: vi.fn(),
  sync: vi.fn(async () => {}),
}
mockNuxtImport('useVeinEmployeeIdentify', () => () => vein)

mockNuxtImport('useFaceSync', () => () => ({ isSyncing: ref(false), sync: vi.fn(async () => {}) }))
mockNuxtImport('useDemoMode', () => () => ({ isDemoMode: ref(false) }))
mockNuxtImport('useBleGateway', () => () => ({
  latestTemperature: ref(null),
  latestBloodPressure: ref(null),
  error: ref(null),
}))
mockNuxtImport('useBpUiEnabled', () => () => ({ bpUiState: ref('unused'), showBpUi: ref(true) }))

async function mountPreview(remoteMode = false) {
  return await mountSuspended(TenkoKiosk, { shallow: true, props: { previewMode: true, remoteMode } })
}

function expectUntouched() {
  for (const [name, fn] of Object.entries(api)) expect(fn, name).not.toHaveBeenCalled()
  expect(webRtc.connect).not.toHaveBeenCalled()
  expect(cameraStart).not.toHaveBeenCalled()
  expect(blow.retryPendingUploads).not.toHaveBeenCalled()
  expect(blow.startCamera).not.toHaveBeenCalled()
  expect(stage.syncStep).not.toHaveBeenCalled()
  expect(otaConnect).not.toHaveBeenCalled()
  expect(vein.identify).not.toHaveBeenCalled()
  expect(vein.prewrite).not.toHaveBeenCalled()
  expect(vein.sync).not.toHaveBeenCalled()
}

describe('TenkoKiosk 画面確認 (previewMode)', () => {
  beforeEach(() => vi.clearAllMocks())

  it('操作帯は右端に重なり、たたむと小さなボタンだけ残って、押すと戻る', async () => {
    const w = await mountPreview()
    expect(w.find('[data-testid="preview-bar"]').classes()).toEqual(expect.arrayContaining(['fixed', 'right-0']))
    await w.find('[data-testid="preview-fold"]').trigger('click')
    expect(w.find('[data-testid="preview-bar"]').exists()).toBe(false)
    await w.find('[data-testid="preview-unfold"]').trigger('click')
    expect(w.find('[data-testid="preview-bar"]').exists()).toBe(true)
    expect(w.find('[data-testid="preview-unfold"]').exists()).toBe(false)
  })

  it('操作帯で全部の段・中断・中止へ移れて、どこにも触れない', async () => {
    const w = await mountPreview()
    expect(w.find('[data-testid="preview-bar"]').text()).toContain('点呼は記録されません')
    const keys = ['schedule_select', 'face_auth', 'vehicle', 'medical', 'self_declaration', 'daily_inspection',
      'carrying_items', 'alcohol', 'instruction', 'completed', 'interrupted', 'cancelled', 'nfc']
    for (const key of keys) {
      await w.find(`[data-testid="preview-step-${key}"]`).trigger('click')
      await flushPromises()
      expect(w.find(`[data-testid="preview-step-${key}"]`).classes()).toContain('bg-amber-600')
    }
    // 本人確認の段は Vein Station が無くても止めずに案内とボタンを出す
    await w.find('[data-testid="preview-step-face_auth"]').trigger('click')
    expect(w.find('[data-testid="vein-missing"]').exists()).toBe(false)
    await w.find('[data-testid="vein-identify"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="preview-step-vehicle"]').classes()).toContain('bg-amber-600')
    // 次へ
    await w.find('[data-testid="preview-next"]').trigger('click')
    expect(w.find('[data-testid="preview-step-medical"]').classes()).toContain('bg-amber-600')
    expectUntouched()
  })

  it('自動点呼の NFC・予定選択の段では種別の札を出さない (予定を選ぶまで決まらない本物に揃える)', async () => {
    const w = await mountPreview()
    expect(w.find('[data-testid="tenko-type-badge"]').exists()).toBe(false)
    await w.find('[data-testid="preview-step-schedule_select"]').trigger('click')
    expect(w.find('[data-testid="tenko-type-badge"]').exists()).toBe(false)
    await w.find('[data-testid="preview-step-face_auth"]').trigger('click')
    expect(w.find('[data-testid="tenko-type-badge"]').text()).toContain('業務前')
  })

  it('▲▼ で操作帯の項目を 1 つずつ移る (段の中の見本の表示も含む。端では止まる)', async () => {
    const w = await mountPreview()
    const on = (id: string) => w.find(`[data-testid="${id}"]`).classes().includes('bg-amber-600')
    await w.find('[data-testid="preview-up"]').trigger('click')
    expect(on('preview-step-nfc')).toBe(true)
    await w.find('[data-testid="preview-down"]').trigger('click')
    expect(on('preview-nfc-read-valid')).toBe(true)
    await w.find('[data-testid="preview-up"]').trigger('click')
    expect(on('preview-step-nfc')).toBe(true)
    await w.find('[data-testid="preview-step-face_auth"]').trigger('click')
    await w.find('[data-testid="preview-down"]').trigger('click')
    expect(on('preview-vein-waiting')).toBe(true)
    await w.find('[data-testid="preview-step-cancelled"]').trigger('click')
    await w.find('[data-testid="preview-down"]').trigger('click')
    expect(on('preview-step-cancelled')).toBe(true)
    expectUntouched()
  })

  it('キーボードの ↓↑ でも移り、入力欄の中と他のキーでは移らない', async () => {
    const w = await mountPreview()
    const on = (id: string) => w.find(`[data-testid="${id}"]`).classes().includes('bg-amber-600')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }))
    await flushPromises()
    expect(on('preview-nfc-read-valid')).toBe(true)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    await flushPromises()
    expect(on('preview-nfc-read-valid')).toBe(true)
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
    await flushPromises()
    expect(on('preview-nfc-read-valid')).toBe(true)
    input.remove()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }))
    await flushPromises()
    expect(on('preview-step-nfc')).toBe(true)
    w.unmount()
  })

  it('業務後に切り替えると運行報告の段が出る', async () => {
    const w = await mountPreview()
    expect(w.find('[data-testid="preview-step-report"]').exists()).toBe(false)
    await w.find('[data-testid="preview-type-post_operation"]').trigger('click')
    expect(w.find('[data-testid="preview-step-report"]').exists()).toBe(true)
    expect(w.find('[data-testid="preview-type-post_operation"]').classes()).toContain('bg-amber-600')
    await w.find('[data-testid="preview-type-pre_operation"]').trigger('click')
    expect(w.find('[data-testid="preview-step-report"]').exists()).toBe(false)
  })

  it('NFC の読み取り・社員番号の入力は照会せずに次の段へ', async () => {
    const w = await mountPreview()
    w.findComponent({ name: 'NfcStatus' }).vm.$emit('read', 'nfc-1')
    await flushPromises()
    expect(w.find('[data-testid="preview-step-schedule_select"]').classes()).toContain('bg-amber-600')

    await w.find('[data-testid="preview-step-nfc"]').trigger('click')
    const manual = w.findAll('button').find(b => b.text() === '手動でIDを入力する')!
    await manual.trigger('click')
    await w.find('input[type="text"]').setValue('001')
    await w.findAll('button').find(b => b.text() === '次へ')!.trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="preview-step-schedule_select"]').classes()).toContain('bg-amber-600')
    expectUntouched()
  })

  it('アルコールの段は測定器を使わず (デモ表示)、結果で次の段へ。測定の記録は作らない', async () => {
    const w = await mountPreview()
    await w.find('[data-testid="preview-step-alcohol"]').trigger('click')
    await flushPromises()
    const alc = w.findComponent({ name: 'AlcMeasurement' })
    expect(alc.props('demoMode')).toBe(true)
    alc.vm.$emit('result', { alcoholValue: 0, resultType: 'normal', measuredAt: new Date() })
    await flushPromises()
    expect(w.find('[data-testid="preview-step-instruction"]').classes()).toContain('bg-amber-600')
    expect(stage.sendResult).not.toHaveBeenCalled()
    expect(blow.finishRecording).not.toHaveBeenCalled()
    expectUntouched()
  })

  it('遠隔点呼の判定待ちは通話をつながず、「点呼をやめる」は最初の画面へ戻るだけ', async () => {
    const w = await mountPreview(true)
    await w.find('[data-testid="preview-step-completed"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="calling-manager"]').exists()).toBe(true)
    await w.find('[data-testid="cancel-no-manager"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="preview-step-nfc"]').classes()).toContain('bg-amber-600')
    expectUntouched()
  })

  it('「最初からやり直す」は取消を送らずに最初の画面へ戻るだけ', async () => {
    const w = await mountPreview()
    await w.find('[data-testid="preview-step-alcohol"]').trigger('click')
    await flushPromises()
    await w.find('[data-testid="restart-tenko"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="preview-step-nfc"]').classes()).toContain('bg-amber-600')
    expectUntouched()
  })

  it('NFC を読んだ直後の表示 (読取後・期限間近・期限切れ) を NFC の段に出し、段を移ると外れる', async () => {
    const w = await mountPreview()
    const nfc = () => w.findComponent({ name: 'NfcStatus' })
    expect(nfc().props('previewRead')).toBeNull()
    for (const key of ['valid', 'expiring_soon', 'expired']) {
      await w.find(`[data-testid="preview-nfc-read-${key}"]`).trigger('click')
      expect(nfc().props('previewRead')).toBe(key)
      expect(w.find(`[data-testid="preview-nfc-read-${key}"]`).classes()).toContain('bg-amber-600')
      expect(w.find('[data-testid="preview-step-nfc"]').classes()).not.toContain('bg-amber-600')
    }
    // NFC の段のボタンで読む前の表示に戻る
    await w.find('[data-testid="preview-step-nfc"]').trigger('click')
    expect(nfc().props('previewRead')).toBeNull()
    // 読んだ直後の表示から「次へ」で段を移ると外れる
    await w.find('[data-testid="preview-nfc-read-valid"]').trigger('click')
    await w.find('[data-testid="preview-next"]').trigger('click')
    await flushPromises()
    await w.find('[data-testid="preview-step-nfc"]').trigger('click')
    expect(nfc().props('previewRead')).toBeNull()
    expectUntouched()
  })

  it('本人確認の段の表示 7 種を別の段からでも出せて、段を移ると外れる', async () => {
    const w = await mountPreview()
    const btn = () => w.find('[data-testid="vein-identify"]')
    const show = async (key: string) => {
      await w.find(`[data-testid="preview-step-vehicle"]`).trigger('click')
      await w.find(`[data-testid="preview-vein-${key}"]`).trigger('click')
      expect(w.find(`[data-testid="preview-vein-${key}"]`).classes()).toContain('bg-amber-600')
      expect(w.find('[data-testid="preview-step-face_auth"]').classes()).not.toContain('bg-amber-600')
    }
    await show('waiting')
    expect(btn().text()).toBe('指を置いてください…')
    expect(btn().attributes('disabled')).toBeDefined()
    await show('again')
    expect(btn().text()).toBe('もう一度置いてください…')
    await show('no_match')
    expect(w.find('[data-testid="vein-error"]').text()).toContain('一致する乗務員が見つかりません')
    await show('other_person')
    expect(w.find('[data-testid="vein-error"]').text()).toContain('見本 太郎さんの指静脈と一致しません')
    await show('no_record')
    expect(w.find('[data-testid="vein-error"]').text()).toContain('承認済みの指静脈の記録がありません')
    await show('missing')
    expect(w.find('[data-testid="vein-missing"]').text()).toContain('Vein Station')
    await show('camera')
    expect(w.find('[data-testid="identity-face-error"]').text()).toContain('カメラで顔を撮れなかった')
    // 本人確認のボタンで元の表示に戻る
    await w.find('[data-testid="preview-step-face_auth"]').trigger('click')
    expect(btn().text()).toBe('指静脈で本人確認')
    expect(w.find('[data-testid="vein-error"]').exists()).toBe(false)
    expect(w.find('[data-testid="identity-face-error"]').exists()).toBe(false)
    // 表示を出したまま次へで段を移ると外れる
    await show('no_match')
    await w.find('[data-testid="preview-next"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="preview-vein-no_match"]').classes()).not.toContain('bg-amber-600')
    expectUntouched()
  })

  it('アルコール測定の段の表示 4 種 (機体につないだ測定の見た目) を出せて、段を移ると外れる', async () => {
    const w = await mountPreview()
    const alc = () => w.findComponent({ name: 'AlcMeasurement' })
    const on = (id: string) => w.find(`[data-testid="${id}"]`).classes().includes('bg-amber-600')
    await w.find('[data-testid="preview-step-alcohol"]').trigger('click')
    expect(alc().props('previewHubStage')).toBeUndefined()
    await w.find('[data-testid="preview-alc-guide"]').trigger('click')
    expect(alc().props('previewHubStage')).toBeNull()
    expect(on('preview-alc-guide')).toBe(true)
    expect(on('preview-step-alcohol')).toBe(false)
    for (const key of ['warming_up', 'blow_waiting', 'measuring']) {
      await w.find(`[data-testid="preview-alc-${key}"]`).trigger('click')
      expect(alc().props('previewHubStage')).toBe(key)
    }
    // ▲▼ でも段の中の表示を移る
    await w.find('[data-testid="preview-up"]').trigger('click')
    expect(on('preview-alc-blow_waiting')).toBe(true)
    // 段を移ると外れる
    await w.find('[data-testid="preview-next"]').trigger('click')
    await flushPromises()
    expect(on('preview-alc-blow_waiting')).toBe(false)
    await w.find('[data-testid="preview-alc-measuring"]').trigger('click')
    await w.find('[data-testid="preview-step-nfc"]').trigger('click')
    expect(on('preview-alc-measuring')).toBe(false)
    expectUntouched()
  })

  it('PC の幅 (1200px 以上) で開くと最初から 2 列', async () => {
    const before = window.innerWidth
    window.innerWidth = 1600
    try {
      const w = await mountPreview()
      expect(w.find('div').classes()).toContain('max-w-[66.667%]')
    }
    finally {
      window.innerWidth = before
    }
  })

  it('「2 列」で横画面と同じ 2 列の並びに切り替わり、もう一度押すと戻る', async () => {
    const w = await mountPreview()
    const root = () => w.find('div').classes()
    expect(root()).toContain('flex-col')
    await w.find('[data-testid="preview-step-vehicle"]').trigger('click')
    const arrows = () => w.find('[data-testid="step-indicator"]').findAll('svg path[d="M9 5l7 7-7 7"]').length
    expect(arrows()).toBeGreaterThan(0)
    await w.find('[data-testid="preview-two-column"]').trigger('click')
    expect(root()).toContain('max-w-[66.667%]')
    // 段の並びは縦 1 列、矢印は出さない
    expect(w.find('[data-testid="step-indicator"]').classes()).toContain('flex-col')
    expect(arrows()).toBe(0)
    expect(w.find('[data-testid="preview-two-column"]').classes()).toContain('bg-amber-600')
    await w.find('[data-testid="preview-two-column"]').trigger('click')
    expect(root()).toContain('flex-col')
  })

  it('体温・血圧の段は機器につながず見本の値を出し、次へで自己申告へ', async () => {
    const w = await mountPreview()
    await w.find('[data-testid="preview-step-medical"]').trigger('click')
    expect(w.find('[data-testid="preview-medical"]').text()).toContain('36.5')
    expect(w.findComponent({ name: 'BleStatus' }).exists()).toBe(false)
    await w.find('[data-testid="preview-medical-next"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="preview-step-self_declaration"]').classes()).toContain('bg-amber-600')
    expectUntouched()
  })

  it('体温・血圧の段で遠隔点呼に切り替えても通話はつながない', async () => {
    const w = await mountPreview()
    await w.find('[data-testid="preview-step-medical"]').trigger('click')
    await w.findAll('button').find(b => b.text() === '遠隔点呼に切り替える')!.trigger('click')
    await w.findAll('button').find(b => b.text() === '血圧計の故障')!.trigger('click')
    await flushPromises()
    // 見出しが遠隔点呼に変わる (切り替えの帯は ClientOnly の中なので shallow では出ない)
    expect(w.find('h1').text()).toBe('遠隔点呼')
    expectUntouched()
  })
})
