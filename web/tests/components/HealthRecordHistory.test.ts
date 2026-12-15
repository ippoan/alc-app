import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import HealthRecordHistory from '~/components/HealthRecordHistory.vue'
import { createBaseline, getMeasurements, updateBaseline } from '~/utils/api'
import { saveCsv, toCsv } from '~/utils/csv'

vi.mock('~/utils/api', () => ({ getMeasurements: vi.fn(), createBaseline: vi.fn(), updateBaseline: vi.fn() }))
vi.mock('~/utils/csv', () => ({ toCsv: vi.fn(() => 'CSV'), saveCsv: vi.fn() }))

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

/** 点呼に写した測定台の血圧 (Refs yhonda-ohishi-alc/alc-app#676) */
const COPIED_MS = [
  // 写した血圧 (事前測定): bp_measured_at が medical_measured_at と違う。最高 +24・最低 +16 は許容幅外だが体温だけで見る
  { id: 'c-copied', employee_id: 'emp-1', measured_at: '2026-12-12T22:00:00Z', medical_measured_at: '2026-12-12T22:00:05Z', bp_measured_at: '2026-12-12T20:15:00Z', systolic: 144, diastolic: 96, pulse: 102, temperature: 36.6 },
  // 写した血圧・体温は許容幅外 → 許容幅外は「あり」
  { id: 'c-copied-hot', employee_id: 'emp-1', measured_at: '2026-12-11T22:00:00Z', medical_measured_at: null, bp_measured_at: '2026-12-11T20:00:00Z', systolic: 144, diastolic: 96, pulse: 102, temperature: 37.5 },
  // その場で測った血圧 (bp_measured_at が medical_measured_at と同じ時刻。書き方が違っても同じ)
  { id: 'c-same', employee_id: 'emp-1', measured_at: '2026-12-10T22:00:00Z', medical_measured_at: '2026-12-10T22:00:30Z', bp_measured_at: '2026-12-11T07:00:30+09:00', systolic: 122, diastolic: 81, pulse: 66, temperature: 36.5 },
  // その場で測った血圧 (bp_measured_at が null)
  { id: 'c-null', employee_id: 'emp-1', measured_at: '2026-12-09T22:00:00Z', medical_measured_at: '2026-12-09T22:01:00Z', bp_measured_at: null, systolic: 118, diastolic: 79, pulse: 64, temperature: null },
  // 血圧の無い行
  { id: 'c-nobp', employee_id: 'emp-1', measured_at: '2026-12-08T22:00:00Z', medical_measured_at: '2026-12-08T22:00:00Z', bp_measured_at: '2026-12-08T21:00:00Z', systolic: null, diastolic: null, pulse: null, temperature: 36.4 },
]

type W = Awaited<ReturnType<typeof mountSuspended>>

/** 名前で検索して選ぶ ('' なら選択を外す) */
async function choose(wrapper: W, name: string) {
  if (!name) {
    await wrapper.find('[data-testid="employee-search-clear"]').trigger('mousedown')
  } else {
    const input = wrapper.find('[data-testid="employee-search-input"]')
    await input.trigger('focus')
    await input.setValue(name.slice(0, 2))
    const opt = wrapper.findAll('[data-testid="employee-search-option"]').find(o => o.text().includes(name))!
    await opt.trigger('click')
    await input.trigger('blur')
  }
  await flush()
}

async function mountWith(baselines: object[] = [BASELINE], employees: object[] = EMPLOYEES) {
  const wrapper = await mountSuspended(HealthRecordHistory, { props: { employees: employees as never, baselines: baselines as never } })
  await flush()
  return wrapper
}

