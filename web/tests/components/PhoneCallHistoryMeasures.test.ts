// 着信履歴と検知器の測定を、差し替えなしでつなぐ (表示の細かい所は PhoneCallHistory.test.ts、読み方は useMeasureRows.test.ts)
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import PhoneCallHistory from '~/components/PhoneCallHistory.vue'

const h = vi.hoisted(() => ({ calls: vi.fn(), save: vi.fn(), employees: vi.fn(), offices: vi.fn(), sessions: vi.fn(), lookup: vi.fn() }))
vi.mock('~/utils/api', async importOriginal => ({
  ...await importOriginal<object>(), listPhoneCalls: h.calls, savePhoneCall: h.save, getEmployees: h.employees, listOfficeShortNames: h.offices, listTenkoSessions: h.sessions, lookupMeasurementMarks: h.lookup,
}))
mockNuxtImport('useLegacyAlcPresence', () => () => ref(false))
mockNuxtImport('usePhoneCallChanges', () => () => ref(0))
mockNuxtImport('useManagerDeviceToken', () => () => ({ managerJwtRecoveredCount: ref(0) }))

const at = '2026-12-20T07:00:00Z'
const call = {
  id: 'c1', source: 'auto', phone_mac: null, caller_number: '0300000000', caller_name: null, memo: null, started_at: at, answered_at: null, ended_at: null, dev: false,
  employee_id: 'e1', employee_name: '架空 太郎', employee_code: '9001', tenko_kinds: [],
}
const session = { id: 's1', employee_id: 'e1', measurement_id: 'm1', alcohol_value: 0, alcohol_tested_at: '2026-12-20T07:30:00Z', started_at: at, created_at: at }

describe('着信履歴と検知器の測定', () => {
  let w: Awaited<ReturnType<typeof mountSuspended>>
  const rows = () => w.findAll('[data-testid="phone-history-row"]')
  const error = () => w.find('[data-testid="phone-measures-error"]')
  beforeEach(() => {
    vi.resetAllMocks()
    vi.useFakeTimers({ now: new Date('2026-12-20T08:00:00Z'), toFake: ['Date', 'setInterval', 'clearInterval'] })
    localStorage.setItem('alc-phone-history-measures', '1')
    h.calls.mockResolvedValue({ calls: [call], phones: [] })
    h.employees.mockResolvedValue([{ id: 'e1', code: '9001', name: '架空 太郎' }])
    h.offices.mockResolvedValue({ offices: [] })
    h.sessions.mockResolvedValue({ sessions: [session], total: 1, page: 1, per_page: 100 })
    h.lookup.mockResolvedValue({ marks: [], vehicles: [null] })
  })
  afterEach(() => {
    w.unmount()
    vi.useRealTimers()
    localStorage.removeItem('alc-phone-history-measures')
  })
  async function mount() {
    w = await mountSuspended(PhoneCallHistory)
    await flushPromises()
  }
  const next = async () => {
    vi.advanceTimersByTime(60_000)
    await flushPromises()
  }

  it('★ 印を読む口が断られたら (403) 理由を出す。着信の表はそのまま使え、測定には印のボタンを出さない。次に読めたら直る', async () => {
    h.lookup.mockRejectedValue(new Error('API エラー (403): dev_token_write_forbidden'))
    await mount()
    expect(error().text()).toBe('検知器の測定の印を読めませんでした: API エラー (403): dev_token_write_forbidden')
    expect(w.find('[data-testid="phone-history-error"]').exists()).toBe(false)
    const kinds = () => rows().map(r => r.find('[data-testid="phone-kind-pre"]').exists())
    expect(kinds()).toEqual([false, true])
    expect(rows()[0]!.find('[data-testid="phone-measure-alcohol"]').text()).toBe('0.000')
    await rows()[1]!.find('[data-testid="phone-kind-pre"]').trigger('click')
    await flushPromises()
    expect(h.save).toHaveBeenCalledWith(expect.objectContaining({ tenko_kinds: ['pre'] }), 'c1')
    h.lookup.mockResolvedValue({ marks: [], vehicles: [null] })
    await next()
    expect([error().exists(), kinds()]).toEqual([false, [true, true]])
  })

  it('★ 点呼の記録を読めなくても、着信の表は出る', async () => {
    h.sessions.mockRejectedValue(new Error('500'))
    await mount()
    expect([rows().length, error().text()]).toEqual([1, '検知器の測定を読めませんでした: 500'])
  })
})
