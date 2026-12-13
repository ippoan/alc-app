import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref, readonly, nextTick } from 'vue'
import type { VueWrapper } from '@vue/test-utils'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import VeinRegistration from '~/components/VeinRegistration.vue'
import { BP_STATION_DEVICE_AUTH_FAILED_MESSAGE } from '~/utils/api'
import { employeeNotFoundByCode, employeeNotFoundByNfc } from '~/utils/employee-lookup-messages'
import { resetReloadContext, useKioskScreen } from '~/composables/useKioskScreen'
import { BIOMETRIC_CONSENT_VERSION } from '~/utils/biometric-consent'

/**
 * 血圧測定タブの指静脈登録 (Refs ippoan/vein-match#20)。
 * カードをかざす → 指を 2 回読ませる → 登録。従業員はすべて合成値。
 */

const veinIsConnected = ref(true)
const veinCapture = vi.fn(async () => 'AABBCC')
const veinSay = vi.fn(async () => {})
const veinSecurity = vi.fn(async (level?: number) => level ?? 1)
const veinModuleEnroll = vi.fn(async () => { throw new Error('TIMEOUT') })
const veinConnect = vi.fn(async () => true)
const veinSyncClear = vi.fn(async () => {})

mockNuxtImport('useVeinSerial', () => () => ({
  isSupported: true,
  isConnected: readonly(veinIsConnected),
  connect: veinConnect,
  disconnect: vi.fn(async () => {}),
  capture: veinCapture,
  say: veinSay,
  security: veinSecurity,
  enroll: veinModuleEnroll,
  syncClear: veinSyncClear,
}))

// 登録の直後の「照合を試す」(Refs ippoan/alc-app#738)。照合の手順は useVeinEmployeeIdentify.test.ts の領分で、
// ここは渡す設定と配線だけ。部品が渡した設定を控え、特定した人を渡すのはテストが行う
type VeinIdentifyOpts = Parameters<typeof import('~/composables/useVeinEmployeeIdentify').useVeinEmployeeIdentify>[0]
let identifyOpts: VeinIdentifyOpts | null = null
const identifyState = { ready: ref(true), busy: ref(false), again: ref(false), error: ref<string | null>(null), reRegister: ref<string | null>(null) }
const identifyCalls: string[] = []
const identifySync = vi.fn(async () => { identifyCalls.push('sync'); return true })
const identifyRun = vi.fn(async () => { identifyCalls.push('identify') })
mockNuxtImport('useVeinEmployeeIdentify', () => (opts: VeinIdentifyOpts) => {
  identifyOpts = opts
  return { ...identifyState, identify: identifyRun, sync: identifySync, prewrite: vi.fn() }
})

const { putVeinTemplateMock, getEmployeeByNfcIdMock, getEmployeeByCodeMock } = vi.hoisted(() => ({
  putVeinTemplateMock: vi.fn(),
  getEmployeeByNfcIdMock: vi.fn(),
  getEmployeeByCodeMock: vi.fn(),
}))

vi.mock('~/utils/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/api')>()),
  getEmployeeByNfcId: getEmployeeByNfcIdMock,
  getEmployeeByCode: getEmployeeByCodeMock,
  putVeinTemplate: putVeinTemplateMock,
  // モジュール経路の登録は、撮り始める前に他の人の記録を取る (採点用。Refs ippoan/alc-app#745)
  getVeinModuleTemplates: vi.fn(async () => ({ templates: [] })),
}))
vi.mock('~/utils/vein-match', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/vein-match')>()),
  loadVeinWasm: vi.fn(async () => {}),
}))

// 試しの照合は手元の対応表 (承認の印) を書き換えない (Refs ippoan/alc-app#738)
const { putVeinModuleEntryMock, deleteVeinModuleEntryMock } = vi.hoisted(() => ({
  putVeinModuleEntryMock: vi.fn(),
  deleteVeinModuleEntryMock: vi.fn(),
}))
vi.mock('~/utils/vein-db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/vein-db')>()),
  putVeinModuleEntry: putVeinModuleEntryMock,
  deleteVeinModuleEntry: deleteVeinModuleEntryMock,
}))