describe('HealthRecordHistory — 過去の血圧・体温の記録', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getMeasurements).mockResolvedValue({ measurements: MEASUREMENTS } as never)
  })

  it('乗務員は名前で検索して選ぶ (候補は名前の順)。選ぶまで取らない', async () => {
    const wrapper = await mountWith()
    const input = wrapper.find('[data-testid="employee-search-input"]')
    expect(input.attributes('placeholder')).toBe('乗務員を選択 (名前・社員番号で検索)')
    await input.trigger('focus')
    const names = wrapper.findAll('[data-testid="employee-search-option"]').map(o => o.text())
    expect(names).toEqual(['鈴木花子', '山田太郎', '佐藤次郎'].sort((a, b) => a.localeCompare(b, 'ja')))
    await input.setValue('山田')
    expect(wrapper.findAll('[data-testid="employee-search-option"]').map(o => o.text())).toEqual(['山田太郎'])
    expect(getMeasurements).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="history-empty"]').exists()).toBe(false)
    await wrapper.find('[data-testid="employee-search-option"]').trigger('click')
    await flush()
    expect(getMeasurements).toHaveBeenCalledWith({ employee_id: 'emp-1', per_page: 100 }, 'tenko-monitor')
    wrapper.unmount()
  })

  it('選ぶと測定を取り、血圧か体温のある測定を新しい順に日本時間で出す。平時の値と差を出し、許容幅超えは赤', async () => {
    const wrapper = await mountWith()
    await choose(wrapper, '山田太郎')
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

  it('点呼に写した測定台の血圧は血圧・脈拍・差を出さず、測り方「測定台で事前測定」と測った日時 (日本時間) を出す', async () => {
    vi.mocked(getMeasurements).mockResolvedValue({ measurements: COPIED_MS } as never)
    const wrapper = await mountWith()
    await choose(wrapper, '山田太郎')
    expect(wrapper.findAll('thead th').map(t => t.text()).slice(-2)).toEqual(['血圧の測り方', '血圧の測定日時'])
    const rows = wrapper.findAll('[data-testid="history-row"]')
    expect(rows).toHaveLength(5)
    const [copied, hot, same, nul, nobp] = rows
    // 写した血圧: 値・差は空、体温と差はそのまま
    expect(copied!.find('[data-testid="history-systolic"]').text()).toBe('-')
    expect(copied!.find('[data-testid="history-diastolic"]').text()).toBe('-')
    expect(copied!.findAll('td')[4]!.text()).toBe('-')
    expect(copied!.text()).not.toContain('144')
    expect(copied!.text()).not.toContain('102')
    expect(copied!.find('[data-testid="history-temperature"]').text()).toBe('36.6 +0.1')
    expect(copied!.find('[data-testid="history-bp-method"]').text()).toBe('測定台で事前測定')
    expect(copied!.find('[data-testid="history-bp-at"]').text()).toBe('2026-12-13 05:15:00')
    expect(hot!.find('[data-testid="history-temperature"] span').classes()).toContain('text-red-600')
    expect(hot!.find('[data-testid="history-bp-at"]').text()).toBe('2026-12-12 05:00:00')
    // その場で測った血圧: 今までどおり値と差、測った日時は medical_measured_at
    expect(same!.find('[data-testid="history-systolic"]').text()).toBe('122 +2')
    expect(same!.findAll('td')[4]!.text()).toBe('66')
    expect(same!.find('[data-testid="history-bp-method"]').text()).toBe('その場で測定')
    expect(same!.find('[data-testid="history-bp-at"]').text()).toBe('2026-12-11 07:00:30')
    expect(nul!.find('[data-testid="history-diastolic"]').text()).toBe('79 -1')
    expect(nul!.find('[data-testid="history-bp-method"]').text()).toBe('その場で測定')
    expect(nul!.find('[data-testid="history-bp-at"]').text()).toBe('2026-12-10 07:01:00')
    // 血圧の無い行: 2 列とも空
    expect(nobp!.find('[data-testid="history-bp-method"]').text()).toBe('')
    expect(nobp!.find('[data-testid="history-bp-at"]').text()).toBe('')
    wrapper.unmount()
  })

  it('平時の値が無い人は差を出さず、その旨を出す', async () => {
    const wrapper = await mountWith([])
    await choose(wrapper, '鈴木花子')
    await flush()
    expect(wrapper.find('[data-testid="history-no-baseline"]').text()).toBe('平時の値は未登録です')
    expect(wrapper.findAll('[data-testid="history-row"]')).toHaveLength(4)
    expect(wrapper.findAll('[data-testid="history-row"] span').map(s => s.text())).toEqual(['外した'])
    wrapper.unmount()
  })

  it('記録が無ければその旨。取得に失敗したら文言。未選択に戻すと消える', async () => {
    vi.mocked(getMeasurements).mockResolvedValueOnce({ measurements: [] } as never)
    const wrapper = await mountWith()
    await choose(wrapper, '佐藤次郎')
    await flush()
    expect(wrapper.find('[data-testid="history-empty"]').text()).toBe('血圧・体温の記録がありません')

    vi.mocked(getMeasurements).mockRejectedValueOnce(new Error('通信エラー'))
    await choose(wrapper, '鈴木花子')
    await flush()
    expect(wrapper.text()).toContain('通信エラー')
    expect(wrapper.find('[data-testid="history-empty"]').exists()).toBe(false)

    vi.mocked(getMeasurements).mockRejectedValueOnce('x')
    await choose(wrapper, '山田太郎')
    await flush()
    expect(wrapper.text()).toContain('取得エラー')

    await choose(wrapper, '')
    await flush()
    expect(wrapper.text()).not.toContain('取得エラー')
    expect(wrapper.find('[data-testid="history-empty"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('取っている間は「読み込み中...」', async () => {
    let resolve!: (v: unknown) => void
    vi.mocked(getMeasurements).mockImplementationOnce(() => new Promise(r => { resolve = r }) as never)
    const wrapper = await mountWith()
    await choose(wrapper, '山田太郎')
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('読み込み中...')
    resolve({ measurements: MEASUREMENTS })
    await flush()
    expect(wrapper.text()).not.toContain('読み込み中...')
    wrapper.unmount()
  })

  describe('平時の値を作る・直す', () => {
    const NOW = new Date('2026-12-13T00:00:00Z')
    const done = (id: string, at: string, v: object) => ({ id, measured_at: at, status: 'completed', ...v })
    const THREE = [
      done('a', '2026-12-10T00:00:00Z', { systolic: 130, diastolic: 85, temperature: 36.4 }),
      done('b', '2026-12-11T00:00:00Z', { systolic: 120, diastolic: 80, temperature: 36.6 }),
      done('c', '2026-12-12T00:00:00Z', { systolic: 125, diastolic: 90, temperature: 36.5 }),
      done('x', '2026-12-09T00:00:00Z', { systolic: 190, diastolic: 120, temperature: 37.9, bp_excluded_at: '2026-12-09T01:00:00Z' }),
      // 90 日より前・完了していない測定は「記録から作る」には入らない
      done('old', '2026-08-01T00:00:00Z', { systolic: 200, diastolic: 130, temperature: 38 }),
      { id: 'int', measured_at: '2026-12-12T01:00:00Z', status: 'interrupted', systolic: 200, diastolic: 130, temperature: 38 },
    ]
    const ZERO_TOL = { ...BASELINE, systolic_tolerance: 15, temperature_tolerance: 0 }
    const input = (w: W, k: string) => w.find(`[data-testid="history-form-${k}"]`).element as HTMLInputElement

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(NOW)
      vi.mocked(getMeasurements).mockResolvedValue({ measurements: THREE } as never)
      vi.mocked(createBaseline).mockResolvedValue({} as never)
      vi.mocked(updateBaseline).mockResolvedValue({} as never)
    })
    afterEach(() => { vi.useRealTimers() })

    it('未登録: 「記録から作る」で中央値 (1 回から・外した血圧は除く) を入力欄に入れ、直して登録すると createBaseline と emit', async () => {
      const wrapper = await mountWith([])
      await choose(wrapper, '鈴木花子')
      expect(wrapper.find('[data-testid="history-edit"]').exists()).toBe(false)
      await wrapper.find('[data-testid="history-draft-all"]').trigger('click')
      expect(input(wrapper, 'systolic').value).toBe('125')
      expect(input(wrapper, 'diastolic').value).toBe('85')
      // 体温は外した血圧の測定のものも使う: 36.4/36.6/36.5/37.9 → 36.55 → 36.6
      expect(input(wrapper, 'temperature').value).toBe('36.6')
      expect(wrapper.find('[data-testid="history-form-counts"]').text()).toBe('(血圧 3 回・体温 4 回から)')
      // 許容幅は使った記録の最大・最小が収まる幅 (Refs #983): 最高 120〜130 → ±5、最低 80〜90 → ±5、体温 36.4〜37.9 → ±1.3 + 0.5 = ±1.8
      expect(input(wrapper, 'systolic-tol').value).toBe('5')
      expect(input(wrapper, 'diastolic-tol').value).toBe('5')
      expect(input(wrapper, 'temperature-tol').value).toBe('1.8')
      expect(wrapper.find('[data-testid="history-form-default"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="history-draft-all"]').exists()).toBe(false)
      expect(createBaseline).not.toHaveBeenCalled()

      await wrapper.find('[data-testid="history-form-temperature"]').setValue('36.3')
      await wrapper.find('[data-testid="history-form-submit"]').trigger('click')
      await flush()
      expect(createBaseline).toHaveBeenCalledWith({
        employee_id: 'emp-2', baseline_systolic: 125, baseline_diastolic: 85, baseline_temperature: 36.3,
        systolic_tolerance: 5, diastolic_tolerance: 5, temperature_tolerance: 1.8,
      })
      expect(wrapper.emitted('registered')).toHaveLength(1)
      expect(wrapper.find('[data-testid="history-form"]').exists()).toBe(false)
      wrapper.unmount()
    })

    it('記録 0 回: 候補は空で登録できない。入れれば登録でき、空の欄は既定値の旨を出す。取消で閉じる', async () => {
      vi.mocked(getMeasurements).mockResolvedValue({ measurements: [] } as never)
      const wrapper = await mountWith([])
      await choose(wrapper, '佐藤次郎')
      await wrapper.find('[data-testid="history-draft-all"]').trigger('click')
      expect(input(wrapper, 'systolic').value).toBe('')
      expect(wrapper.find('[data-testid="history-form-counts"]').text()).toBe('(血圧 0 回・体温 0 回から)')
      expect(wrapper.find('[data-testid="history-form-submit"]').attributes('disabled')).toBeDefined()
      expect(wrapper.find('[data-testid="history-form-default"]').text()).toBe('空の欄は既定値で登録されます')

      await wrapper.find('[data-testid="history-form-temperature"]').setValue('36.2')
      expect(wrapper.find('[data-testid="history-form-submit"]').attributes('disabled')).toBeUndefined()
      await wrapper.find('[data-testid="history-form-cancel"]').trigger('click')
      expect(wrapper.find('[data-testid="history-form"]').exists()).toBe(false)

      // 記録 0 回の許容幅は既定値。空にした欄は送らない (= API の既定値)
      await wrapper.find('[data-testid="history-draft-all"]').trigger('click')
      expect(input(wrapper, 'systolic-tol').value).toBe('10')
      expect(input(wrapper, 'temperature-tol').value).toBe('0.5')
      await wrapper.find('[data-testid="history-form-temperature"]').setValue('36.2')
      await wrapper.find('[data-testid="history-form-systolic-tol"]').setValue('')
      await wrapper.find('[data-testid="history-form-diastolic-tol"]').setValue('12')
      await wrapper.find('[data-testid="history-form-submit"]').trigger('click')
      await flush()
      expect(createBaseline).toHaveBeenCalledWith({
        employee_id: 'emp-3', baseline_temperature: 36.2, diastolic_tolerance: 12, temperature_tolerance: 0.5,
      })
      wrapper.unmount()
    })

    it('写した血圧は候補の血圧・回数に数えず、元の測定台の行で 1 回だけ数える。体温は写した行の分も数える', async () => {
      vi.mocked(getMeasurements).mockResolvedValue({
        measurements: [
          // 測定台で測った元の行 (その場で測定)
          done('orig', '2026-12-10T20:00:00Z', { medical_measured_at: '2026-12-10T20:00:00Z', bp_measured_at: null, systolic: 144, diastolic: 96, pulse: 102, temperature: null }),
          // 点呼に写した行 3 つ (同じ値)
          ...['2026-12-10T22:00:00Z', '2026-12-11T22:00:00Z', '2026-12-12T22:00:00Z'].map((at, i) =>
            done(`cp${i}`, at, { medical_measured_at: at, bp_measured_at: '2026-12-10T20:00:00Z', systolic: 144, diastolic: 96, pulse: 102, temperature: 36.4 + i / 10 })),
          // その場で測った行
          done('own', '2026-12-09T22:00:00Z', { medical_measured_at: '2026-12-09T22:00:00Z', bp_measured_at: null, systolic: 120, diastolic: 80, temperature: 36.8 }),
        ],
      } as never)
      const wrapper = await mountWith([])
      await choose(wrapper, '鈴木花子')
      await wrapper.find('[data-testid="history-draft-all"]').trigger('click')
      // 血圧: orig(144/96) と own(120/80) → 132/88。体温: 36.4, 36.5, 36.6, 36.8 → 36.55 → 36.6
      expect(wrapper.find('[data-testid="history-form-counts"]').text()).toBe('(血圧 2 回・体温 4 回から)')
      expect(input(wrapper, 'systolic').value).toBe('132')
      expect(input(wrapper, 'diastolic').value).toBe('88')
      expect(input(wrapper, 'temperature').value).toBe('36.6')
      await wrapper.find('[data-testid="history-form-cancel"]').trigger('click')

      // 選択式も同じ (写した行 3 つ + 元の行 1 つ → 血圧 1 回・体温 3 回)
      for (const row of wrapper.findAll('[data-testid="history-row"]').slice(0, 4)) await row.find('[data-testid="history-pick"]').trigger('change')
      await wrapper.find('[data-testid="history-draft-picked"]').trigger('click')
      expect(wrapper.find('[data-testid="history-form-counts"]').text()).toBe('(血圧 1 回・体温 3 回から)')
      expect(input(wrapper, 'systolic').value).toBe('144')
      expect(input(wrapper, 'diastolic').value).toBe('96')
      expect(input(wrapper, 'temperature').value).toBe('36.5')
      wrapper.unmount()
    })

    it('選択式: 選んだ行だけの中央値 (状態で絞らない・外した血圧は血圧から除く)。選び直しで外せる', async () => {
      const wrapper = await mountWith([])
      await choose(wrapper, '鈴木花子')
      expect(wrapper.find('[data-testid="history-draft-picked"]').exists()).toBe(false)
      const rows = wrapper.findAll('[data-testid="history-row"]')
      const ids = ['int', 'c', 'b', 'a', 'x', 'old']
      const pick = (id: string) => rows[ids.indexOf(id)]!.find('[data-testid="history-pick"]').trigger('change')
      await pick('b')
      await pick('int')
      await pick('x')
      await pick('a')
      await pick('a') // 外す
      expect(wrapper.find('[data-testid="history-draft-picked"]').text()).toBe('選んだ記録から作る (3 件)')
      await wrapper.find('[data-testid="history-draft-picked"]').trigger('click')
      // 血圧: b(120/80) と int(200/130) → 160/105。体温: 36.6, 38, 37.9 → 37.9
      expect(input(wrapper, 'systolic').value).toBe('160')
      expect(input(wrapper, 'diastolic').value).toBe('105')
      expect(input(wrapper, 'temperature').value).toBe('37.9')
      expect(wrapper.find('[data-testid="history-form-counts"]').text()).toBe('(血圧 2 回・体温 3 回から)')
      await wrapper.find('[data-testid="history-form-submit"]').trigger('click')
      await flush()
      expect(createBaseline).toHaveBeenCalledWith({
        employee_id: 'emp-2', baseline_systolic: 160, baseline_diastolic: 105, baseline_temperature: 37.9,
        systolic_tolerance: 40, diastolic_tolerance: 25, temperature_tolerance: 1.8,
      })
      // 登録したら選択は外れる
      expect(wrapper.find('[data-testid="history-draft-picked"]').exists()).toBe(false)
      wrapper.unmount()
    })

    it('登録済み: 「変更」で今の値を直して保存すると、有効時間を含まない本文で updateBaseline と emit', async () => {
      const wrapper = await mountWith()
      await choose(wrapper, '山田太郎')
      expect(wrapper.find('[data-testid="history-draft-all"]').exists()).toBe(false)
      await wrapper.find('[data-testid="history-edit"]').trigger('click')
      expect(wrapper.find('[data-testid="history-edit"]').exists()).toBe(false)
      expect(input(wrapper, 'systolic').value).toBe('120')
      expect(input(wrapper, 'temperature-tol').value).toBe('0.5')
      expect(wrapper.find('[data-testid="history-form-counts"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="history-form-submit"]').text()).toBe('保存')
      await wrapper.find('[data-testid="history-form-systolic"]').setValue('128')
      await wrapper.find('[data-testid="history-form-diastolic-tol"]').setValue('15')
      await wrapper.find('[data-testid="history-form-temperature-tol"]').setValue('')
      expect(wrapper.find('[data-testid="history-form-default"]').exists()).toBe(false)
      await wrapper.find('[data-testid="history-form-submit"]').trigger('click')
      await flush()
      expect(updateBaseline).toHaveBeenCalledWith('emp-1', {
        baseline_systolic: 128, baseline_diastolic: 80, baseline_temperature: 36.5,
        systolic_tolerance: 10, diastolic_tolerance: 15,
      })
      expect(wrapper.emitted('registered')).toHaveLength(1)
      wrapper.unmount()
    })

    it('登録済みでも選んだ記録から作れる (候補の無い値は今の値のまま・許容幅は今の値を写さず、記録が 0〜1 回の項目は既定値)。保存に失敗したら文言を出し、欄は残す', async () => {
      vi.mocked(getMeasurements).mockResolvedValue({ measurements: [done('t', '2026-12-12T00:00:00Z', { temperature: 36.9 })] } as never)
      vi.mocked(updateBaseline).mockRejectedValueOnce(new Error('保存できません'))
      const wrapper = await mountWith([ZERO_TOL])
      await choose(wrapper, '山田太郎')
      await wrapper.find('[data-testid="history-pick"]').trigger('change')
      await wrapper.find('[data-testid="history-draft-picked"]').trigger('click')
      expect(input(wrapper, 'systolic').value).toBe('120')
      expect(input(wrapper, 'temperature').value).toBe('36.9')
      expect(input(wrapper, 'systolic-tol').value).toBe('10')
      expect(input(wrapper, 'diastolic-tol').value).toBe('10')
      expect(input(wrapper, 'temperature-tol').value).toBe('0.5')
      await wrapper.find('[data-testid="history-form-submit"]').trigger('click')
      await flush()
      expect(wrapper.text()).toContain('保存できません')
      expect(wrapper.find('[data-testid="history-form"]').exists()).toBe(true)
      expect(wrapper.emitted('registered')).toBeUndefined()

      vi.mocked(updateBaseline).mockRejectedValueOnce('x')
      await wrapper.find('[data-testid="history-form-submit"]').trigger('click')
      await flush()
      expect(wrapper.text()).toContain('保存エラー')

      await wrapper.find('[data-testid="history-form-submit"]').trigger('click')
      await flush()
      expect(updateBaseline).toHaveBeenLastCalledWith('emp-1', {
        baseline_systolic: 120, baseline_diastolic: 80, baseline_temperature: 36.9,
        systolic_tolerance: 10, diastolic_tolerance: 10, temperature_tolerance: 0.5,
      })
      wrapper.unmount()
    })

    it('登録済み (体温 ±0.0): 「選んだ記録から作る」は許容幅を記録の最大・最小が収まる幅にし、「変更」は今の値 (0.0) のまま', async () => {
      vi.mocked(getMeasurements).mockResolvedValue({ measurements: [
        done('p1', '2026-12-08T00:00:00Z', { systolic: 120, diastolic: 80, temperature: 36.8 }),
        done('p2', '2026-12-09T00:00:00Z', { systolic: 125, diastolic: 82, temperature: 36.9 }),
        done('p3', '2026-12-10T00:00:00Z', { systolic: 129, diastolic: 82, temperature: 37.0 }),
        done('p4', '2026-12-11T00:00:00Z', { systolic: 135, diastolic: 84, temperature: 37.0 }),
        done('p5', '2026-12-12T00:00:00Z', { systolic: 141, diastolic: 90, temperature: 37.1 }),
      ] } as never)
      const wrapper = await mountWith([ZERO_TOL])
      await choose(wrapper, '山田太郎')
      await wrapper.find('[data-testid="history-edit"]').trigger('click')
      expect(input(wrapper, 'systolic-tol').value).toBe('15')
      expect(input(wrapper, 'temperature-tol').value).toBe('0')
      await wrapper.find('[data-testid="history-form-cancel"]').trigger('click')

      for (const p of wrapper.findAll('[data-testid="history-pick"]')) await p.trigger('change')
      await wrapper.find('[data-testid="history-draft-picked"]').trigger('click')
      // 最高 120〜141・中央値 129 → ±12、最低 80〜90・中央値 82 → ±8、体温 36.8〜37.1・中央値 37.0 → ±0.2 + 0.5 = ±0.7
      expect(input(wrapper, 'systolic-tol').value).toBe('12')
      expect(input(wrapper, 'diastolic-tol').value).toBe('8')
      expect(input(wrapper, 'temperature-tol').value).toBe('0.7')
      await wrapper.find('[data-testid="history-form-submit"]').trigger('click')
      await flush()
      expect(updateBaseline).toHaveBeenCalledWith('emp-1', {
        baseline_systolic: 129, baseline_diastolic: 82, baseline_temperature: 37,
        systolic_tolerance: 12, diastolic_tolerance: 8, temperature_tolerance: 0.7,
      })
      wrapper.unmount()
    })

    it('保存中は「保存中...」で押せない', async () => {
      let resolve!: (v: unknown) => void
      vi.mocked(createBaseline).mockImplementationOnce(() => new Promise(r => { resolve = r }) as never)
      const wrapper = await mountWith([])
      await choose(wrapper, '鈴木花子')
      await wrapper.find('[data-testid="history-draft-all"]').trigger('click')
      await wrapper.find('[data-testid="history-form-submit"]').trigger('click')
      const btn = wrapper.find('[data-testid="history-form-submit"]')
      expect(btn.text()).toBe('保存中...')
      expect(btn.attributes('disabled')).toBeDefined()
      resolve({})
      await flush()
      expect(wrapper.emitted('registered')).toHaveLength(1)
      wrapper.unmount()
    })
  })

  describe('CSV (Refs yhonda-ohishi-alc/alc-app#676)', () => {
    const HEADER = ['社員番号', '氏名', '測定日時', '最高血圧', '最高血圧の平時', '最高血圧の差', '最低血圧', '最低血圧の平時', '最低血圧の差', '脈拍', '体温', '体温の平時', '体温の差', '許容幅外', '外した', '血圧の測り方', '血圧の測定日時']
    const CODED = [{ id: 'emp-1', name: '山田太郎', code: '0012' }, { id: 'emp-2', name: '鈴木花子', code: '0003' }]
    const B2 = { ...BASELINE, id: 'b-2', employee_id: 'emp-2', baseline_systolic: 110, baseline_diastolic: 70, baseline_temperature: 36.0 }
    const mine = (m: object) => ({ employee_id: 'emp-1', ...m })
    /** toCsv に渡った行 (最後の呼び出し) */
    const csvRows = () => vi.mocked(toCsv).mock.calls.at(-1)![0] as unknown[][]

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-12-14T03:00:00Z'))
    })
    afterEach(() => { vi.useRealTimers() })

    const csvBtn = (wrapper: W) => wrapper.find('[data-testid="history-csv"]')

    it('1 人分: ボタンは上の枠で乗務員の選択と同じ行にあり、「この乗務員の CSV」。未選択では押せない (出してはおく)', async () => {
      const wrapper = await mountWith()
      const btn = csvBtn(wrapper)
      expect(btn.exists()).toBe(true)
      expect(btn.text()).toBe('この乗務員の CSV')
      expect(btn.attributes('disabled')).toBeDefined()
      // 乗務員の選択と同じ行 (兄弟)
      expect(btn.element.parentElement).toBe(wrapper.find('[data-testid="history-employee"]').element.parentElement)
      expect(btn.element.closest('table')).toBeNull()
      wrapper.unmount()
    })

    it('1 人分: 記録が 0 件なら押せない', async () => {
      vi.mocked(getMeasurements).mockResolvedValue({ measurements: [] } as never)
      const wrapper = await mountWith()
      await choose(wrapper, '山田太郎')
      expect(wrapper.find('[data-testid="history-empty"]').exists()).toBe(true)
      expect(csvBtn(wrapper).attributes('disabled')).toBeDefined()
      wrapper.unmount()
    })

    it('1 人分: 読み込み中は押せず、記録が届くと押せる', async () => {
      let resolve!: (v: unknown) => void
      vi.mocked(getMeasurements).mockImplementationOnce(() => new Promise(r => { resolve = r }) as never)
      const wrapper = await mountWith()
      await choose(wrapper, '山田太郎')
      await wrapper.vm.$nextTick()
      expect(wrapper.text()).toContain('読み込み中...')
      expect(csvBtn(wrapper).attributes('disabled')).toBeDefined()
      resolve({ measurements: MEASUREMENTS.map(mine) })
      await flush()
      expect(csvBtn(wrapper).attributes('disabled')).toBeUndefined()
      wrapper.unmount()
    })

    it('1 人分: 押すと画面の記録を 1 行 = 1 測定で、平時の値・差・許容幅外・外した付きで保存する', async () => {
      vi.mocked(getMeasurements).mockResolvedValue({ measurements: MEASUREMENTS.map(mine) } as never)
      const wrapper = await mountWith([BASELINE], CODED)
      await choose(wrapper, '山田太郎')
      await wrapper.find('[data-testid="history-csv"]').trigger('click')
      expect(csvRows()).toEqual([
        HEADER,
        ['0012', '山田太郎', '2026-12-11 08:30:00', 135, 120, '+15', 78, 80, '-2', 72, 37.1, 36.5, '+0.6', 'あり', '', 'その場で測定', '2026-12-11 08:30:00'],
        ['0012', '山田太郎', '2026-12-05 09:00:00', 180, 120, '', 110, 80, '', 90, 36.5, 36.5, '+0.0', '', '外した', 'その場で測定', '2026-12-05 09:00:00'],
        ['0012', '山田太郎', '2026-12-03 09:00:00', null, 120, '', 95, 80, '+15', null, null, 36.5, '', 'あり', '', 'その場で測定', '2026-12-03 09:00:00'],
        ['0012', '山田太郎', '2026-12-01 09:00:00', 125, 120, '+5', 80, 80, '+0', 70, null, 36.5, '', '', '', 'その場で測定', '2026-12-01 09:00:00'],
      ])
      expect(saveCsv).toHaveBeenCalledWith('CSV', '血圧体温_0012_2026-12-14.csv')
      wrapper.unmount()
    })

    it('1 人分: 平時の値が無い乗務員は平時・差が空。社員番号が無ければファイル名は氏名', async () => {
      vi.mocked(getMeasurements).mockResolvedValue({ measurements: [mine({ id: 'x', measured_at: '2026-12-10T00:00:00Z', systolic: 130, diastolic: 85, pulse: 60, temperature: 36.8 })] } as never)
      const wrapper = await mountWith([])
      await choose(wrapper, '山田太郎')
      await wrapper.find('[data-testid="history-csv"]').trigger('click')
      expect(csvRows()[1]).toEqual([undefined, '山田太郎', '2026-12-10 09:00:00', 130, '', '', 85, '', '', 60, 36.8, '', '', '', '', 'その場で測定', '2026-12-10 09:00:00'])
      expect(saveCsv).toHaveBeenCalledWith('CSV', '血圧体温_山田太郎_2026-12-14.csv')
      wrapper.unmount()
    })

    const COPIED_ROWS = [
      ['0012', '山田太郎', '2026-12-13 07:00:00', '', '', '', '', '', '', '', 36.6, 36.5, '+0.1', '', '', '測定台で事前測定', '2026-12-13 05:15:00'],
      ['0012', '山田太郎', '2026-12-12 07:00:00', '', '', '', '', '', '', '', 37.5, 36.5, '+1.0', 'あり', '', '測定台で事前測定', '2026-12-12 05:00:00'],
      ['0012', '山田太郎', '2026-12-11 07:00:00', 122, 120, '+2', 81, 80, '+1', 66, 36.5, 36.5, '+0.0', '', '', 'その場で測定', '2026-12-11 07:00:30'],
      ['0012', '山田太郎', '2026-12-10 07:00:00', 118, 120, '-2', 79, 80, '-1', 64, null, 36.5, '', '', '', 'その場で測定', '2026-12-10 07:01:00'],
      ['0012', '山田太郎', '2026-12-09 07:00:00', null, 120, '', null, 80, '', null, 36.4, 36.5, '-0.1', '', '', '', ''],
    ]

    it('1 人分: 写した血圧は血圧・脈拍・平時・差が空で許容幅外は体温だけで見る。測り方・測定日時を末尾に出す', async () => {
      vi.mocked(getMeasurements).mockResolvedValue({ measurements: COPIED_MS } as never)
      const wrapper = await mountWith([BASELINE], CODED)
      await choose(wrapper, '山田太郎')
      await csvBtn(wrapper).trigger('click')
      expect(csvRows()).toEqual([HEADER, ...COPIED_ROWS])
      wrapper.unmount()
    })

    it('全員分: 写した血圧の扱いは 1 人分と同じ', async () => {
      vi.mocked(getMeasurements).mockResolvedValueOnce({ measurements: COPIED_MS, total: COPIED_MS.length } as never)
      const wrapper = await mountWith([BASELINE], CODED)
      await wrapper.find('[data-testid="history-all-csv"]').trigger('click')
      await flush()
      // 全員分は古い順
      expect(csvRows()).toEqual([HEADER, ...[...COPIED_ROWS].reverse()])
      wrapper.unmount()
    })

    it('全員分: 既定は直近 30 日。ページを総件数まで進め、血圧・体温の無い行を除き、運転者ごと古い順で保存する', async () => {
      const page1 = Array.from({ length: 100 }, (_, i) => ({ id: `a${i}`, employee_id: 'emp-9', measured_at: '2026-12-01T00:00:00Z', systolic: null, diastolic: null, temperature: null }))
      page1[0] = { id: 'p1', employee_id: 'emp-1', measured_at: '2026-12-10T00:00:00Z', systolic: 121, diastolic: 80, temperature: null } as never
      page1[1] = { id: 'p2', employee_id: 'emp-2', measured_at: '2026-12-09T00:00:00Z', systolic: null, diastolic: null, temperature: 36.6 } as never
      page1[2] = { id: 'p3', employee_id: 'emp-1', measured_at: '2026-12-02T00:00:00Z', systolic: null, diastolic: null, temperature: 36.4 } as never
      const page2 = [{ id: 'q1', employee_id: 'emp-x', measured_at: '2026-12-03T00:00:00Z', systolic: 140, diastolic: 90, pulse: 80, temperature: null }]
      vi.mocked(getMeasurements)
        .mockResolvedValueOnce({ measurements: page1, total: 101 } as never)
        .mockResolvedValueOnce({ measurements: page2, total: 101 } as never)
      const wrapper = await mountWith([BASELINE, B2], CODED)
      expect((wrapper.find('[data-testid="history-all-from"]').element as HTMLInputElement).value).toBe('2026-11-14')
      expect((wrapper.find('[data-testid="history-all-to"]').element as HTMLInputElement).value).toBe('2026-12-14')
      await wrapper.find('[data-testid="history-all-csv"]').trigger('click')
      await flush()
      expect(getMeasurements).toHaveBeenNthCalledWith(1, { date_from: '2026-11-14T00:00:00+09:00', date_to: '2026-12-14T23:59:59+09:00', page: 1, per_page: 100 }, 'tenko-monitor')
      expect(getMeasurements).toHaveBeenNthCalledWith(2, expect.objectContaining({ page: 2 }), 'tenko-monitor')
      expect(getMeasurements).toHaveBeenCalledTimes(2)
      expect(csvRows()).toEqual([
        HEADER,
        ['0003', '鈴木花子', '2026-12-09 09:00:00', null, 110, '', null, 70, '', undefined, 36.6, 36, '+0.6', 'あり', '', '', ''],
        ['0012', '山田太郎', '2026-12-02 09:00:00', null, 120, '', null, 80, '', undefined, 36.4, 36.5, '-0.1', '', '', '', ''],
        ['0012', '山田太郎', '2026-12-10 09:00:00', 121, 120, '+1', 80, 80, '+0', undefined, null, 36.5, '', '', '', 'その場で測定', '2026-12-10 09:00:00'],
        // 一覧に無い乗務員 (退職等) は社員番号・氏名・平時が空
        [undefined, undefined, '2026-12-03 09:00:00', 140, '', '', 90, '', '', 80, null, '', '', '', '', 'その場で測定', '2026-12-03 09:00:00'],
      ])
      expect(saveCsv).toHaveBeenCalledWith('CSV', '血圧体温_全員_2026-11-14_2026-12-14.csv')
      expect(wrapper.find('[data-testid="history-all-truncated"]').exists()).toBe(false)
      wrapper.unmount()
    })

    it('全員分: 空のページで止まる。期間を変えられ、開始が終了より後なら押せない', async () => {
      vi.mocked(getMeasurements).mockResolvedValue({ measurements: [], total: 999 } as never)
      const wrapper = await mountWith()
      await wrapper.find('[data-testid="history-all-from"]').setValue('2026-12-01')
      await wrapper.find('[data-testid="history-all-to"]').setValue('2026-12-05')
      await wrapper.find('[data-testid="history-all-csv"]').trigger('click')
      await flush()
      expect(getMeasurements).toHaveBeenCalledTimes(1)
      expect(getMeasurements).toHaveBeenCalledWith(expect.objectContaining({ date_from: '2026-12-01T00:00:00+09:00', date_to: '2026-12-05T23:59:59+09:00' }), 'tenko-monitor')
      expect(csvRows()).toEqual([HEADER])
      await wrapper.find('[data-testid="history-all-to"]').setValue('2026-11-30')
      expect(wrapper.find('[data-testid="history-all-csv"]').attributes('disabled')).toBeDefined()
      wrapper.unmount()
    })

    it('全員分: 50 ページで打ち切り、赤字で「途中まで」。取っている間は「取得中...」で押せない', async () => {
      const full = Array.from({ length: 100 }, (_, i) => ({ id: `m${i}`, employee_id: 'emp-1', measured_at: '2026-12-01T00:00:00Z', systolic: 120, diastolic: 80, temperature: null }))
      let resolve!: (v: unknown) => void
      vi.mocked(getMeasurements)
        .mockImplementationOnce(() => new Promise(r => { resolve = r }) as never)
        .mockResolvedValue({ measurements: full, total: 100000 } as never)
      const wrapper = await mountWith()
      await wrapper.find('[data-testid="history-all-csv"]').trigger('click')
      const btn = wrapper.find('[data-testid="history-all-csv"]')
      expect(btn.text()).toBe('取得中...')
      expect(btn.attributes('disabled')).toBeDefined()
      resolve({ measurements: full, total: 100000 })
      await flush()
      expect(getMeasurements).toHaveBeenCalledTimes(50)
      expect(csvRows()).toHaveLength(5001)
      expect(wrapper.find('[data-testid="history-all-truncated"]').text()).toBe('件数が多いため途中までです')
      expect(wrapper.find('[data-testid="history-all-csv"]').text()).toBe('全員分の CSV')
      wrapper.unmount()
    })

    it('全員分: 取得に失敗したら文言を出し、保存しない', async () => {
      vi.mocked(getMeasurements).mockRejectedValueOnce(new Error('通信エラー')).mockRejectedValueOnce('x')
      const wrapper = await mountWith()
      await wrapper.find('[data-testid="history-all-csv"]').trigger('click')
      await flush()
      expect(wrapper.find('[data-testid="history-all-error"]').text()).toBe('通信エラー')
      await wrapper.find('[data-testid="history-all-csv"]').trigger('click')
      await flush()
      expect(wrapper.find('[data-testid="history-all-error"]').text()).toBe('取得エラー')
      expect(saveCsv).not.toHaveBeenCalled()
      wrapper.unmount()
    })
  })
})
