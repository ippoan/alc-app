import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import TenkoVehicleEntry from '~/components/TenkoVehicleEntry.vue'

// 車両番号の段 (業務前 二十 ハ)。NFC を読める機体 (CoreS3・Vein Station) の NFC_CARINS を最優先に受け、無い・読めない・一致しないときは入力欄で登録する

// NFC を読める機体の組 (useUsbHub().nfc)。CoreS3 でも Vein Station でも同じ NFC_CARINS が来る
const isConnected = ref(true)
const label = ref<string | null>('CoreS3')
let carinsHandler: ((name: string, args: string[], source: string) => void) | null = null
const offMock = vi.fn()
mockNuxtImport('useUsbHub', () => () => ({
  nfc: {
    isConnected,
    label,
    onEvent: (cb: (name: string, args: string[], source: string) => void) => {
      carinsHandler = cb
      return offMock
    },
  },
}))

const getVehicleCandidates = vi.fn()
vi.mock('~/utils/api', () => ({
  getVehicleCandidates: (...args: unknown[]) => getVehicleCandidates(...args),
}))

/** 親の v-model と同じく、update:modelValue を props に戻す (入力欄とテンキーが同じ値を打つため) */
async function mountEntry(props: { modelValue?: string, manualRequired?: boolean, sessionId?: string, preview?: boolean, sideBySide?: boolean } = {}) {
  let w: Awaited<ReturnType<typeof mountSuspended>>
  w = await mountSuspended(TenkoVehicleEntry, {
    props: { modelValue: '', ...props, 'onUpdate:modelValue': (v: string) => w.setProps({ modelValue: v }) },
  })
  return w
}

const input = (w: Awaited<ReturnType<typeof mountEntry>>) => w.find('[data-testid="vehicle-number-input"]')

