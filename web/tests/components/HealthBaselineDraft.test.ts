import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import HealthBaselineDraft from '~/components/HealthBaselineDraft.vue'
import { createBaseline, getMeasurements } from '~/utils/api'

vi.mock('~/utils/api', () => ({
  getMeasurements: vi.fn(),
  createBaseline: vi.fn(async () => ({})),
}))

const flush = () => new Promise(resolve => setTimeout(resolve, 0))
const NOW = Date.now()
const DAY = 24 * 60 * 60 * 1000

function ms(n: number, v: { systolic?: number; diastolic?: number; temperature?: number }) {
  return Array.from({ length: n }, (_, i) => ({ id: `m-${i}`, status: 'completed', measured_at: new Date(NOW - (i + 1) * DAY).toISOString(), ...v }))
}
const FULL = [...ms(5, { systolic: 130, diastolic: 85 }), ...ms(5, { temperature: 36.4 })]
const BP_ONLY = ms(5, { systolic: 125, diastolic: 82 })
const TEMP_ONLY = ms(5, { temperature: 36.7 })
const SHORT = [...ms(3, { systolic: 130, diastolic: 85 }), ...ms(2, { temperature: 36.4 })]

const EMPLOYEES = [
  { id: 'emp-1', name: '山田太郎' },
  { id: 'emp-2', name: '鈴木花子' },
  { id: 'emp-3', name: '佐藤次郎' },
  { id: 'emp-4', name: '田中三郎' },
  { id: 'emp-5', name: '高橋四郎' },
]
const BY_ID: Record<string, object[]> = { 'emp-1': FULL, 'emp-2': BP_ONLY, 'emp-3': TEMP_ONLY, 'emp-4': SHORT, 'emp-5': SHORT }

function mockMeasurements() {
  vi.mocked(getMeasurements).mockImplementation(async (f) => ({ measurements: BY_ID[f!.employee_id!] ?? [], total: 0, page: 1, per_page: 100 }) as never)
}

async function mountWith(employees = EMPLOYEES) {
  const wrapper = await mountSuspended(HealthBaselineDraft, { props: { employees: employees as never } })
  await flush()
  return wrapper
}
const rowOf = (wrapper: Awaited<ReturnType<typeof mountWith>>, name: string) => wrapper.findAll('[data-testid="draft-row"]').find(r => r.text().includes(name))!