// サーバー形式 (2 回読んで PUT) の登録を確かめる。今の本番はすべてモジュール経路
// (`usesVeinModule` が真) で、そちらは useVeinEnroll.test.ts で見る (Refs ippoan/alc-app#436)
const viaModule = vi.hoisted(() => ({ on: false }))
vi.mock('~/utils/vein-module', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/vein-module')>()),
  usesVeinModule: () => viaModule.on,
}))

const NfcStatusStub = { name: 'NfcStatus', template: '<div class="nfc-stub" />', emits: ['read'] }

async function mountVein(props: Record<string, unknown> = {}): Promise<VueWrapper> {
  const wrapper = await mountSuspended(VeinRegistration, {
    props,
    shallow: true,
    global: { stubs: { NfcStatus: NfcStatusStub, EmployeeCodeKeypad: false, EmployeeLookup: false } },
  })
  await nextTick()
  return wrapper as VueWrapper
}

function consentScreen(wrapper: VueWrapper) {
  return wrapper.findComponent({ name: 'BiometricConsent' })
}

/** 同意の画面が出ていれば同意する (人が見つからなかったときは出ていない) */
async function agree(wrapper: VueWrapper) {
  const consent = consentScreen(wrapper)
  if (!consent.exists()) return
  consent.vm.$emit('agree')
  await flushPromises()
}

/** カードをかざす。既定で続けて同意の画面で同意する (`consent: false` で同意の画面のまま) */
async function tapCard(wrapper: VueWrapper, nfcId = 'test-card-0001', opts: { consent?: boolean } = {}) {
  await wrapper.findComponent(NfcStatusStub).vm.$emit('read', nfcId)
  await flushPromises()
  if (opts.consent !== false) await agree(wrapper)
}

/** キーパッドを押す。`submit` の後は同意の画面で同意する */
async function press(wrapper: VueWrapper, ...keys: string[]) {
  for (const k of keys) await wrapper.find(`[data-key="${k}"]`).trigger('click')
  if (keys.includes('submit')) {
    await flushPromises()
    await agree(wrapper)
  }
}

function display(wrapper: VueWrapper) {
  return wrapper.find('[data-testid="code-display"]').text()
}

function button(wrapper: VueWrapper, text: string) {
  const b = wrapper.findAll('button').find(x => x.text().includes(text))
  if (!b) throw new Error(`${text} のボタンが見つかりません`)
  return b
}

