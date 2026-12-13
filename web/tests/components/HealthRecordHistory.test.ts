import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import HealthRecordHistory from '~/components/HealthRecordHistory.vue'
import { getMeasurements } from '~/utils/api'

vi.mock('~/utils/api', () => ({ getMeasurements: vi.fn() }))

const flush = () => new Promise(resolve => setTimeout(resolve, 0))

const EMPLOYEES = [
  { id: 'emp-2', name: '鈴木花子' },
  { id: 'emp-1', name: '山田太郎' },
  { id: 'emp-3', name: '佐藤次郎' },
]
const BASELINE = { id: 'b-1', employee_id: 'emp-1', baseline_systolic: 120, baseline_diastolic: 80, baseline_temperature: 36.5, systolic_tolerance: 10, diastolic_tolerance: 10, temperature_tolerance: 0.5, measurement_validity_minutes: 30 }
const MEASUREMENTS = [
  { id: 'm-old', measured_at: '2026-12-01T00:00:00Z', systolic: 125, diastolic: 80, pulse: 70, temperature: null },
  { id: 'm-none', measured_at: '2026-12-02T00:00:00Z', systolic: null, diastolic: null, temperature: null },
  { id: 'm-new', measured_at: '2026-12-10T23:30:00Z', systolic: 135, diastolic: 78, pulse: 72, temperature: 37.1 },
  { id: 'm-ex', measured_at: '2026-12-05T00:00:00Z', systolic: 180, diastolic: 110, pulse: 90, temperature: 36.5, bp_excluded_at: '2026-12-05T01:00:00Z' },
  { id: 'm-dia', measured_at: '2026-12-03T00:00:00Z', systolic: null, diastolic: 95, pulse: null, temperature: null },
]

async function mountWith(baselines: object[] = [BASELINE]) {
  const wrapper = await mountSuspended(HealthRecordHistory, { props: { employees: EMPLOYEES as never, baselines: baselines as never } })
  await flush()
  return wrapper
}

describe('HealthRecordHistory — 過去の血圧・体温の記録', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getMeasurements).mockResolvedValue({ measurements: MEASUREMENTS } as never)
  })

  it('乗務員は名前の順。選ぶまで取らない', async () => {
    const wrapper = await mountWith()
    const names = wrapper.findAll('[data-testid="history-employee"] option').map(o => o.text())
    expect(names).toEqual(['乗務員を選択', ...['鈴木花子', '山田太郎', '佐藤次郎'].sort((a, b) => a.localeCompare(b, 'ja'))])
    expect(getMeasurements).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="history-empty"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('選ぶと測定を取り、血圧か体温のある測定を新しい順に日本時間で出す。平時の値と差を出し、許容幅超えは赤', async () => {
    const wrapper = await mountWith()
    await wrapper.find('[data-testid="history-employee"]').setValue('emp-1')
    await flush()
    expect(getMeasurements).toHaveBeenCalledWith({ employee_id: 'emp-1', per_page: 100 }, 'tenko-monitor')
    expect(wrapper.find('[data-testid="history-baseline"]').text()).toBe('平時の値: 血圧 120/80 (±10/±10)・体温 36.5℃ (±0.5)')

    const rows = wrapper.findAll('[data-testid="history-row"]')
    expect(rows).toHaveLength(4)
    expect(rows[0]!.text()).toContain('2026-12-11 08:30:00')
    // 新しい測定: 最高 +15 (超え・赤)、最低 -2、体温 +0.6 (超え・赤)
    const sys = rows[0]!.find('[data-testid="history-systolic"] span')
    expect(sys.text()).toBe('+15')
    expect(sys.classes()).toContain('text-red-600')
    const dia = rows[0]!.find('[data-testid="history-diastolic"] span')
    expect(dia.text()).toBe('-2')
    expect(dia.classes()).not.toContain('text-red-600')
    const temp = rows[0]!.find('[data-testid="history-temperature"]')
    expect(temp.text()).toContain('37.1')
    expect(temp.find('span').text()).toBe('+0.6')
    expect(temp.find('span').classes()).toContain('text-red-600')

    // 外した血圧: 灰色で「外した」、血圧の差は出さない。体温の差は出す (0 にも符号)
    const ex = rows[1]!
    expect(ex.find('[data-testid="history-excluded"]').text()).toBe('外した')
    expect(ex.find('[data-testid="history-systolic"]').classes()).toContain('text-gray-400')
    expect(ex.find('[data-testid="history-systolic"] span').exists()).toBe(false)
    expect(ex.find('[data-testid="history-temperature"] span').text()).toBe('+0.0')

    // 最低だけ・体温なし: 値の無い欄は '-'
    expect(rows[2]!.find('[data-testid="history-systolic"]').text()).toBe('-')
    expect(rows[2]!.find('[data-testid="history-diastolic"]').text()).toContain('95')
    expect(rows[2]!.find('[data-testid="history-temperature"]').text()).toBe('-')
    expect(rows[3]!.find('[data-testid="history-systolic"] span').text()).toBe('+5')
    expect(rows[3]!.find('[data-testid="history-excluded"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('平時の値が無い人は差を出さず、その旨を出す', async () => {
    const wrapper = await mountWith([])
    await wrapper.find('[data-testid="history-employee"]').setValue('emp-2')
    await flush()
    expect(wrapper.find('[data-testid="history-no-baseline"]').text()).toBe('平時の値は未登録です')
    expect(wrapper.findAll('[data-testid="history-row"]')).toHaveLength(4)
    expect(wrapper.findAll('[data-testid="history-row"] span').map(s => s.text())).toEqual(['外した'])
    wrapper.unmount()
  })

  it('記録が無ければその旨。取得に失敗したら文言。未選択に戻すと消える', async () => {
    vi.mocked(getMeasurements).mockResolvedValueOnce({ measurements: [] } as never)
    const wrapper = await mountWith()
    await wrapper.find('[data-testid="history-employee"]').setValue('emp-3')
    await flush()
    expect(wrapper.find('[data-testid="history-empty"]').text()).toBe('血圧・体温の記録がありません')

    vi.mocked(getMeasurements).mockRejectedValueOnce(new Error('通信エラー'))
    await wrapper.find('[data-testid="history-employee"]').setValue('emp-2')
    await flush()
    expect(wrapper.text()).toContain('通信エラー')
    expect(wrapper.find('[data-testid="history-empty"]').exists()).toBe(false)

    vi.mocked(getMeasurements).mockRejectedValueOnce('x')
    await wrapper.find('[data-testid="history-employee"]').setValue('emp-1')
    await flush()
    expect(wrapper.text()).toContain('取得エラー')

    await wrapper.find('[data-testid="history-employee"]').setValue('')
    await flush()
    expect(wrapper.text()).not.toContain('取得エラー')
    expect(wrapper.find('[data-testid="history-empty"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('取っている間は「読み込み中...」', async () => {
    let resolve!: (v: unknown) => void
    vi.mocked(getMeasurements).mockImplementationOnce(() => new Promise(r => { resolve = r }) as never)
    const wrapper = await mountWith()
    await wrapper.find('[data-testid="history-employee"]').setValue('emp-1')
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('読み込み中...')
    resolve({ measurements: MEASUREMENTS })
    await flush()
    expect(wrapper.text()).not.toContain('読み込み中...')
    wrapper.unmount()
  })
})