describe('TenkoVehicleEntry', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    isConnected.value = true
    label.value = 'CoreS3'
    carinsHandler = null
  })

  it('★ CoreS3 がつながっていれば車検証の案内を出し、テンキーと入力欄も最初から並べる', async () => {
    const w = await mountEntry({ modelValue: '予定の車', sessionId: 's-1' })
    expect(w.text()).toContain('電子車検証を CoreS3 にかざすか、下で車両番号を選んでください')
    expect(w.find('[data-testid="vehicle-keypad"]').exists()).toBe(true)
    expect((input(w).element as HTMLInputElement).value).toBe('予定の車')
    w.unmount()
  })

  it('★ Vein Station がつながっていれば、Vein Station にかざす案内を出し、読めた管理番号で submit する', async () => {
    label.value = 'Vein Station'
    const w = await mountEntry()
    expect(w.text()).toContain('電子車検証を Vein Station にかざすか')
    carinsHandler!('NFC_CARINS', ['mgno=CERT-V', 'carid=ID-V'], 'vein-station')
    expect(w.emitted('submit')![0]).toEqual([{ carins_cert_no: 'CERT-V' }])
    w.unmount()
  })

  it('★ 車検証の管理番号が読めたら carins_cert_no で submit する', async () => {
    const w = await mountEntry()
    carinsHandler!('NFC_CARINS', ['mgno=CERT-1', 'carid=ID-1'], 'cores3')
    expect(w.emitted('submit')![0]).toEqual([{ carins_cert_no: 'CERT-1' }])
    w.unmount()
  })

  it('NFC_CARINS 以外のイベントは無視する', async () => {
    const w = await mountEntry()
    carinsHandler!('NFC_LICENSE', ['mgno=CERT-1'], 'cores3')
    expect(w.emitted('submit')).toBeUndefined()
    w.unmount()
  })

  it('★ 読み取り失敗 (rc=) や管理番号の無い古いファームは、案内を出して入力欄を開く。submit しない', async () => {
    const w = await mountEntry()
    carinsHandler!('NFC_CARINS', ['rc=12'], 'cores3')
    await w.vm.$nextTick()
    expect(w.find('[data-testid="carins-read-error"]').exists()).toBe(true)
    expect(input(w).exists()).toBe(true)
    expect(w.emitted('submit')).toBeUndefined()

    // もう一度かざして読めれば、案内は消える
    carinsHandler!('NFC_CARINS', ['mgno=CERT-2'], 'cores3')
    await w.vm.$nextTick()
    expect(w.find('[data-testid="carins-read-error"]').exists()).toBe(false)
    expect(w.emitted('submit')![0]).toEqual([{ carins_cert_no: 'CERT-2' }])

    carinsHandler!('NFC_CARINS', [], 'cores3')
    await w.vm.$nextTick()
    expect(w.find('[data-testid="carins-read-error"]').exists()).toBe(true)
    w.unmount()
  })

  it('★ サーバーが車検証を見つけられなかった (manualRequired) ときは、車両番号を入力するよう案内する', async () => {
    const w = await mountEntry()
    expect(w.find('[data-testid="carins-not-matched"]').exists()).toBe(false)
    await w.setProps({ manualRequired: true })
    expect(w.find('[data-testid="carins-not-matched"]').exists()).toBe(true)
    expect(input(w).exists()).toBe(true)
    // 読み取り失敗の案内が出ているときはそちらだけ
    carinsHandler!('NFC_CARINS', ['rc=12'], 'cores3')
    await w.vm.$nextTick()
    expect(w.find('[data-testid="carins-read-error"]').exists()).toBe(true)
    expect(w.find('[data-testid="carins-not-matched"]').exists()).toBe(false)
    w.unmount()
  })

  it('★ NFC を読める機体がつながっていなければ、車検証の案内なしで入力欄を最初から出す(初期値は親が持つ)', async () => {
    isConnected.value = false
    const w = await mountEntry({ modelValue: '予定の車' })
    expect(w.text()).not.toContain('かざしてください')
    expect((input(w).element as HTMLInputElement).value).toBe('予定の車')
    w.unmount()
  })

  it('入力すると update:modelValue、登録で vehicle_number を trim して submit する', async () => {
    isConnected.value = false
    const w = await mountEntry({ modelValue: '  ' })
    const button = w.find('[data-testid="submit-vehicle-number"]')
    // 空(空白だけ)では押せない・Enter でも送られない
    expect(button.attributes('disabled')).toBeDefined()
    await input(w).trigger('keyup.enter')
    await button.trigger('click')
    expect(w.emitted('submit')).toBeUndefined()

    await input(w).setValue('品川 100 あ 12-34')
    expect(w.emitted('update:modelValue')![0]).toEqual(['品川 100 あ 12-34'])

    await w.setProps({ modelValue: ' 品川 100 あ 12-34 ' })
    expect(w.find('[data-testid="submit-vehicle-number"]').attributes('disabled')).toBeUndefined()
    await w.find('[data-testid="submit-vehicle-number"]').trigger('click')
    // 初期値 (空白) から打ち直したので、打った値も vehicle_number_typed で送る
    expect(w.emitted('submit')![0]).toEqual([{ vehicle_number: '品川 100 あ 12-34', vehicle_number_typed: '品川 100 あ 12-34' }])
    await input(w).trigger('keyup.enter')
    expect(w.emitted('submit')![1]).toEqual([{ vehicle_number: '品川 100 あ 12-34', vehicle_number_typed: '品川 100 あ 12-34' }])
    w.unmount()
  })

  it('unmount でイベントの購読を解除する', async () => {
    const w = await mountEntry()
    expect(offMock).not.toHaveBeenCalled()
    w.unmount()
    expect(offMock).toHaveBeenCalledTimes(1)
  })

  describe('テンキーと候補 (sessionId を渡したとき)', () => {
    const SAGA = { vehicle_number: '佐賀 100 あ 7601', carins_cert_no: 'CERT-1', office_name: '佐賀営業所', company_name: null, linked: true, device_office: true }
    const GROUP = { vehicle_number: '長崎 100 か 7601', carins_cert_no: null, office_name: '本社', company_name: 'グループ運輸', linked: true, device_office: false }
    const LOOSE = { vehicle_number: '福岡 100 さ 1760', carins_cert_no: null, office_name: null, company_name: null, linked: false, device_office: false }
    const press = async (w: Awaited<ReturnType<typeof mountEntry>>, keys: string) => {
      for (const k of keys) await w.find(`[data-key="${k}"]`).trigger('click')
      await flushPromises()
    }
    const cards = (w: Awaited<ReturnType<typeof mountEntry>>) => w.findAll('[data-testid="vehicle-candidate"]')

    beforeEach(() => {
      isConnected.value = false
      getVehicleCandidates.mockReset()
    })

    it('★ 打った数字で候補を引き、紐づいていない車両は色を変えて「営業所が未設定」と出す。決定のキーは出さない', async () => {
      getVehicleCandidates.mockResolvedValue([SAGA, GROUP, LOOSE])
      const w = await mountEntry({ sessionId: 'sess-1' })
      expect(w.find('[data-testid="vehicle-keypad"]').exists()).toBe(true)
      expect(w.find('[data-key="submit"]').exists()).toBe(false)
      await press(w, '76')
      expect(getVehicleCandidates).toHaveBeenLastCalledWith('sess-1', '76')
      expect(cards(w).map(c => c.text())).toEqual([
        '佐賀 100 あ 7601佐賀営業所', '長崎 100 か 7601グループ運輸 本社', '福岡 100 さ 1760営業所が未設定',
      ])
      expect(cards(w)[2]!.classes()).toContain('bg-amber-50')
      expect(cards(w)[0]!.classes()).not.toContain('bg-amber-50')
      expect(w.text()).toContain('候補から選ぶか、車両番号を入力')
      // 入力欄にも同じ値が出る (テンキーと入力欄は 1 つ)
      expect((input(w).element as HTMLInputElement).value).toBe('76')
      w.unmount()
    })

    it('★ 車検証から出た候補は管理番号で、ほかは車両番号で submit する', async () => {
      getVehicleCandidates.mockResolvedValue([SAGA, LOOSE])
      const w = await mountEntry({ sessionId: 'sess-1' })
      await press(w, '76')
      await cards(w)[0]!.trigger('click')
      await cards(w)[1]!.trigger('click')
      // 打った番号 (76) も一緒に送る
      expect(w.emitted('submit')).toEqual([
        [{ carins_cert_no: 'CERT-1', vehicle_number_typed: '76' }],
        [{ vehicle_number: '福岡 100 さ 1760', vehicle_number_typed: '76' }],
      ])
      w.unmount()
    })

    it('当たらなければ空の案内、読めなければ失敗の案内。消すと候補も消える', async () => {
      getVehicleCandidates.mockResolvedValueOnce([])
      const w = await mountEntry({ sessionId: 'sess-1' })
      await press(w, '9')
      // 1 桁では引かず、もう 1 桁打つよう案内する
      expect(getVehicleCandidates).not.toHaveBeenCalled()
      expect(w.find('[data-testid="vehicle-candidates-more"]').text()).toContain('2 桁以上打つと候補が出ます')
      await press(w, '9')
      expect(getVehicleCandidates).toHaveBeenLastCalledWith('sess-1', '99')
      expect(w.find('[data-testid="vehicle-candidates-empty"]').exists()).toBe(true)
      getVehicleCandidates.mockRejectedValueOnce(new Error('x'))
      await press(w, '9')
      expect(w.find('[data-testid="vehicle-candidates-error"]').exists()).toBe(true)
      expect(w.find('[data-testid="vehicle-candidates-empty"]').exists()).toBe(false)
      await w.find('[data-key="clear"]').trigger('click')
      await flushPromises()
      expect(cards(w)).toHaveLength(0)
      expect(w.find('[data-testid="vehicle-candidates-error"]').exists()).toBe(false)
      w.unmount()
    })

    it('古い応答は捨てる (後から打った数字の候補を出す)', async () => {
      let resolveFirst: (v: unknown) => void = () => {}
      getVehicleCandidates
        .mockImplementationOnce(() => new Promise((r) => { resolveFirst = r }))
        .mockRejectedValueOnce(new Error('late'))
        .mockResolvedValueOnce([LOOSE])
      const w = await mountEntry({ sessionId: 'sess-1' })
      await w.find('[data-key="1"]').trigger('click')
      await w.find('[data-key="7"]').trigger('click')
      await w.find('[data-key="6"]').trigger('click')
      await w.find('[data-key="0"]').trigger('click')
      await flushPromises()
      resolveFirst([SAGA])
      await flushPromises()
      expect(cards(w).map(c => c.text())).toEqual(['福岡 100 さ 1760営業所が未設定'])
      expect(w.find('[data-testid="vehicle-candidates-error"]').exists()).toBe(false)
      w.unmount()
    })

    describe('★ 候補が 1 件なら「登録して次へ」でその候補を使い、打った番号も送る', () => {
      const submitBtn = (w: Awaited<ReturnType<typeof mountEntry>>) => w.find('[data-testid="submit-vehicle-number"]')

      it('車検証から出た 1 件は管理番号で、そうでない 1 件は候補の車両番号で送る (Enter も同じ)', async () => {
        getVehicleCandidates.mockResolvedValueOnce([SAGA]).mockResolvedValueOnce([LOOSE])
        const w = await mountEntry({ sessionId: 'sess-1' })
        await press(w, '76')
        await submitBtn(w).trigger('click')
        expect(w.emitted('submit')![0]).toEqual([{ carins_cert_no: 'CERT-1', vehicle_number_typed: '76' }])
        await press(w, '0')
        await input(w).trigger('keyup.enter')
        expect(w.emitted('submit')![1]).toEqual([{ vehicle_number: '福岡 100 さ 1760', vehicle_number_typed: '760' }])
        w.unmount()
      })

      it('0 件・2 件以上は打った値で送る', async () => {
        getVehicleCandidates.mockResolvedValueOnce([]).mockResolvedValueOnce([SAGA, GROUP])
        const w = await mountEntry({ sessionId: 'sess-1' })
        await press(w, '99')
        await submitBtn(w).trigger('click')
        expect(w.emitted('submit')![0]).toEqual([{ vehicle_number: '99', vehicle_number_typed: '99' }])
        await press(w, '1')
        expect(cards(w)).toHaveLength(2)
        await submitBtn(w).trigger('click')
        expect(w.emitted('submit')![1]).toEqual([{ vehicle_number: '991', vehicle_number_typed: '991' }])
        w.unmount()
      })

      it('候補の取得に失敗したら打った値で送る', async () => {
        getVehicleCandidates.mockRejectedValueOnce(new Error('x'))
        const w = await mountEntry({ sessionId: 'sess-1' })
        await press(w, '76')
        expect(w.find('[data-testid="vehicle-candidates-error"]').exists()).toBe(true)
        await submitBtn(w).trigger('click')
        expect(w.emitted('submit')![0]).toEqual([{ vehicle_number: '76', vehicle_number_typed: '76' }])
        w.unmount()
      })

      it('★ 引き直し中に押すと、古い 1 件ではなく打った値で送る', async () => {
        let resolveSecond: (v: unknown) => void = () => {}
        getVehicleCandidates
          .mockResolvedValueOnce([SAGA])
          .mockImplementationOnce(() => new Promise((r) => { resolveSecond = r }))
        const w = await mountEntry({ sessionId: 'sess-1' })
        await press(w, '37')
        expect(cards(w)).toHaveLength(1)
        // 「3728」と打った直後 (引き直しの応答がまだ) に押す
        await input(w).setValue('3728')
        await submitBtn(w).trigger('click')
        expect(w.emitted('submit')![0]).toEqual([{ vehicle_number: '3728', vehicle_number_typed: '3728' }])
        // 引き直しが終われば、その 1 件で送る
        resolveSecond([LOOSE])
        await flushPromises()
        await submitBtn(w).trigger('click')
        expect(w.emitted('submit')!.at(-1)).toEqual([{ vehicle_number: '福岡 100 さ 1760', vehicle_number_typed: '3728' }])
        w.unmount()
      })

      it('★ 初期値 (予定の車両番号) のまま押すと typed を付けない。打ち直すと付く', async () => {
        getVehicleCandidates.mockResolvedValue([])
        const w = await mountEntry({ sessionId: 'sess-1', modelValue: ' 予定 100 あ 12 ' })
        await submitBtn(w).trigger('click')
        expect(w.emitted('submit')![0]).toEqual([{ vehicle_number: '予定 100 あ 12' }])
        await w.find('[data-key="clear"]').trigger('click')
        await press(w, '3728')
        await submitBtn(w).trigger('click')
        expect(w.emitted('submit')![1]).toEqual([{ vehicle_number: '3728', vehicle_number_typed: '3728' }])
        w.unmount()
      })

      it('何も打たずに候補を押す・車検証をかざすときは typed を付けない。打ってからかざすと付く', async () => {
        isConnected.value = true
        const w = await mountEntry({ sessionId: 'sess-1', modelValue: '予定の車' })
        carinsHandler!('NFC_CARINS', ['mgno=CERT-9'], 'cores3')
        expect(w.emitted('submit')![0]).toEqual([{ carins_cert_no: 'CERT-9' }])
        getVehicleCandidates.mockResolvedValueOnce([GROUP])
        await input(w).setValue('予定の車 7601')
        await flushPromises()
        carinsHandler!('NFC_CARINS', ['mgno=CERT-9'], 'cores3')
        expect(w.emitted('submit')![1]).toEqual([{ carins_cert_no: 'CERT-9', vehicle_number_typed: '予定の車 7601' }])
        // 初期値に戻して候補を押せば typed は付かない
        await input(w).setValue('予定の車')
        await flushPromises()
        w.vm.$.setupState.pick(GROUP)
        expect(w.emitted('submit')![2]).toEqual([{ vehicle_number: '長崎 100 か 7601' }])
        w.unmount()
      })
    })

    it('sessionId が無ければテンキーを出さず、入力欄だけ', async () => {
      const w = await mountEntry()
      expect(w.find('[data-testid="vehicle-keypad"]').exists()).toBe(false)
      expect(input(w).exists()).toBe(true)
      expect(w.text()).toContain('車両番号')
      w.unmount()
    })
  })
})