describe('VeinRegistration (Refs ippoan/vein-match#20)', () => {
  beforeEach(() => {
    veinIsConnected.value = true
    veinCapture.mockReset().mockResolvedValue('AABBCC')
    veinSay.mockReset().mockResolvedValue(undefined)
    veinConnect.mockReset().mockResolvedValue(true)
    putVeinTemplateMock.mockReset().mockResolvedValue({ employee_id: 'emp-test-1', updated_at: '2026-10-18T00:00:00Z' })
    getEmployeeByNfcIdMock.mockReset().mockResolvedValue({ id: 'emp-test-1', name: 'テスト太郎' })
    getEmployeeByCodeMock.mockReset().mockResolvedValue({ id: 'emp-test-2', name: 'テスト花子' })
    identifyOpts = null
    identifyState.again.value = false
    identifyState.error.value = null
    identifyCalls.length = 0
    identifySync.mockClear()
    identifyRun.mockReset().mockImplementation(async () => { identifyCalls.push('identify') })
  })

  it('マウント時に接続し、最初はカード待ち', async () => {
    const wrapper = await mountVein()
    expect(veinConnect).toHaveBeenCalled()
    expect(wrapper.findComponent(NfcStatusStub).exists()).toBe(true)
  })

  it('本人が先に決まっていれば (employee)、特定の段を飛ばしてその人の登録から始める', async () => {
    const wrapper = await mountVein({ employee: { id: 'emp-test-9', name: '先決 太郎' } })
    expect(wrapper.findComponent(NfcStatusStub).exists()).toBe(false)
    // 指を読ませる前に、その人の同意の画面
    expect(consentScreen(wrapper).props('name')).toBe('先決 太郎')
    await agree(wrapper)
    expect(wrapper.text()).toContain('先決 太郎')
  })

  it('カードが見つからなければ理由を出し、カード待ちに残る', async () => {
    getEmployeeByNfcIdMock.mockRejectedValueOnce(Object.assign(new Error('API エラー (404): employee_not_found'), { status: 404 }))
    const wrapper = await mountVein()
    await tapCard(wrapper)
    expect(wrapper.findComponent(NfcStatusStub).exists()).toBe(true)
    expect(wrapper.find('.text-red-600').text()).toBe(employeeNotFoundByNfc('test-card-0001'))
  })

  it('測定台の鍵が取れなかった失敗は「未登録」にせず、その文言をそのまま出す (Refs #436)', async () => {
    getEmployeeByNfcIdMock.mockRejectedValueOnce(new Error(BP_STATION_DEVICE_AUTH_FAILED_MESSAGE))
    const wrapper = await mountVein()
    await tapCard(wrapper)
    expect(wrapper.find('.text-red-600').text()).toBe(BP_STATION_DEVICE_AUTH_FAILED_MESSAGE)
    expect(wrapper.text()).not.toContain('登録されていません')
  })

  it('カードで乗務員を特定 → 2 回読んで登録 → 次の人へでカード待ちに戻る', async () => {
    veinCapture.mockResolvedValueOnce('HEX-FIRST').mockResolvedValueOnce('HEX-SECOND')
    const wrapper = await mountVein()
    await tapCard(wrapper)
    expect(wrapper.text()).toContain('テスト太郎さん')
    await button(wrapper, '指静脈を登録').trigger('click')
    await flushPromises()
    expect(putVeinTemplateMock).toHaveBeenCalledWith('emp-test-1', ['HEX-FIRST', 'HEX-SECOND'], BIOMETRIC_CONSENT_VERSION, 'default')
    expect(veinSay.mock.calls.map(c => c[0])).toEqual(['PLACE', 'AGAIN', 'ENROLLED'])
    expect(wrapper.text()).toContain('指静脈を登録しました')
    expect(wrapper.text()).toContain('管理者の承認後に使えます')
    await button(wrapper, '次の人へ').trigger('click')
    expect(wrapper.findComponent(NfcStatusStub).exists()).toBe(true)
  })

  it('★ 読み取り中だけ「機体を使用中」と申告する (指静脈端末のファームの更新を待たせる。Refs ippoan/alc-app-s3#352)', async () => {
    resetReloadContext()
    let release!: (v: string) => void
    veinCapture.mockImplementationOnce(() => new Promise<string>((r) => { release = r }))
    const wrapper = await mountVein()
    const { isDeviceBusy } = useKioskScreen()
    await tapCard(wrapper)
    expect(isDeviceBusy.value).toBe(false)
    await button(wrapper, '指静脈を登録').trigger('click')
    await flushPromises()
    expect(isDeviceBusy.value).toBe(true)
    release('HEX-FIRST')
    wrapper.unmount()
    expect(isDeviceBusy.value).toBe(false)
  })

  it('読み取り中は「読み取り中」を出し、戻るボタンを隠す', async () => {
    let finish!: (hex: string) => void
    veinCapture.mockImplementationOnce(() => new Promise<string>((r) => { finish = r }))
    const wrapper = await mountVein()
    await tapCard(wrapper)
    await button(wrapper, '指静脈を登録').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('読み取り中')
    expect(wrapper.text()).not.toContain('血圧測定に戻る')
    expect(wrapper.text()).not.toContain('別の人にする')
    finish('HEX-FIRST')
    await flushPromises()
    expect(wrapper.text()).toContain('指静脈を登録しました')
  })

  it('読み取りに失敗したら理由を出す', async () => {
    veinCapture.mockRejectedValueOnce(new Error('NO_FINGER'))
    const wrapper = await mountVein()
    await tapCard(wrapper)
    await button(wrapper, '指静脈を登録').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('NO_FINGER')
    expect(putVeinTemplateMock).not.toHaveBeenCalled()
  })

  it('端末が外れていたら押せず、理由を出す', async () => {
    veinIsConnected.value = false
    const wrapper = await mountVein()
    await tapCard(wrapper)
    expect(button(wrapper, '指静脈を登録').attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('Vein Station (指静脈読み取り端末) が接続されていません')
  })

  it('人が決まると、指を読ませる前に毎回同意の画面を出す。同意しなければ登録せずカード待ちに戻る', async () => {
    const wrapper = await mountVein()
    await tapCard(wrapper, 'test-card-0001', { consent: false })
    expect(consentScreen(wrapper).props('name')).toBe('テスト太郎')
    expect(wrapper.text()).not.toContain('指静脈を登録')
    consentScreen(wrapper).vm.$emit('decline')
    await flushPromises()
    expect(wrapper.findComponent(NfcStatusStub).exists()).toBe(true)
    expect(putVeinTemplateMock).not.toHaveBeenCalled()
    // 同意して登録 → 次の人へ → 同じ人でもまた同意の画面から
    await tapCard(wrapper)
    await button(wrapper, '指静脈を登録').trigger('click')
    await flushPromises()
    await button(wrapper, '次の人へ').trigger('click')
    await tapCard(wrapper, 'test-card-0001', { consent: false })
    expect(consentScreen(wrapper).exists()).toBe(true)
  })

  it('別の人にする でカード待ちに戻る', async () => {
    const wrapper = await mountVein()
    await tapCard(wrapper)
    await button(wrapper, '別の人にする').trigger('click')
    expect(wrapper.findComponent(NfcStatusStub).exists()).toBe(true)
  })

  it('血圧測定に戻る で close を出す', async () => {
    const wrapper = await mountVein()
    await button(wrapper, '血圧測定に戻る').trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  describe('社員番号のキーパッド (Refs ippoan/alc-app#436)', () => {
    it('カードの枠と並べて出し、入力欄は input 要素にしない (端末のキーボードを出さない)', async () => {
      const wrapper = await mountVein()
      expect(wrapper.findComponent(NfcStatusStub).exists()).toBe(true)
      expect(wrapper.find('[data-testid="code-display"]').exists()).toBe(true)
      expect(wrapper.find('input').exists()).toBe(false)
      expect(button(wrapper, '決定').attributes('disabled')).toBeDefined()
    })

    it('数字を打つ・1 文字消す・全部消す', async () => {
      const wrapper = await mountVein()
      await press(wrapper, '1', '2', '3', '4', '5', '6', '7', '8', '9', '0')
      expect(display(wrapper)).toBe('1234567890')
      await press(wrapper, 'back')
      expect(display(wrapper)).toBe('123456789')
      await press(wrapper, 'clear')
      expect(display(wrapper)).toBe('')
    })

    it('決定で測定台の鍵の口から社員番号を引き、登録へ進む', async () => {
      const wrapper = await mountVein()
      await press(wrapper, '0', '4', '2', 'submit')
      await flushPromises()
      expect(getEmployeeByCodeMock).toHaveBeenCalledWith('042', 'bp-station')
      expect(wrapper.text()).toContain('テスト花子さん')
      await button(wrapper, '指静脈を登録').trigger('click')
      await flushPromises()
      expect(putVeinTemplateMock).toHaveBeenCalledWith('emp-test-2', ['AABBCC', 'AABBCC'], BIOMETRIC_CONSENT_VERSION, 'default')
    })

    it('運行管理者の画面から開いたとき (scope) は、社員番号と保存を席の鍵の口で送り、閉じる文言を替えられる', async () => {
      const wrapper = await mountVein({ scope: 'manager-device', closeLabel: '運行管理者の画面に戻る' })
      expect(wrapper.text()).toContain('運行管理者の画面に戻る')
      expect(wrapper.text()).not.toContain('血圧測定に戻る')
      await press(wrapper, '0', '4', '2', 'submit')
      await flushPromises()
      expect(getEmployeeByCodeMock).toHaveBeenCalledWith('042', 'manager-device')
      await button(wrapper, '指静脈を登録').trigger('click')
      await flushPromises()
      expect(putVeinTemplateMock).toHaveBeenCalledWith('emp-test-2', ['AABBCC', 'AABBCC'], BIOMETRIC_CONSENT_VERSION, 'manager-device')
    })

    it('見つからない (404) ときは番号の未登録を出し、入力は残す', async () => {
      getEmployeeByCodeMock.mockRejectedValueOnce(Object.assign(new Error('API エラー (404): employee_not_found'), { status: 404 }))
      const wrapper = await mountVein()
      await press(wrapper, '9', '9', 'submit')
      await flushPromises()
      expect(wrapper.find('.text-red-600').text()).toBe(employeeNotFoundByCode('99'))
      expect(display(wrapper)).toBe('99')
    })

    it('測定台の鍵が取れなかった失敗は「未登録」にせず、その文言をそのまま出す', async () => {
      getEmployeeByCodeMock.mockRejectedValueOnce(new Error(BP_STATION_DEVICE_AUTH_FAILED_MESSAGE))
      const wrapper = await mountVein()
      await press(wrapper, '1', 'submit')
      await flushPromises()
      expect(wrapper.find('.text-red-600').text()).toBe(BP_STATION_DEVICE_AUTH_FAILED_MESSAGE)
    })

    it('別の人にする で入力も消える', async () => {
      const wrapper = await mountVein()
      await press(wrapper, '7', 'submit')
      await flushPromises()
      await button(wrapper, '別の人にする').trigger('click')
      expect(display(wrapper)).toBe('')
    })
  })

  describe('登録の直後に照合を試す (Refs ippoan/alc-app#738)', () => {
    const EMP = (id: string, name: string) => ({ id, name }) as never

    async function registered(props: Record<string, unknown> = {}) {
      const wrapper = await mountVein(props)
      await tapCard(wrapper)
      await button(wrapper, '指静脈を登録').trigger('click')
      await flushPromises()
      return wrapper
    }

    it('点呼と同じ照合を、ボタンだけで動く 1:N として設定する (scope はそのまま)', async () => {
      await mountVein({ scope: 'manager-device' })
      const opts = identifyOpts!
      expect(opts.scope).toBe('manager-device')
      expect(opts.label).toBe('enroll-try')
      expect(opts.isIdle()).toBe(false)
      expect(opts.expectedEmployeeId).toBeUndefined()
      expect(opts.missMessage).toBe('一致する人がいませんでした。指を置き直してもう一度試してください')
      expect(opts.pendingMessage('テスト太郎')).toBe('テスト太郎さんの記録は、まだ承認待ちです。承認されると照合に使えます')
      expect(opts.pendingMessage(null)).toBe('この人さんの記録は、まだ承認待ちです。承認されると照合に使えます')
    })

    it('登録できた段にボタンが出て、押すと sync (すぐ) → identify の順に呼ぶ', async () => {
      const wrapper = await mountVein()
      expect(wrapper.find('[data-testid="vein-try"]').exists()).toBe(false)
      await tapCard(wrapper)
      expect(wrapper.find('[data-testid="vein-try"]').exists()).toBe(false)
      await button(wrapper, '指静脈を登録').trigger('click')
      await flushPromises()
      await wrapper.find('[data-testid="vein-try"]').trigger('click')
      await flushPromises()
      expect(identifySync).toHaveBeenCalledWith()
      expect(identifyCalls).toEqual(['sync', 'identify'])
    })

    it('登録した本人と一致したら緑で層を添えて出し、onEmployee は null を返して API を呼ばない', async () => {
      const wrapper = await registered()
      getEmployeeByNfcIdMock.mockClear()
      putVeinTemplateMock.mockClear()
      identifyRun.mockImplementationOnce(async () => {
        expect(await identifyOpts!.onEmployee(EMP('emp-test-1', 'テスト太郎'), 'FV')).toBeNull()
      })
      await wrapper.find('[data-testid="vein-try"]').trigger('click')
      await flushPromises()
      const result = wrapper.find('[data-testid="vein-try-result"]')
      expect(result.text()).toBe('テスト太郎さんとして照合できました(静脈)')
      expect(result.classes()).toContain('text-green-700')
      expect(getEmployeeByNfcIdMock).not.toHaveBeenCalled()
      expect(getEmployeeByCodeMock).not.toHaveBeenCalled()
      expect(putVeinTemplateMock).not.toHaveBeenCalled()
      expect(wrapper.emitted('close')).toBeUndefined()
      // 画面は登録できた段のまま
      expect(wrapper.text()).toContain('指静脈を登録しました')
    })

    it('層は FP なら「指紋互換」、null なら付けない', async () => {
      const wrapper = await registered()
      identifyOpts!.onEmployee(EMP('emp-test-1', 'テスト太郎'), 'FP')
      await nextTick()
      expect(wrapper.find('[data-testid="vein-try-result"]').text()).toBe('テスト太郎さんとして照合できました(指紋互換)')
      identifyOpts!.onEmployee(EMP('emp-test-1', 'テスト太郎'), null)
      await nextTick()
      expect(wrapper.find('[data-testid="vein-try-result"]').text()).toBe('テスト太郎さんとして照合できました')
    })

    it('★ 承認待ちの本人で当たったら、承認待ちのまま試したと添えて緑で出す。モジュールの記録は消さない (Refs ippoan/alc-app#738)', async () => {
      veinSyncClear.mockClear()
      const wrapper = await registered()
      expect(await identifyOpts!.onPending!('emp-test-1', 'テスト太郎', 'FV')).toBeNull()
      await nextTick()
      const result = wrapper.find('[data-testid="vein-try-result"]')
      expect(result.text()).toBe('テスト太郎さんとして照合できました(静脈)(承認待ちのまま試しました。点呼で使えるのは承認の後です)')
      expect(result.classes()).toContain('text-green-700')
      // 試しは表示だけ: 承認・削除・打刻などの API もモジュールの消去も呼ばない
      expect(veinSyncClear).not.toHaveBeenCalled()
      // 対応表は承認待ち (approved:false) のまま: 書き換えも削除もしない
      expect(putVeinModuleEntryMock).not.toHaveBeenCalled()
      expect(deleteVeinModuleEntryMock).not.toHaveBeenCalled()
      expect(putVeinTemplateMock).toHaveBeenCalledTimes(1)
      expect(wrapper.emitted('close')).toBeUndefined()
      // 名前が引けなくても出す
      identifyOpts!.onPending!('emp-test-1', null, null)
      await nextTick()
      expect(wrapper.find('[data-testid="vein-try-result"]').text()).toBe('この人さんとして照合できました(承認待ちのまま試しました。点呼で使えるのは承認の後です)')
    })

    it('別の人の承認待ちで当たったら、今までどおり承認待ちの理由を返す (結果は出さない)', async () => {
      const wrapper = await registered()
      expect(identifyOpts!.onPending!('emp-test-other', '別人 次郎', 'FV')).toBe('別人 次郎さんの記録は、まだ承認待ちです。承認されると照合に使えます')
      expect(identifyOpts!.onPending!('emp-test-other', null, 'FV')).toBe('この人さんの記録は、まだ承認待ちです。承認されると照合に使えます')
      await nextTick()
      expect(wrapper.find('[data-testid="vein-try-result"]').exists()).toBe(false)
    })

    it('別の人と一致したら赤で出す', async () => {
      const wrapper = await registered()
      expect(identifyOpts!.onEmployee(EMP('emp-test-other', '別人 次郎'), 'FV')).toBeNull()
      await nextTick()
      const result = wrapper.find('[data-testid="vein-try-result"]')
      expect(result.text()).toBe('別の人(別人 次郎さん)と一致しました')
      expect(result.classes()).toContain('text-red-600')
    })

    it('照合を始めるときに前の結果を消す (onStart)', async () => {
      const wrapper = await registered()
      identifyOpts!.onEmployee(EMP('emp-test-1', 'テスト太郎'), 'FV')
      await nextTick()
      identifyOpts!.onStart!()
      await nextTick()
      expect(wrapper.find('[data-testid="vein-try-result"]').exists()).toBe(false)
    })

    it('照合の失敗 (error) は赤で出す', async () => {
      const wrapper = await registered()
      identifyState.error.value = '一致する人がいませんでした。指を置き直してもう一度試してください'
      await nextTick()
      const err = wrapper.find('[data-testid="vein-try-error"]')
      expect(err.text()).toBe('一致する人がいませんでした。指を置き直してもう一度試してください')
      expect(err.classes()).toContain('text-red-600')
    })

    it('照合中はボタンが押せず「指を置いてください…」、撮り直しで「もう一度置いてください」。終われば戻る', async () => {
      resetReloadContext()
      const wrapper = await registered()
      let finish!: () => void
      identifyRun.mockImplementationOnce(() => new Promise<void>((r) => { finish = r }))
      const { isDeviceBusy } = useKioskScreen()
      await wrapper.find('[data-testid="vein-try"]').trigger('click')
      await flushPromises()
      const btn = () => wrapper.find('[data-testid="vein-try"]')
      expect(btn().attributes('disabled')).toBeDefined()
      expect(btn().text()).toBe('指を置いてください…')
      expect(isDeviceBusy.value).toBe(true)
      identifyState.again.value = true
      await nextTick()
      expect(btn().text()).toBe('もう一度置いてください')
      finish()
      await flushPromises()
      expect(btn().attributes('disabled')).toBeUndefined()
      expect(btn().text()).toBe('照合を試す')
      expect(isDeviceBusy.value).toBe(false)
    })

    it('次の人へ で結果も失敗の理由も消える', async () => {
      const wrapper = await registered()
      identifyOpts!.onEmployee(EMP('emp-test-1', 'テスト太郎'), 'FV')
      identifyState.error.value = '理由'
      await nextTick()
      await button(wrapper, '次の人へ').trigger('click')
      expect(identifyState.error.value).toBeNull()
      await tapCard(wrapper)
      await button(wrapper, '指静脈を登録').trigger('click')
      await flushPromises()
      expect(wrapper.find('[data-testid="vein-try-result"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="vein-try-error"]').exists()).toBe(false)
    })

    it('別の人にする でも結果が消える', async () => {
      const wrapper = await mountVein()
      await tapCard(wrapper)
      identifyOpts!.onEmployee(EMP('emp-test-1', 'テスト太郎'), 'FV')
      identifyState.error.value = '理由'
      await button(wrapper, '別の人にする').trigger('click')
      expect(identifyState.error.value).toBeNull()
      await tapCard(wrapper)
      await button(wrapper, '指静脈を登録').trigger('click')
      await flushPromises()
      expect(wrapper.find('[data-testid="vein-try-result"]').exists()).toBe(false)
    })
  })

  describe('★ 照合の厳しさ 1 で登録する口 (Refs ippoan/alc-app#745)', () => {
    afterEach(() => { viaModule.on = false })

    it('モジュール経路で「登録のときだけ 2」なら出し、押すと厳しくせずに登録する', async () => {
      viaModule.on = true
      veinSecurity.mockClear()
      const wrapper = await mountVein()
      await tapCard(wrapper)
      const loose = wrapper.find('[data-testid="vein-enroll-loose"]')
      expect(loose.exists()).toBe(true)
      await loose.trigger('click')
      await flushPromises()
      await vi.waitFor(() => expect(wrapper.text()).toContain('TIMEOUT'))
      expect(veinModuleEnroll).toHaveBeenCalled()
      expect(veinSecurity).not.toHaveBeenCalledWith(2)
    })

    it('モジュール経路でなければ出さない', async () => {
      const wrapper = await mountVein()
      await tapCard(wrapper)
      expect(wrapper.find('[data-testid="vein-enroll-loose"]').exists()).toBe(false)
    })
  })
})