describe('HealthBaselineDraft — 未登録の乗務員の平時の値の候補', () => {
  beforeEach(() => { vi.clearAllMocks(); mockMeasurements() })
  afterEach(() => vi.unstubAllGlobals())

  it('件数を出し、「記録から作る」でその人の測定を 1 回取って候補を出す', async () => {
    const wrapper = await mountWith()
    expect(wrapper.find('[data-testid="draft-count"]').text()).toBe('5')
    await rowOf(wrapper, '山田太郎').find('[data-testid="draft-load"]').trigger('click')
    await flush()
    expect(getMeasurements).toHaveBeenCalledTimes(1)
    expect(getMeasurements).toHaveBeenCalledWith({ employee_id: 'emp-1', per_page: 100 }, 'tenko-monitor')
    const row = rowOf(wrapper, '山田太郎')
    expect(row.find('[data-testid="draft-bp"]').text()).toContain('130/85')
    expect(row.find('[data-testid="draft-bp"]').text()).toContain('(5 回)')
    expect(row.find('[data-testid="draft-temp"]').text()).toContain('36.4℃')
    wrapper.unmount()
  })

  it('取っている間は「作成中...」で押せない。取得に失敗したら文言を出す', async () => {
    let resolve!: (v: unknown) => void
    vi.mocked(getMeasurements).mockImplementationOnce(() => new Promise(r => { resolve = r }) as never)
    const wrapper = await mountWith()
    await rowOf(wrapper, '山田太郎').find('[data-testid="draft-load"]').trigger('click')
    const btn = rowOf(wrapper, '山田太郎').find('[data-testid="draft-load"]')
    expect(btn.text()).toBe('作成中...')
    expect(btn.attributes('disabled')).toBeDefined()
    resolve({ measurements: FULL })
    await flush()

    vi.mocked(getMeasurements).mockRejectedValueOnce(new Error('通信エラー'))
    await rowOf(wrapper, '鈴木花子').find('[data-testid="draft-load"]').trigger('click')
    await flush()
    expect(wrapper.find('[data-testid="draft-error"]').text()).toBe('通信エラー')
    vi.mocked(getMeasurements).mockRejectedValueOnce('x')
    await rowOf(wrapper, '鈴木花子').find('[data-testid="draft-load"]').trigger('click')
    await flush()
    expect(wrapper.find('[data-testid="draft-error"]').text()).toBe('記録の取得エラー')
    expect(rowOf(wrapper, '鈴木花子').find('[data-testid="draft-load"]').text()).toBe('記録から作る')
    wrapper.unmount()
  })

  it('記録が足りない人は回数を出して登録ボタンを出さない。片方だけの人は既定値になる旨を出す', async () => {
    const wrapper = await mountWith()
    await wrapper.find('[data-testid="draft-load-all"]').trigger('click')
    await flush(); await flush()
    const short = rowOf(wrapper, '田中三郎')
    expect(short.find('[data-testid="draft-short"]').text()).toBe('記録が足りません (血圧 3 回・体温 2 回)')
    expect(short.find('[data-testid="draft-register"]').exists()).toBe(false)
    expect(rowOf(wrapper, '鈴木花子').find('[data-testid="draft-temp"]').text()).toContain('体温は既定値 36.5℃ で登録されます (記録 0 回)')
    expect(rowOf(wrapper, '佐藤次郎').find('[data-testid="draft-bp"]').text()).toContain('血圧は既定値 120/80 で登録されます (記録 0 回)')
    wrapper.unmount()
  })

  it('「全員分を作る」は同時 4 件までで全員分を取り、進み具合 n/N を出す', async () => {
    let inFlight = 0
    let peak = 0
    vi.mocked(getMeasurements).mockImplementation(async (f) => {
      inFlight++
      peak = Math.max(peak, inFlight)
      await flush()
      inFlight--
      return { measurements: BY_ID[f!.employee_id!] } as never
    })
    const wrapper = await mountWith()
    await wrapper.find('[data-testid="draft-load-all"]').trigger('click')
    expect(wrapper.find('[data-testid="draft-load-all"]').attributes('disabled')).toBeDefined()
    for (let i = 0; i < 5; i++) await flush()
    expect(getMeasurements).toHaveBeenCalledTimes(5)
    expect(peak).toBe(4)
    expect(wrapper.find('[data-testid="draft-progress"]').text()).toBe('5/5')
    expect(wrapper.find('[data-testid="draft-load-all"]').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })

  it('「この値で登録」は候補の値だけを送り (null は送らない)、行を消して親に知らせる', async () => {
    const wrapper = await mountWith()
    await wrapper.find('[data-testid="draft-load-all"]').trigger('click')
    await flush(); await flush()

    await rowOf(wrapper, '山田太郎').find('[data-testid="draft-register"]').trigger('click')
    await flush()
    expect(createBaseline).toHaveBeenLastCalledWith({ employee_id: 'emp-1', baseline_systolic: 130, baseline_diastolic: 85, baseline_temperature: 36.4 })
    expect(rowOf(wrapper, '山田太郎')).toBeUndefined()
    expect(wrapper.find('[data-testid="draft-count"]').text()).toBe('4')
    expect(wrapper.emitted('registered')).toHaveLength(1)

    await rowOf(wrapper, '鈴木花子').find('[data-testid="draft-register"]').trigger('click')
    await flush()
    expect(createBaseline).toHaveBeenLastCalledWith({ employee_id: 'emp-2', baseline_systolic: 125, baseline_diastolic: 82 })

    await rowOf(wrapper, '佐藤次郎').find('[data-testid="draft-register"]').trigger('click')
    await flush()
    expect(createBaseline).toHaveBeenLastCalledWith({ employee_id: 'emp-3', baseline_temperature: 36.7 })
    wrapper.unmount()
  })

  it('登録中は「登録中...」。登録に失敗したら行を残し、親には知らせない', async () => {
    const wrapper = await mountWith()
    await wrapper.find('[data-testid="draft-load-all"]').trigger('click')
    await flush(); await flush()
    let reject!: (e: unknown) => void
    vi.mocked(createBaseline).mockImplementationOnce(() => new Promise((_, r) => { reject = r }) as never)
    await rowOf(wrapper, '山田太郎').find('[data-testid="draft-register"]').trigger('click')
    expect(rowOf(wrapper, '山田太郎').find('[data-testid="draft-register"]').text()).toBe('登録中...')
    reject(new Error('重複しています'))
    await flush()
    expect(wrapper.find('[data-testid="draft-error"]').text()).toBe('重複しています')
    expect(rowOf(wrapper, '山田太郎')).toBeDefined()
    expect(wrapper.emitted('registered')).toBeUndefined()

    vi.mocked(createBaseline).mockRejectedValueOnce('x')
    await rowOf(wrapper, '山田太郎').find('[data-testid="draft-register"]').trigger('click')
    await flush()
    expect(wrapper.find('[data-testid="draft-error"]').text()).toBe('登録エラー')
    wrapper.unmount()
  })

  it('「表示中の候補をまとめて登録」は確認してから候補のある人だけ登録する', async () => {
    const confirmSpy = vi.fn(() => false)
    vi.stubGlobal('confirm', confirmSpy)
    const wrapper = await mountWith()
    expect(wrapper.find('[data-testid="draft-register-all"]').attributes('disabled')).toBeDefined()
    await wrapper.find('[data-testid="draft-load-all"]').trigger('click')
    await flush(); await flush()

    await wrapper.find('[data-testid="draft-register-all"]').trigger('click')
    expect(confirmSpy).toHaveBeenCalledWith('3 名の平時の値を登録します。よろしいですか')
    expect(createBaseline).not.toHaveBeenCalled()

    confirmSpy.mockReturnValue(true)
    vi.mocked(createBaseline).mockRejectedValueOnce(new Error('失敗'))
    await wrapper.find('[data-testid="draft-register-all"]').trigger('click')
    await flush(); await flush()
    expect(createBaseline).toHaveBeenCalledTimes(3)
    expect(vi.mocked(createBaseline).mock.calls.map(c => c[0].employee_id)).toEqual(['emp-1', 'emp-2', 'emp-3'])
    expect(wrapper.emitted('registered')).toHaveLength(1)
    // 失敗した 1 人と記録の足りない 2 人が残る
    expect(wrapper.find('[data-testid="draft-count"]').text()).toBe('3')

    // 全員失敗なら親に知らせない
    vi.mocked(createBaseline).mockRejectedValueOnce(new Error('失敗'))
    await wrapper.find('[data-testid="draft-register-all"]').trigger('click')
    await flush()
    expect(wrapper.emitted('registered')).toHaveLength(1)
    wrapper.unmount()
  })

  it('未登録の人がいなければその旨を出し、「全員分を作る」は押せない', async () => {
    const wrapper = await mountWith([])
    expect(wrapper.text()).toContain('未登録の乗務員はいません')
    expect(wrapper.find('[data-testid="draft-load-all"]').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })
})
