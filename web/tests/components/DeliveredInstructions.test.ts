import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import DeliveredInstructions from '~/components/DeliveredInstructions.vue'

// 運転者に伝えた指示事項の一覧 (Refs ippoan/alc-app#1317)
vi.mock('~/utils/api', async importOriginal => ({
  apiErrorMessage: (await importOriginal<typeof import('~/utils/api')>()).apiErrorMessage,
  listTenkoRecords: vi.fn(),
  getEmployees: vi.fn(),
}))
const recovered = ref(0)
mockNuxtImport('useManagerDeviceToken', () => () => ({ managerJwtRecoveredCount: recovered }))

import { listTenkoRecords, getEmployees } from '~/utils/api'
import { formatJst } from '~/utils/cam-clips'

const AT = '2026-12-28T00:00:00Z'
const rec = (id: string, over: object = {}) => ({
  id, employee_name: '架空 一郎', tenko_type: 'pre_operation', tenko_method: '遠隔点呼', instruction: '雪道に注意',
  instruction_confirmed_at: AT, started_at: AT, recorded_at: AT, ...over,
})
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const page = (records: object[], total = records.length) => ({ records, total, page: 1, per_page: 50 }) as any
const id = (name: string) => `[data-testid="delivered-${name}"]`
const stubs = { EmployeeSearchSelect: { name: 'EmployeeSearchSelect', props: ['modelValue', 'employees'], emits: ['update:modelValue'], template: '<div />' } }
async function mount() {
  const w = await mountSuspended(DeliveredInstructions, { global: { stubs } })
  await flushPromises()
  return w
}

describe('DeliveredInstructions', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-27T15:30:00Z') })
    vi.mocked(listTenkoRecords).mockReset().mockResolvedValue(page([]))
    vi.mocked(getEmployees).mockReset().mockResolvedValue([])
  })
  afterEach(() => { vi.useRealTimers() })

  it('★ 日本時間の今日までの 30 日の、指示事項のある記録だけを引き、点呼・乗務員・種別・文・確認した時刻を出す', async () => {
    vi.mocked(listTenkoRecords).mockResolvedValue(page([
      rec('1'),
      rec('2', { tenko_method: '自動点呼', tenko_type: 'post_operation', started_at: null, recorded_at: '2026-12-27T00:00:00Z', instruction_confirmed_at: null }),
    ]))
    const w = await mount()
    expect(listTenkoRecords).toHaveBeenCalledWith({
      with_instruction: true, employee_id: '', date_from: '2026-11-29T00:00:00+09:00', date_to: '2026-12-28T23:59:59+09:00', page: 1, per_page: 50,
    }, 'tenko-monitor')
    expect(w.findAll(id('row')).map(r => r.findAll('td').map(c => c.text()))).toEqual([
      [formatJst(AT), '架空 一郎', '遠隔点呼業務前', '雪道に注意', formatJst(AT)],
      [formatJst('2026-12-27T00:00:00Z'), '架空 一郎', '自動点呼業務後', '雪道に注意', '未確認'],
    ])
    expect(w.find(id('count')).text()).toBe('2 件中 2 件')
    expect(w.find(id('more')).exists()).toBe(false)
    w.unmount()
  })

  it('★ 続きを足し、日付か乗務員を変えたら 1 ページ目から引き直す。日付を消せば絞らない', async () => {
    vi.mocked(listTenkoRecords).mockResolvedValueOnce(page([rec('1')], 2)).mockResolvedValueOnce(page([rec('2')], 2))
    const w = await mount()
    await w.find(id('more')).trigger('click')
    await flushPromises()
    expect(vi.mocked(listTenkoRecords).mock.lastCall![0]!.page).toBe(2)
    expect(w.findAll(id('row'))).toHaveLength(2)
    w.findComponent({ name: 'EmployeeSearchSelect' }).vm.$emit('update:modelValue', 'e1')
    await flushPromises()
    expect(vi.mocked(listTenkoRecords).mock.lastCall![0]).toMatchObject({ employee_id: 'e1', page: 1 })
    expect(w.find(id('empty')).text()).toBe('この条件の記録はありません')
    await w.find(id('from')).setValue('')
    await w.find(id('to')).setValue('')
    await flushPromises()
    expect(vi.mocked(listTenkoRecords).mock.lastCall![0]).toMatchObject({ date_from: '', date_to: '' })
    w.unmount()
  })

  it('条件を変えた後に届いた前の条件の応答 (成功・失敗とも) は捨てる', async () => {
    const late: { resolve: (v: unknown) => void, reject: (e: Error) => void }[] = []
    const wait = () => new Promise<never>((resolve, reject) => { late.push({ resolve: resolve as (v: unknown) => void, reject }) })
    vi.mocked(listTenkoRecords).mockImplementationOnce(wait).mockImplementationOnce(wait).mockResolvedValueOnce(page([rec('3', { instruction: '三回目' })]))
    const w = await mount()
    expect(w.find(id('empty')).text()).toBe('読み込み中…')
    await w.find(id('from')).setValue('2026-12-01')
    await w.find(id('from')).setValue('2026-12-02')
    await flushPromises()
    late[0]!.resolve(page([rec('1')]))
    late[1]!.reject(new Error('403'))
    await flushPromises()
    expect(w.findAll(id('row'))).toHaveLength(1)
    expect(w.text()).toContain('三回目')
    expect(w.find(id('error')).exists()).toBe(false)
    w.unmount()
  })

  it('失敗したら理由を出し、席の鍵が取れたら引き直す。乗務員の一覧が取れなくても記録は出す', async () => {
    vi.mocked(listTenkoRecords).mockRejectedValueOnce(new Error('席の鍵が取れません')).mockRejectedValueOnce('x').mockResolvedValue(page([rec('1')]))
    vi.mocked(getEmployees).mockRejectedValue(new Error('403'))
    const w = await mount()
    expect(w.find(id('error')).text()).toBe('席の鍵が取れません')
    recovered.value++
    await flushPromises()
    expect(w.find(id('error')).text()).toBe('伝えた指示事項の取得エラー')
    recovered.value++
    await flushPromises()
    expect(w.find(id('error')).exists()).toBe(false)
    expect(w.findAll(id('row'))).toHaveLength(1)
    w.unmount()
  })
})
