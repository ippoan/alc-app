import type { BpUiState } from '~/composables/useBloodPressureSetting'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, computed, watchEffect } from 'vue'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import BloodPressureMeasurement from '~/components/BloodPressureMeasurement.vue'
import { readReloadContext, resetReloadContext, useKioskScreen } from '~/composables/useKioskScreen'

// 血圧だけを測る端末の画面 (Refs ippoan/alc-app-s3#135)。
// 人を決める (免許証・社員証・携帯・社員番号) → 顔で確かめる → 血圧を測る → 完了 だけを行い、**点呼の記録は作らない**。
// 本人確認は顔認証だけ (指静脈は使わない)。カードなどは人を選ぶだけで、顔が一致しなければ測らない。
// 従業員はすべて合成値 (実在の乗務員名・カード番号は書かない)

// vi.mock はファイル先頭へ巻き上がるので、factory から触る mock は vi.hoisted で作る。
// 他の export (useAuth が使う rePairDevice 等) は本物のまま残す
const { startMeasurementMock, updateMeasurementMock, saveMeasurementMock, startTenkoSessionMock, getEmployeeByNfcIdMock, getEmployeeByCodeMock, lookupEmployeeByCardMock, getBpCountMock, getEmployeeByIdMock }
  = vi.hoisted(() => ({
    getBpCountMock: vi.fn(),
    getEmployeeByNfcIdMock: vi.fn(),
    getEmployeeByCodeMock: vi.fn(),
    getEmployeeByIdMock: vi.fn(),
    lookupEmployeeByCardMock: vi.fn(),
    startMeasurementMock: vi.fn(),
    updateMeasurementMock: vi.fn(),
    saveMeasurementMock: vi.fn(),
    startTenkoSessionMock: vi.fn(),
  }))

vi.mock('~/utils/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/api')>()),
  startMeasurement: startMeasurementMock,
  updateMeasurement: updateMeasurementMock,
  saveMeasurement: saveMeasurementMock,
  startTenkoSession: startTenkoSessionMock,
  getEmployeeByNfcId: getEmployeeByNfcIdMock,
  getEmployeeByCode: getEmployeeByCodeMock,
  getEmployeeById: getEmployeeByIdMock,
  lookupEmployeeByCard: lookupEmployeeByCardMock,
  getBpCount: getBpCountMock,
}))

// 顔が一致した直後の血圧の回数の問い合わせ (Refs ippoan/alc-app#676)。既定はまだ測れる (0 回)
const BP_COUNT_OPEN = { count: 0, limit: 2, validity_minutes: 30, reached: false }
beforeEach(() => {
  getBpCountMock.mockReset()
  getBpCountMock.mockResolvedValue(BP_COUNT_OPEN)
})

// USB の機体 (Vein Base) の行の受け口。画面が登録した cb を控え、行はテストが流す
type HubEventHandler = (name: string, args: string[], source: string) => void
let hubCardHandler: HubEventHandler | null = null
const hubOffMock = vi.fn()
mockNuxtImport('useUsbHub', () => () => ({
  nfc: { onEvent: (cb: HubEventHandler) => { hubCardHandler = cb; return hubOffMock } },
}))

// 「この端末で血圧を使うか」の判定は **`useBpUiEnabled` の 1 か所** (Refs ippoan/alc-app#353)。
// 生の `bpEnabled` (= サーバの `devices.bp_enabled`) は、`devices` に行を持たない
// 測定台では**永久に false** なので、画面はこちらを見る
const bpUiState = ref<BpUiState>('show')
mockNuxtImport('useBpUiEnabled', () => () => ({
  bpUiState,
  showBpUi: computed(() => bpUiState.value === 'show'),
}))

const latestBloodPressure = ref<{ systolic: number, diastolic: number, pulse?: number, measuredAt: Date, takenAt?: Date } | null>(null)
const clearReadings = vi.fn(() => { latestBloodPressure.value = null })
mockNuxtImport('useBleGateway', () => () => ({ latestBloodPressure, clearReadings }))

// USB の端末。つながっているときだけ、最初の段に血圧計の設定の入口を出す
const stationIsConnected = ref(false)
const stationConnect = vi.fn(async () => true)
mockNuxtImport('useVeinSerial', () => () => ({ isConnected: stationIsConnected, connect: stationConnect, restart: vi.fn() }))

// かざした携帯の検算と、一緒に読めたカードの扱いは useSeatCardRead.test.ts。ここは渡した受け口だけを使う
interface TouchOptions { key: string, active: () => boolean, onPhone: (id: string | null) => void, onCard: (id: string) => void }
const touch = vi.hoisted(() => ({ opts: null as unknown, answer: vi.fn() }))
const touchOpts = () => touch.opts as TouchOptions
mockNuxtImport('usePhoneTouch', () => (opts: TouchOptions) => {
  touch.opts = opts
  return { answer: touch.answer, card: (id: string | null) => { if (id) opts.onCard(id) } }
})

// 血圧を待っている間の BLE の見張り。止まりの警告と再起動のボタンを出すかだけを差し替える
const bleWatchState = ref<'ok' | 'stuck' | 'no-reply'>('ok')
// 見張りを動かす条件 (血圧を待つ段) は、渡された ref を読んで控える
const bleWatchActive = ref<boolean | null>(null)
mockNuxtImport('useBleWatch', () => (_serial: unknown, active: { value: boolean }) => {
  watchEffect(() => { bleWatchActive.value = active.value })
  return { state: bleWatchState, stuckStage: ref(null) }
})
const restartMock = vi.hoisted(() => vi.fn())
vi.mock('~/utils/vein-restart', () => ({ restartVeinAndReload: restartMock }))