describe('TenkoVehicleEntry 画面確認 (preview)', () => {
  it('打った数字で見本の候補を絞り込み、サーバーには聞かない', async () => {
    getVehicleCandidates.mockReset()
    const w = await mountEntry({ sessionId: 'preview-session', preview: true })
    const labels = () => w.findAll('[data-testid="vehicle-candidate"]').map(b => b.find('span').text())
    expect(labels()).toEqual([])
    await input(w).setValue('76')
    await flushPromises()
    expect(labels()).toEqual(['見本 100 あ 7601', '見本 100 い 7602', '見本 130 う 7610', '見本 800 え 1760'])
    // 手で車両番号まで打っても、最後の数字で絞る
    await input(w).setValue('見本 100 あ 7601')
    await flushPromises()
    expect(labels()).toEqual(['見本 100 あ 7601'])
    // 見本でも 1 件ならその候補で登録する
    await w.find('[data-testid="submit-vehicle-number"]').trigger('click')
    expect(w.emitted('submit')![0]).toEqual([{ vehicle_number: '見本 100 あ 7601', vehicle_number_typed: '見本 100 あ 7601' }])
    await input(w).setValue('99')
    await flushPromises()
    expect(w.find('[data-testid="vehicle-candidates-empty"]').exists()).toBe(true)
    expect(getVehicleCandidates).not.toHaveBeenCalled()
  })

  it('sideBySide なら入力欄とテンキーを左、候補と登録を右に並べる (既定は縦)', async () => {
    const col = await mountEntry({ sessionId: 's' })
    expect(col.find('[data-testid="vehicle-entry"]').classes()).toContain('flex-col')
    getVehicleCandidates.mockResolvedValue([{ vehicle_number: '品川 1', carins_cert_no: null, office_name: null, company_name: null, linked: true, device_office: true }])
    const side = await mountEntry({ sessionId: 's', sideBySide: true })
    expect(side.find('[data-testid="vehicle-entry"]').classes()).toContain('grid-cols-2')
    await input(side).setValue('12')
    await flushPromises()
    expect(side.find('[data-testid="vehicle-candidate"]').classes()).toContain('py-2')
    // 候補の枠は左と同じ高さに伸ばし (中だけ流れる)、縦並びでは高さを決めておく。どちらも登録のボタンは枠の下
    expect(side.find('[data-testid="vehicle-candidates"]').classes()).toContain('flex-1')
    expect(col.find('[data-testid="vehicle-candidates"]').classes()).toContain('h-56')
    // テンキーを出さない (セッションが無い) ときは並べない
    const noKeypad = await mountEntry({ sideBySide: true })
    expect(noKeypad.find('[data-testid="vehicle-entry"]').classes()).toContain('flex-col')
  })
})
