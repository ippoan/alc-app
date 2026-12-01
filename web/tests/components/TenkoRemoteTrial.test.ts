import { describe, it, expect, vi, beforeEach } from 'vitest'
import { defineComponent } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import TenkoRemoteTrial from '~/components/TenkoRemoteTrial.vue'

// 遠隔点呼の試験: 相手の営業所を選び、受け画面の全画面を試験で開く (営業所の端末の拠点カメラを出す)

const { getTenkoOfficesForSeat, startTrial } = vi.hoisted(() => ({
  getTenkoOfficesForSeat: vi.fn(),
  startTrial: vi.fn(async () => {}),
}))
vi.mock('~/utils/api', () => ({ getTenkoOfficesForSeat }))

const RemoteStub = defineComponent({
  props: { embedded: Boolean },
  setup(_props, { expose }) { expose({ startTrial }) },
  template: '<div data-testid="remote-stub" />',
})
const stubs = { TenkoRemoteAdminView: RemoteStub }

function office(id: string, name: string, deviceIds: string[]) {
  return { id, name, company_id: null, company_name: null, address: null, manager_ids: [], vehicle_ids: [], device_ids: deviceIds, carins_bases: [] }
}

beforeEach(() => {
  vi.clearAllMocks()
})

async function mount() {
  const w = await mountSuspended(TenkoRemoteTrial, { global: { stubs } })
  await flushPromises()
  return w
}

describe('TenkoRemoteTrial', () => {
  it('★ 営業所を選んで始めると、その営業所の名前と端末で受け画面の試験を開く', async () => {
    getTenkoOfficesForSeat.mockResolvedValue({ offices: [office('o1', '本社営業所', ['kiosk-1']), office('o2', '支店', ['kiosk-2', 'kiosk-3'])], vehicles: [], carins_bases: [] })
    const w = await mount()
    expect(w.find('[data-testid="remote-trial-start"]').attributes('disabled')).toBeDefined()

    await w.find('[data-testid="remote-trial-office"]').setValue('o2')
    await w.find('[data-testid="remote-trial-start"]').trigger('click')
    expect(startTrial).toHaveBeenCalledWith('支店', ['kiosk-2', 'kiosk-3'])
    expect(w.find('[data-testid="remote-trial-no-device"]').exists()).toBe(false)
    expect(w.findComponent(RemoteStub).props('embedded')).toBe(true)
  })

  it('営業所が 1 つだけなら最初から選んである', async () => {
    getTenkoOfficesForSeat.mockResolvedValue({ offices: [office('o1', '本社営業所', [])], vehicles: [], carins_bases: [] })
    const w = await mount()
    await w.find('[data-testid="remote-trial-start"]').trigger('click')
    expect(startTrial).toHaveBeenCalledWith('本社営業所', [])
    // 端末の無い営業所は、監視カメラが出ないことを先に書いておく
    expect(w.find('[data-testid="remote-trial-no-device"]').exists()).toBe(true)
  })

  it('選んでいなければ始めない', async () => {
    getTenkoOfficesForSeat.mockResolvedValue({ offices: [office('o1', 'A', []), office('o2', 'B', [])], vehicles: [], carins_bases: [] })
    const w = await mount()
    await w.find('[data-testid="remote-trial-start"]').trigger('click')
    expect(startTrial).not.toHaveBeenCalled()
  })

  it('営業所が無ければそう出す', async () => {
    getTenkoOfficesForSeat.mockResolvedValue({ offices: [], vehicles: [], carins_bases: [] })
    const w = await mount()
    expect(w.find('[data-testid="remote-trial-empty"]').exists()).toBe(true)
  })

  it('一覧を読めなければ理由を出す', async () => {
    getTenkoOfficesForSeat.mockRejectedValue(new Error('403'))
    const w = await mount()
    expect(w.find('[data-testid="remote-trial-error"]').text()).toBe('営業所の一覧を読めませんでした')
  })

  it('「IT点呼の画面に戻る」で close を出す', async () => {
    getTenkoOfficesForSeat.mockResolvedValue({ offices: [], vehicles: [], carins_bases: [] })
    const w = await mount()
    await w.findAll('button').find(b => b.text() === 'IT点呼の画面に戻る')!.trigger('click')
    expect(w.emitted('close')).toHaveLength(1)
  })
})