const NfcStatusStub = { name: 'NfcStatus', template: '<div class="nfc-stub" />', emits: ['read'] }
const FaceStub = { name: 'FaceIdentityOption', template: '<div class="face-stub" />', props: { employee: Object, auto: Boolean, logContext: Object }, emits: ['verified', 'active', 'back'] }
const BleStatusStub = { name: 'BleStatus', template: '<div class="ble-stub" />', emits: ['next', 'skip'] }
const BpBluetoothSettingsStub = { name: 'BpBluetoothSettings', template: '<div class="bp-ble-stub" />', emits: ['close'] }
const ThermoTestStub = { name: 'ThermoTest', template: '<div class="thermo-test-stub" />', emits: ['close'] }

function mountBp() {
  return mountSuspended(BloodPressureMeasurement, {
    shallow: true,
    global: { stubs: { NfcStatus: NfcStatusStub, FaceIdentityOption: FaceStub, BleStatus: BleStatusStub, BpBluetoothSettings: BpBluetoothSettingsStub, ThermoTest: ThermoTestStub, EmployeeCodeKeypad: false } },
  })
}

/** 非同期の乗務員解決・保存を流し切る */
async function flush(wrapper: Awaited<ReturnType<typeof mountBp>>) {
  await new Promise(resolve => setTimeout(resolve, 0))
  await wrapper.vm.$nextTick()
  await new Promise(resolve => setTimeout(resolve, 0))
  await wrapper.vm.$nextTick()
}

const HANAKO = { id: 'emp-1', name: 'テスト花子', face_approval_status: 'approved' }
const TARO = { id: 'emp-2', name: 'テスト太郎', face_approval_status: 'approved' }

/** 端末がつながった測定台。カードは既定で乗務員 emp-1 */
function arrange() {
  resetReloadContext()
  stationIsConnected.value = true
  bpUiState.value = 'show'
  latestBloodPressure.value = null
  touch.answer.mockReset()
  hubOffMock.mockClear()
  getEmployeeByNfcIdMock.mockReset().mockResolvedValue(HANAKO)
  getEmployeeByCodeMock.mockReset().mockResolvedValue(HANAKO)
  getEmployeeByIdMock.mockReset().mockResolvedValue(TARO)
  lookupEmployeeByCardMock.mockReset().mockResolvedValue(TARO)
  startMeasurementMock.mockReset().mockResolvedValue({ id: 'meas-test-1' })
  updateMeasurementMock.mockReset().mockResolvedValue({ id: 'meas-test-1' })
  saveMeasurementMock.mockClear()
  startTenkoSessionMock.mockClear()
}

type Wrapper = Awaited<ReturnType<typeof mountBp>>
const face = (w: Wrapper) => w.findComponent(FaceStub)

/** カードをかざす (人が決まるところまで) */
async function pick(wrapper: Wrapper) {
  await wrapper.findComponent(NfcStatusStub).vm.$emit('read', 'nfc-test-1')
  await flush(wrapper)
}

/** 顔が一致した */
async function verifyFace(wrapper: Wrapper) {
  face(wrapper).vm.$emit('verified', { verified: true, similarity: 0.9, method: 'face' }, face(wrapper).props('employee'))
  await flush(wrapper)
}

/** カードをかざし、顔で確かめて、測定へ進むまで流す */
async function enter(wrapper: Wrapper) {
  await pick(wrapper)
  await verifyFace(wrapper)
}

describe('BloodPressureMeasurement (Refs ippoan/alc-app-s3#135)', () => {
  beforeEach(arrange)

  it('★ カードをかざす → 顔で確かめる → 血圧 の順に進む。顔が一致するまで測定へは進まない', async () => {
    const wrapper = await mountBp()
    expect(stationConnect).toHaveBeenCalled()
    expect(wrapper.findComponent(NfcStatusStub).exists()).toBe(true)
    expect(face(wrapper).exists()).toBe(false)

    await pick(wrapper)
    expect(getEmployeeByNfcIdMock).toHaveBeenCalledWith('nfc-test-1')
    expect(wrapper.find('[data-testid="bp-expected"]').text()).toContain('テスト花子さん')
    // 顔認証はボタンを押させずに始める。結果は測定台の鍵で送る
    expect(face(wrapper).props()).toMatchObject({ employee: HANAKO, auto: true, logContext: { screen: 'bp', scope: 'bp-station' } })
    expect(wrapper.findComponent(BleStatusStub).exists()).toBe(false)
    // 決まった人がいる間は、ほかの入口を出さない
    expect(wrapper.findComponent(NfcStatusStub).exists()).toBe(false)
    expect(bleWatchActive.value).toBe(false)

    await verifyFace(wrapper)
    expect(wrapper.find('[data-testid="bp-entry"]').exists()).toBe(false)
    expect(wrapper.findComponent(BleStatusStub).exists()).toBe(true)
    expect(wrapper.text()).toContain('テスト花子')
    // BLE の見張りは血圧を待つ段のあいだだけ
    expect(bleWatchActive.value).toBe(true)
    wrapper.unmount()
  })

  it('★ 指静脈の部品・照合が残っていない (指静脈の無い端末でも同じ手順)', async () => {
    const src = readFileSync(resolve(import.meta.dirname!, '../../app/components/BloodPressureMeasurement.vue'), 'utf-8')
    expect(src).not.toMatch(/useVeinEmployeeIdentify|<Vein[A-Z]/)
    const wrapper = await mountBp()
    expect(wrapper.text()).not.toMatch(/指を置|指静脈/)
    wrapper.unmount()
  })

  it('血圧が来る前に「次へ」が押されたら、進めずに測るよう促す。次の人へ戻すと消える', async () => {
    const wrapper = await mountBp()
    await enter(wrapper)
    await wrapper.findComponent(BleStatusStub).vm.$emit('next')
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('血圧がまだ測れていません。血圧計で測ってください')
    expect(wrapper.findComponent(BleStatusStub).exists()).toBe(true)
    // 値が来た後に届いても促さない (完了の段のまま)
    latestBloodPressure.value = { systolic: 120, diastolic: 80, measuredAt: new Date('2026-09-16T01:02:03.000Z') }
    await flush(wrapper)
    ;(wrapper.vm as unknown as { $: { setupState: { onMeasureNext: () => void } } }).$.setupState.onMeasureNext()
    expect(wrapper.text()).toContain('測定完了')
    wrapper.unmount()
  })

  it('★ 血圧を待っている間に BLE が止まったら、画面から端末を再起動できる', async () => {
    restartMock.mockReset()
    restartMock.mockRejectedValueOnce(new Error('Vein Station がつながっていません')).mockRejectedValueOnce('文字列の失敗').mockResolvedValue(undefined)
    const wrapper = await mountBp()
    await enter(wrapper)
    expect(wrapper.find('[data-testid="ble-watch-warning"]').exists()).toBe(false)

    bleWatchState.value = 'stuck'
    await wrapper.vm.$nextTick()
    const button = () => wrapper.find('[data-testid="ble-watch-restart"]')
    expect(button().exists()).toBe(true)

    // 頼めなければ理由を出し、もう一度押せる
    await button().trigger('click')
    await flush(wrapper)
    expect(wrapper.find('[data-testid="ble-watch-restart-error"]').text()).toBe('Vein Station がつながっていません')
    expect(button().attributes('disabled')).toBeUndefined()

    // Error 以外で落ちても文字にして出す
    await button().trigger('click')
    await flush(wrapper)
    expect(wrapper.find('[data-testid="ble-watch-restart-error"]').text()).toBe('文字列の失敗')

    await button().trigger('click')
    await flush(wrapper)
    expect(restartMock).toHaveBeenCalledTimes(3)
    expect(button().attributes('disabled')).toBeDefined()
    expect(button().text()).toContain('読み込み直します')

    bleWatchState.value = 'ok'
    wrapper.unmount()
  })

  it('BloodPressureMeasurement — 人を決めてから戻るまで「機体を使用中」を申告する (Refs ippoan/alc-app#403)', async () => {
    const wrapper = await mountBp()
    const { isDeviceBusy } = useKioskScreen()
    expect(isDeviceBusy.value).toBe(false)

    await enter(wrapper)
    expect(wrapper.findComponent(BleStatusStub).exists()).toBe(true)
    expect(isDeviceBusy.value).toBe(true)

    wrapper.unmount()
    expect(isDeviceBusy.value).toBe(false)
  })

  it('BloodPressureMeasurement — 血圧が測れたら保存する', async () => {
    const wrapper = await mountBp()
    await enter(wrapper)

    const measuredAt = new Date('2026-09-16T01:02:03.000Z')
    latestBloodPressure.value = { systolic: 124, diastolic: 78, pulse: 66, measuredAt }
    await flush(wrapper)

    expect(startMeasurementMock).toHaveBeenCalledWith('emp-1')
    expect(updateMeasurementMock).toHaveBeenCalledTimes(1)
    const [id, body] = updateMeasurementMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(id).toBe('meas-test-1')
    expect(body).toMatchObject({
      status: 'completed',
      systolic: 124,
      diastolic: 78,
      pulse: 66,
      medical_measured_at: measuredAt.toISOString(),
    })

    // 完了の段で測った値を見せる
    expect(wrapper.text()).toContain('測定完了')
    expect(wrapper.text()).toContain('テスト花子')
    expect(wrapper.text()).toContain('124')
    expect(wrapper.text()).toContain('78')

    wrapper.unmount()
  })

  describe('完了を先に出し、保存は裏で (Refs ippoan/alc-app#436)', () => {
    const reading = { systolic: 124, diastolic: 78, pulse: 66, measuredAt: new Date('2026-09-16T01:02:03.000Z') }
    const nextBtn = (w: Wrapper) => w.findAll('button').find(b => b.text() === '次の人へ')!
    const retryBtn = (w: Wrapper) => w.find('[data-testid="retry-save"]')

    async function toMeasure() {
      const wrapper = await mountBp()
      await enter(wrapper)
      return wrapper
    }

    it('★ 保存が済むと結果の下に最初の画面を出し、10 秒のカウントダウンで最初の画面へ戻る', async () => {
      const wrapper = await toMeasure()
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
      try {
        latestBloodPressure.value = reading
        await flush(wrapper)
        expect(wrapper.text()).toContain('測定完了')
        expect(wrapper.find('[data-testid="bp-entry"]').exists()).toBe(true)
        expect(wrapper.find('[data-testid="bp-done-countdown"]').text()).toContain('あと 10 秒')
        vi.advanceTimersByTime(3000)
        await wrapper.vm.$nextTick()
        expect(wrapper.find('[data-testid="bp-done-countdown"]').text()).toContain('あと 7 秒')
        vi.advanceTimersByTime(7000)
        await wrapper.vm.$nextTick()
        expect(wrapper.text()).not.toContain('測定完了')
        expect(wrapper.find('[data-testid="bp-entry"]').exists()).toBe(true)
        expect(wrapper.find('[data-testid="bp-done-countdown"]').exists()).toBe(false)
      }
      finally {
        vi.useRealTimers()
        wrapper.unmount()
      }
    })

    it('★ 完了の段のまま次の人がカードをかざすと、前の人の結果を片付けてそのまま進む', async () => {
      const wrapper = await toMeasure()
      latestBloodPressure.value = reading
      await flush(wrapper)
      expect(wrapper.text()).toContain('測定完了')
      getEmployeeByNfcIdMock.mockResolvedValue({ id: 'emp-test-2', name: '次の人' })
      await enter(wrapper)
      expect(wrapper.text()).not.toContain('測定完了')
      expect(wrapper.text()).not.toContain('124')
      expect(wrapper.findComponent(BleStatusStub).exists()).toBe(true)
      expect(wrapper.text()).toContain('次の人')
      wrapper.unmount()
    })

    it('カウントダウン中に画面を離れたら、タイマーを止める', async () => {
      const wrapper = await toMeasure()
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
      try {
        latestBloodPressure.value = reading
        await flush(wrapper)
        expect(wrapper.find('[data-testid="bp-done-countdown"]').exists()).toBe(true)
        expect(vi.getTimerCount()).toBe(1)
        wrapper.unmount()
        expect(vi.getTimerCount()).toBe(0)
      }
      finally {
        vi.useRealTimers()
      }
    })

    it('保存中・保存の失敗中は最初の画面もカウントダウンも出さない', async () => {
      startMeasurementMock.mockImplementation(() => new Promise(() => {}))
      const wrapper = await toMeasure()
      latestBloodPressure.value = reading
      await flush(wrapper)
      expect(wrapper.text()).toContain('保存中...')
      expect(wrapper.find('[data-testid="bp-entry"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="bp-done-countdown"]').exists()).toBe(false)
      wrapper.unmount()
    })

    it('保存の応答を待たずに完了の段と値が出る。保存中は「次の人へ」が押せず、終わると押せる', async () => {
      let finishStart!: (v: { id: string }) => void
      startMeasurementMock.mockImplementation(() => new Promise((resolve) => { finishStart = resolve }))
      const wrapper = await toMeasure()

      latestBloodPressure.value = reading
      await flush(wrapper)
      expect(startMeasurementMock).toHaveBeenCalledTimes(1)
      expect(updateMeasurementMock).not.toHaveBeenCalled()
      expect(wrapper.text()).toContain('測定完了')
      expect(wrapper.text()).toContain('124')
      expect(wrapper.text()).toContain('保存中...')
      expect(nextBtn(wrapper).attributes('disabled')).toBeDefined()
      expect(retryBtn(wrapper).exists()).toBe(false)

      // 保存中に別の値が来ても二重に保存しない (段が done なので弾かれる)
      latestBloodPressure.value = { ...reading, systolic: 150 }
      await flush(wrapper)
      expect(startMeasurementMock).toHaveBeenCalledTimes(1)
      expect(wrapper.text()).toContain('124')

      finishStart({ id: 'meas-test-1' })
      await flush(wrapper)
      expect(updateMeasurementMock).toHaveBeenCalledTimes(1)
      expect(wrapper.text()).not.toContain('保存中...')
      expect(nextBtn(wrapper).attributes('disabled')).toBeUndefined()
      expect(retryBtn(wrapper).exists()).toBe(false)
      wrapper.unmount()
    })

    it('start で落ちたら赤字と「もう一度保存」。押すと start からやり直し、二度押ししても 1 回だけ', async () => {
      startMeasurementMock.mockRejectedValueOnce(new Error('接続できません'))
      const wrapper = await toMeasure()
      latestBloodPressure.value = reading
      await flush(wrapper)

      expect(wrapper.text()).toContain('測定完了')
      expect(wrapper.text()).toContain('接続できません')
      expect(updateMeasurementMock).not.toHaveBeenCalled()
      // 失敗しても次の人へは進める
      expect(nextBtn(wrapper).attributes('disabled')).toBeUndefined()

      let finishStart!: (v: { id: string }) => void
      startMeasurementMock.mockImplementation(() => new Promise((resolve) => { finishStart = resolve }))
      await retryBtn(wrapper).trigger('click')
      await flush(wrapper)
      // 保存中は赤字も「もう一度保存」も消える。二度押しは届いても走らない
      expect(wrapper.text()).not.toContain('接続できません')
      expect(retryBtn(wrapper).exists()).toBe(false)
      await (wrapper.vm as unknown as { $: { setupState: { onRetrySave: () => void } } }).$.setupState.onRetrySave()
      expect(startMeasurementMock).toHaveBeenCalledTimes(2)
      expect(startMeasurementMock).toHaveBeenLastCalledWith('emp-1')

      finishStart({ id: 'meas-test-1' })
      await flush(wrapper)
      expect(updateMeasurementMock).toHaveBeenCalledTimes(1)
      expect(updateMeasurementMock.mock.calls[0]![1]).toMatchObject({ systolic: 124, diastolic: 78, pulse: 66 })
      expect(retryBtn(wrapper).exists()).toBe(false)
      wrapper.unmount()
    })

    it('update だけ落ちたら、取れた id のまま update だけやり直す (start は呼び直さない)', async () => {
      updateMeasurementMock.mockRejectedValueOnce(new Error('保存に失敗'))
      const wrapper = await toMeasure()
      latestBloodPressure.value = reading
      await flush(wrapper)
      expect(wrapper.text()).toContain('保存に失敗')

      await retryBtn(wrapper).trigger('click')
      await flush(wrapper)
      expect(startMeasurementMock).toHaveBeenCalledTimes(1)
      expect(updateMeasurementMock).toHaveBeenCalledTimes(2)
      expect(updateMeasurementMock.mock.calls[1]![0]).toBe('meas-test-1')
      expect(updateMeasurementMock.mock.calls[1]![1]).toMatchObject({ systolic: 124, diastolic: 78 })
      expect(retryBtn(wrapper).exists()).toBe(false)
      wrapper.unmount()
    })

    it('有効時間内の上限で断られた (422) ら、2 回までの案内を出し「もう一度保存」は出さない。次の人には持ち越さない', async () => {
      updateMeasurementMock.mockRejectedValueOnce(Object.assign(new Error('API エラー (422): '), { status: 422 }))
      const wrapper = await toMeasure()
      latestBloodPressure.value = reading
      await flush(wrapper)
      expect(wrapper.find('[data-testid="save-error"]').text()).toBe('有効時間内の血圧の測定は 2 回までです。運行管理者に連絡してください')
      expect(wrapper.text()).not.toContain('API エラー')
      expect(retryBtn(wrapper).exists()).toBe(false)
      expect(nextBtn(wrapper).attributes('disabled')).toBeUndefined()

      await nextBtn(wrapper).trigger('click')
      await flush(wrapper)
      expect(wrapper.find('[data-testid="save-error"]').exists()).toBe(false)

      // 次の人の保存は普通に通り、上限の印は残っていない
      await enter(wrapper)
      updateMeasurementMock.mockRejectedValueOnce(new Error('保存に失敗'))
      latestBloodPressure.value = { ...reading, systolic: 130 }
      await flush(wrapper)
      expect(wrapper.find('[data-testid="save-error"]').text()).toBe('保存に失敗')
      expect(retryBtn(wrapper).exists()).toBe(true)
      wrapper.unmount()
    })

    it('422 以外の status 付きの失敗は、これまでどおり文言と「もう一度保存」を出す', async () => {
      updateMeasurementMock.mockRejectedValueOnce(Object.assign(new Error('API エラー (500): x'), { status: 500 }))
      const wrapper = await toMeasure()
      latestBloodPressure.value = reading
      await flush(wrapper)
      expect(wrapper.find('[data-testid="save-error"]').text()).toBe('API エラー (500): x')
      expect(retryBtn(wrapper).exists()).toBe(true)
      wrapper.unmount()
    })

    it('Error 以外で落ちた文言と、「次の人へ」で捨てた id は次の人に持ち越さない', async () => {
      updateMeasurementMock.mockRejectedValueOnce('boom')
      const wrapper = await toMeasure()
      latestBloodPressure.value = reading
      await flush(wrapper)
      expect(wrapper.text()).toContain('血圧の保存に失敗しました')

      await nextBtn(wrapper).trigger('click')
      await flush(wrapper)
      expect(wrapper.findComponent(NfcStatusStub).exists()).toBe(true)
      expect(retryBtn(wrapper).exists()).toBe(false)
      // 捨てた後は呼んでも何も起きない
      ;(wrapper.vm as unknown as { $: { setupState: { onRetrySave: () => void } } }).$.setupState.onRetrySave()
      await flush(wrapper)
      expect(startMeasurementMock).toHaveBeenCalledTimes(1)
      expect(updateMeasurementMock).toHaveBeenCalledTimes(1)
      wrapper.unmount()
    })
  })

  it.each<BpUiState>(['unused', 'unavailable', 'unregistered'])(
    'BloodPressureMeasurement — %s の端末では「血圧計が見つかりません」の案内だけを出す',
    async (state) => {
      bpUiState.value = state
      const wrapper = await mountBp()

      expect(wrapper.text()).toContain('血圧計が見つかりません')
      // 測る口はどれも出さない
      expect(wrapper.findComponent(NfcStatusStub).exists()).toBe(false)
      expect(wrapper.findComponent(FaceStub).exists()).toBe(false)
      expect(wrapper.findComponent(BleStatusStub).exists()).toBe(false)

      wrapper.unmount()
    },
  )

  it('BloodPressureMeasurement — checking の間は待つ (「使わない設定」に倒さない)', async () => {
    // ★ ここで倒すと、署名をまだ取りに行っていない起動直後に**必ず**詰まる
    bpUiState.value = 'checking'
    const wrapper = await mountBp()

    expect(wrapper.text()).toContain('血圧計を確認しています')
    expect(wrapper.text()).not.toContain('血圧計が見つかりません')
    // まだ測らせない (確認が済むまで)
    expect(wrapper.findComponent(NfcStatusStub).exists()).toBe(false)

    wrapper.unmount()
  })

  it('BloodPressureMeasurement — 生の bpEnabled は見ない (測定台では永久に false のため)', () => {
    const src = readFileSync(
      resolve(import.meta.dirname!, '../../app/components/BloodPressureMeasurement.vue'),
      'utf-8',
    )
    // 判定は useBpUiEnabled の 1 か所に寄せる (doc コメントの言及は残るので、呼び出しの形を見る)
    expect(src).not.toMatch(/useBloodPressureSetting\s*\(/)
    expect(src).toMatch(/useBpUiEnabled\s*\(/)
  })

  it('BloodPressureMeasurement — 点呼の記録を作らない', async () => {
    const wrapper = await mountBp()
    await enter(wrapper)

    latestBloodPressure.value = { systolic: 130, diastolic: 84, measuredAt: new Date('2026-09-16T02:00:00.000Z') }
    await flush(wrapper)

    // 点呼のセッションを作る口も、record_as_tenko 固定の口も通らない
    expect(startTenkoSessionMock).not.toHaveBeenCalled()
    expect(saveMeasurementMock).not.toHaveBeenCalled()
    // 保存の本文に点呼の印が入らない (入ると rust-alc-api が点呼の記録を作る)
    const [, body] = updateMeasurementMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(body).not.toHaveProperty('record_as_tenko')
    expect(body).not.toHaveProperty('tenko_type')

    // 点呼のセッション前提の口を呼んでいないこと自体を固定する
    // (doc コメントは「使わない」と書いているので、呼び出しの形だけを見る)
    const src = readFileSync(
      resolve(import.meta.dirname!, '../../app/components/BloodPressureMeasurement.vue'),
      'utf-8',
    )
    expect(src).not.toMatch(/useTenkoKiosk\s*\(/)
    expect(src).not.toMatch(/\bsaveMeasurement\s*\(/)

    wrapper.unmount()
  })
})

// 本番 flip 後の新版への載せ替え (Refs ippoan/alc-app#387)。測定台は開いた
// ままになるので、次の人を待つ間は「いまリロードして失うものが無い」と申告する。
// 読むのは plugin と同じ口 (`readReloadContext`)
describe('BloodPressureMeasurement — 画面の高さに収まらないとき', () => {
  it('自分の枠の中でスクロールし、下に固定された測定ログの帯のぶん空ける', async () => {
    const wrapper = await mountBp()
    const root = wrapper.find('[data-testid="bp-root"]')
    expect(root.classes()).toContain('overflow-y-auto')
    expect(root.classes()).toContain('pb-16')
    wrapper.unmount()
  })
})

describe('BloodPressureMeasurement — 血圧計 (Bluetooth) の設定・ペアリング (Refs ippoan/alc-app#436)', () => {
  it('端末がつながっているときだけ入口を出し、開いて閉じると入口へ戻る', async () => {
    bpUiState.value = 'show'
    stationIsConnected.value = false
    const off = await mountBp()
    expect(off.find('[data-testid="bp-ble-open"]').exists()).toBe(false)
    off.unmount()
    stationIsConnected.value = true
    const w = await mountBp()
    await w.find('[data-testid="bp-ble-open"]').trigger('click')
    await flush(w)
    expect(w.findComponent(BpBluetoothSettingsStub).exists()).toBe(true)
    await w.findComponent(BpBluetoothSettingsStub).vm.$emit('close')
    await flush(w)
    expect(w.findComponent(BpBluetoothSettingsStub).exists()).toBe(false)
    expect(w.find('[data-testid="bp-entry"]').exists()).toBe(true)
    w.unmount()
    stationIsConnected.value = false
  })
})

describe('BloodPressureMeasurement — 体温計の受信テスト', () => {
  it('端末がつながっているときだけ入口を出し、開いて閉じると入口へ戻る', async () => {
    bpUiState.value = 'show'
    stationIsConnected.value = false
    const off = await mountBp()
    expect(off.find('[data-testid="thermo-test-open"]').exists()).toBe(false)
    off.unmount()
    stationIsConnected.value = true
    const w = await mountBp()
    await w.find('[data-testid="thermo-test-open"]').trigger('click')
    await flush(w)
    expect(w.findComponent(ThermoTestStub).exists()).toBe(true)
    await w.findComponent(ThermoTestStub).vm.$emit('close')
    await flush(w)
    expect(w.findComponent(ThermoTestStub).exists()).toBe(false)
    expect(w.find('[data-testid="bp-entry"]').exists()).toBe(true)
    w.unmount()
    stationIsConnected.value = false
  })
})

describe('BloodPressureMeasurement — 新版への載せ替えの申告 (Refs ippoan/alc-app#387)', () => {
  const safe = () => readReloadContext().safe
  beforeEach(arrange)

  it('★ 次の人を待つ間は安全。画面を離れたら申告を残さない', async () => {
    const wrapper = await mountBp()
    expect(readReloadContext()).toEqual({ screen: null, safe: 1, blocked: 0 })
    wrapper.unmount()
    expect(readReloadContext()).toEqual({ screen: null, safe: 0, blocked: 0 })
  })

  it('★ 照会中・顔で確かめている間・測定中は外れ、「次の人へ」で戻る', async () => {
    let found!: (v: typeof HANAKO) => void
    getEmployeeByNfcIdMock.mockReturnValue(new Promise((r) => { found = r }))
    const wrapper = await mountBp()
    expect(safe()).toBe(1)
    await pick(wrapper)
    expect(safe()).toBe(0)
    found(HANAKO)
    await flush(wrapper)
    expect(face(wrapper).exists()).toBe(true)
    expect(safe()).toBe(0)
    expect(useKioskScreen().isDeviceBusy.value).toBe(true)
    await verifyFace(wrapper)
    expect(safe()).toBe(0)
    latestBloodPressure.value = { systolic: 130, diastolic: 84, measuredAt: new Date('2026-09-16T02:00:00.000Z') }
    await flush(wrapper)
    expect(safe()).toBe(0)
    await wrapper.findAll('button').find(b => b.text() === '次の人へ')!.trigger('click')
    expect(safe()).toBe(1)
    wrapper.unmount()
  })
})

describe('BloodPressureMeasurement — 人を決める入口', () => {
  const tap = async (wrapper: Wrapper, name: string, args: string[]) => {
    hubCardHandler!(name, args, 'vein-station')
    await flush(wrapper)
  }
  beforeEach(arrange)

  it('★ 社員証は打刻と同じカードの台帳で引く。人が決まっている間の 2 枚目は受けない', async () => {
    const wrapper = await mountBp()
    await tap(wrapper, 'TIMECARD', ['card_id=04a1b2c3', 'card_kind=nfca_uid'])
    expect(lookupEmployeeByCardMock).toHaveBeenCalledWith('04a1b2c3', 'bp-station')
    expect(face(wrapper).props('employee')).toEqual(TARO)
    await tap(wrapper, 'TIMECARD', ['card_id=04a1b2c4', 'card_kind=nfca_uid'])
    expect(lookupEmployeeByCardMock).toHaveBeenCalledTimes(1)
    wrapper.unmount()
    expect(hubOffMock).toHaveBeenCalledTimes(1)
  })

  it('免許証の行 (NfcStatus が受ける)・免許証の TIMECARD・知らない行は引かない。未登録は理由を出す', async () => {
    const wrapper = await mountBp()
    await tap(wrapper, 'NFC_LICENSE', ['issue=20230609', 'expiry=20280513'])
    await tap(wrapper, 'TIMECARD', ['card_id=2023060920280513', 'card_kind=license'])
    await tap(wrapper, 'FC1200', ['state=ready'])
    expect(lookupEmployeeByCardMock).not.toHaveBeenCalled()
    lookupEmployeeByCardMock.mockRejectedValueOnce(Object.assign(new Error('not found'), { status: 404 }))
    await tap(wrapper, 'TIMECARD', ['card_id=04a1b2c3', 'card_kind=felica_idm'])
    expect(wrapper.find('[data-testid="bp-lookup-error"]').text()).toContain('この社員証は登録されていません')
    expect(face(wrapper).exists()).toBe(false)
    wrapper.unmount()
  })

  it('照会中は次のカードを受けない', async () => {
    const wrapper = await mountBp()
    lookupEmployeeByCardMock.mockImplementationOnce(() => new Promise(() => {}))
    await tap(wrapper, 'TIMECARD', ['card_id=04a1b2c3', 'card_kind=nfca_uid'])
    await tap(wrapper, 'TIMECARD', ['card_id=04a1b2c4', 'card_kind=nfca_uid'])
    expect(lookupEmployeeByCardMock).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('★ 携帯は測定台の鍵で検算し、通った人を引いて顔へ進む。通らなければ案内を出す', async () => {
    const wrapper = await mountBp()
    expect(touchOpts().key).toBe('bp')
    expect(touchOpts().active()).toBe(true)
    await tap(wrapper, 'PHONE', ['ab'.repeat(25)])
    expect(touch.answer).toHaveBeenCalledWith(['ab'.repeat(25)])
    touchOpts().onPhone(null)
    await flush(wrapper)
    expect(wrapper.find('[data-testid="bp-lookup-error"]').text()).toContain('携帯を確かめられませんでした')
    touchOpts().onPhone('emp-2')
    await flush(wrapper)
    expect(getEmployeeByIdMock).toHaveBeenCalledWith('emp-2', 'bp-station')
    expect(wrapper.find('[data-testid="bp-lookup-error"]').exists()).toBe(false)
    expect(face(wrapper).props('employee')).toEqual(TARO)
    // 人が決まっている間は携帯も受けない
    expect(touchOpts().active()).toBe(false)
    wrapper.unmount()
  })

  it('★ 二つの入口がほぼ同時に来たら、先に決まった人のまま', async () => {
    let late!: (v: typeof TARO) => void
    getEmployeeByIdMock.mockReturnValue(new Promise((r) => { late = r }))
    const wrapper = await mountBp()
    touchOpts().onPhone('emp-2')
    await pick(wrapper)
    late(TARO)
    await flush(wrapper)
    expect(face(wrapper).props('employee')).toEqual(HANAKO)
    wrapper.unmount()
  })

  it('社員番号でも同じ (測定台の口で引く)', async () => {
    const wrapper = await mountBp()
    const keypad = wrapper.findComponent({ name: 'EmployeeCodeKeypad' })
    await keypad.vm.$emit('update:modelValue', '1234')
    expect(keypad.props('modelValue')).toBe('1234')
    await keypad.vm.$emit('submit', '1234')
    await flush(wrapper)
    expect(getEmployeeByCodeMock).toHaveBeenCalledWith('1234', 'bp-station')
    expect(face(wrapper).exists()).toBe(true)
    wrapper.unmount()
  })

  it('人が引けなければ理由を出し、顔認証は始めない', async () => {
    getEmployeeByNfcIdMock.mockRejectedValue(new Error('404'))
    const wrapper = await mountBp()
    await pick(wrapper)
    expect(wrapper.find('[data-testid="bp-lookup-error"]').exists()).toBe(true)
    expect(face(wrapper).exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('BloodPressureMeasurement — 顔で確かめる', () => {
  beforeEach(arrange)

  it('★ 「別の人」(顔認証の側) と「最初に戻る」で入口へ戻る。顔認証の画面が出ている間は「最初に戻る」を出さない', async () => {
    const wrapper = await mountBp()
    const clear = () => wrapper.find('[data-testid="bp-expected-clear"]')
    await pick(wrapper)
    face(wrapper).vm.$emit('active', true)
    await flush(wrapper)
    expect(clear().exists()).toBe(false)
    face(wrapper).vm.$emit('back')
    await flush(wrapper)
    expect(wrapper.findComponent(NfcStatusStub).exists()).toBe(true)
    await pick(wrapper)
    await clear().trigger('click')
    expect(face(wrapper).exists()).toBe(false)
    wrapper.unmount()
  })

  it('★ 顔で確かめないまま立ち去ったら、90 秒で入口へ戻る', async () => {
    const wrapper = await mountBp()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await wrapper.findComponent(NfcStatusStub).vm.$emit('read', 'nfc-test-1')
      await vi.advanceTimersByTimeAsync(0)
      expect(face(wrapper).exists()).toBe(true)
      await vi.advanceTimersByTimeAsync(89_000)
      expect(face(wrapper).exists()).toBe(true)
      await vi.advanceTimersByTimeAsync(1000)
      expect(face(wrapper).exists()).toBe(false)
    }
    finally {
      vi.useRealTimers()
      wrapper.unmount()
    }
  })

  it('★ 有効時間内の上限なら測定へ進ませず、2 回までの案内を出す (測定を作らない)', async () => {
    getBpCountMock.mockResolvedValue({ count: 2, limit: 2, validity_minutes: 30, reached: true })
    const wrapper = await mountBp()
    await enter(wrapper)
    expect(getBpCountMock).toHaveBeenCalledWith('emp-1')
    expect(wrapper.find('[data-testid="bp-lookup-error"]').text()).toBe('有効時間内の血圧の測定は 2 回までです。運行管理者に連絡してください')
    expect(wrapper.findComponent(NfcStatusStub).exists()).toBe(true)
    expect(wrapper.findComponent(BleStatusStub).exists()).toBe(false)
    expect(startMeasurementMock).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('回数の問い合わせが落ちたら測定へ進ませる (保存の 422 が保険)', async () => {
    getBpCountMock.mockRejectedValue(Object.assign(new Error('API エラー (500): '), { status: 500 }))
    const wrapper = await mountBp()
    await enter(wrapper)
    expect(wrapper.findComponent(BleStatusStub).exists()).toBe(true)
    wrapper.unmount()
  })

  it('問い合わせは 1 回だけ。待つ間に取り消したら進まない', async () => {
    let answer!: (v: typeof BP_COUNT_OPEN) => void
    getBpCountMock.mockReturnValue(new Promise((r) => { answer = r }))
    const wrapper = await mountBp()
    await enter(wrapper)
    await verifyFace(wrapper)
    expect(getBpCountMock).toHaveBeenCalledTimes(1)
    await wrapper.find('[data-testid="bp-expected-clear"]').trigger('click')
    answer(BP_COUNT_OPEN)
    await flush(wrapper)
    expect(wrapper.findComponent(BleStatusStub).exists()).toBe(false)
    expect(wrapper.findComponent(NfcStatusStub).exists()).toBe(true)
    wrapper.unmount()
  })
})

describe('BloodPressureMeasurement — 遅れて届いた血圧を次の人の値にしない', () => {
  beforeEach(() => {
    arrange()
    clearReadings.mockClear()
  })

  const NOTICE_LATE = '前の人の血圧が遅れて届いたので、前の人の記録に入れます。このまま測ってください'
  const NOTICE_UNKNOWN = '前に測った血圧が届いたので、使いませんでした。もう一度測ってください'
  const reading = (systolic: number, takenAt: Date) => ({ systolic, diastolic: 80, measuredAt: new Date(), takenAt })
  const skip = async (w: Wrapper) => {
    w.findComponent(BleStatusStub).vm.$emit('skip')
    await flush(w)
  }

  /** 花子が血圧の届かないまま離れる。花子が使っていた間の時刻を返す */
  async function hanakoLeaves(w: Wrapper) {
    await enter(w)
    const at = new Date()
    await new Promise(resolve => setTimeout(resolve, 5))
    await skip(w)
    await new Promise(resolve => setTimeout(resolve, 5))
    return at
  }

  it('★ 次の人が測っている間に前の人の値が届いたら、測った時刻で前の人に保存し、次の人はそのまま測れる', async () => {
    const wrapper = await mountBp()
    const at = await hanakoLeaves(wrapper)
    getEmployeeByNfcIdMock.mockResolvedValue(TARO)
    await enter(wrapper)

    latestBloodPressure.value = reading(150, at)
    await flush(wrapper)
    expect(startMeasurementMock.mock.calls).toEqual([['emp-1']])
    expect(updateMeasurementMock.mock.calls[0]![1]).toMatchObject({ systolic: 150, medical_measured_at: at.toISOString() })
    // 前の人の値は次の人の画面から消し、段は動かさない
    expect(clearReadings).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain(NOTICE_LATE)
    expect(wrapper.text()).not.toContain('150')

    latestBloodPressure.value = reading(120, new Date())
    await flush(wrapper)
    expect(startMeasurementMock.mock.calls).toEqual([['emp-1'], ['emp-2']])
    expect(wrapper.text()).toContain('測定完了')
    wrapper.unmount()
  })

  it('★ 次の人を待っている間に届いても前の人に保存する。同じ人に 2 件目は結ばない', async () => {
    const wrapper = await mountBp()
    const at = await hanakoLeaves(wrapper)
    latestBloodPressure.value = reading(150, at)
    await flush(wrapper)
    latestBloodPressure.value = reading(151, at)
    await flush(wrapper)
    expect(startMeasurementMock.mock.calls).toEqual([['emp-1']])
    expect(wrapper.text()).toContain('血圧を測る人')
    wrapper.unmount()
  })

  it('次の人の測定が済んだ画面で届いても前の人に保存し、出ている結果は変えない', async () => {
    const wrapper = await mountBp()
    const at = await hanakoLeaves(wrapper)
    getEmployeeByNfcIdMock.mockResolvedValue(TARO)
    await enter(wrapper)
    latestBloodPressure.value = reading(120, new Date())
    await flush(wrapper)
    latestBloodPressure.value = reading(150, at)
    await flush(wrapper)
    expect(startMeasurementMock.mock.calls).toEqual([['emp-2'], ['emp-1']])
    expect(wrapper.text()).toContain('120')
    expect(wrapper.text()).not.toContain('150')
    wrapper.unmount()
  })

  it('★ 誰が測ったか決められない前の値は、保存せずに測り直してもらう', async () => {
    const wrapper = await mountBp()
    await enter(wrapper)
    latestBloodPressure.value = reading(150, new Date(Date.now() - 600_000))
    await flush(wrapper)
    expect(startMeasurementMock).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain(NOTICE_UNKNOWN)
    expect(wrapper.findComponent(BleStatusStub).exists()).toBe(true)
    wrapper.unmount()
  })

  it('前の人の保存に失敗したら知らせる', async () => {
    const wrapper = await mountBp()
    const at = await hanakoLeaves(wrapper)
    startMeasurementMock.mockRejectedValueOnce(new Error('network'))
    latestBloodPressure.value = reading(150, at)
    await flush(wrapper)
    expect(wrapper.find('[data-testid="bp-lookup-error"]').text()).toContain('前の人にもう一度測ってもらってください')
    wrapper.unmount()
  })

  it('30 分より前に離れた人は、次に離れた人を控えるときに忘れる', async () => {
    const wrapper = await mountBp()
    const at = await hanakoLeaves(wrapper)
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31 * 60_000)
    try {
      await enter(wrapper)
      await skip(wrapper)
      latestBloodPressure.value = reading(150, at)
      await flush(wrapper)
      expect(startMeasurementMock).not.toHaveBeenCalled()
    }
    finally {
      now.mockRestore()
      wrapper.unmount()
    }
  })
})
