import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import TodayPunchHistory from '~/components/TodayPunchHistory.vue'

// もとはタイムカード専用画面から切り出した部品 (Refs ippoan/alc-app#238)。
// 取得 (今日の打刻を JST で引く) / 表示 (未登録カード) / 購読での引き直し /
// unmount での購読停止 / reload・highlight の公開 を見る。

const listTimePunchesMock = vi.fn(async () => ({ punches: [] as any[] }))
const getEmployeesMock = vi.fn(async () => [] as any[])

vi.mock('~/utils/api', () => ({
  listTimePunches: (...args: any[]) => listTimePunchesMock(...args),
  getEmployees: (...args: any[]) => getEmployeesMock(...args),
}))

mockNuxtImport('useAuth', () => () => ({
  accessToken: ref(null),
}))

mockNuxtImport('useManagerDeviceToken', () => () => ({
  getManagerJwt: vi.fn(async () => 'seat-jwt'),
}))

const deviceJwtReady = ref(false)
mockNuxtImport('useDeviceToken', () => () => ({
  getDeviceJwt: vi.fn(() => null),
  hasDeviceJwt: deviceJwtReady,
}))

/** onMounted の await 群と watch の後段を流し切る */
const flush = () => new Promise(resolve => setTimeout(resolve, 0))

let watchOnChange: (() => void) | null = null
const watchConnectMock = vi.fn(async () => {})
const watchStopMock = vi.fn()
let watchGetToken: (() => unknown) | null = null
mockNuxtImport('useTimecardWatch', () => (options: { onChange: () => void, getToken: () => unknown }) => {
  watchOnChange = options.onChange
  watchGetToken = options.getToken
  return {
    isConnected: ref(false),
    connect: watchConnectMock,
    stop: watchStopMock,
  }
})

describe('TodayPunchHistory — 今日の打刻の取得と表示', () => {
  beforeEach(() => {
    listTimePunchesMock.mockClear()
    getEmployeesMock.mockClear()
    watchConnectMock.mockClear()
    watchStopMock.mockClear()
    watchOnChange = null
  })

  it('本日の打刻を JST の今日で引く (date_from が渡る)', async () => {
    const wrapper = await mountSuspended(TodayPunchHistory)
    expect(listTimePunchesMock).toHaveBeenCalledWith(
      expect.objectContaining({ date_from: expect.any(String), per_page: 200 }),
      'default',
    )
    expect(getEmployeesMock).toHaveBeenCalledWith('default')
    wrapper.unmount()
  })

  it('取得成功で 0 件なら「本日の打刻はまだありません」を出す', async () => {
    const wrapper = await mountSuspended(TodayPunchHistory)
    await flush()
    expect(wrapper.text()).toContain('本日の打刻はまだありません')
    wrapper.unmount()
  })

  it('取得が完了するまでは「読み込み中…」を出す (「まだありません」ではない)', async () => {
    let resolvePunches: ((v: { punches: any[] }) => void) | undefined
    listTimePunchesMock.mockImplementationOnce(() => new Promise((resolve) => { resolvePunches = resolve }))
    const wrapper = await mountSuspended(TodayPunchHistory)
    await flush()
    expect(wrapper.text()).toContain('読み込み中…')
    expect(wrapper.text()).not.toContain('本日の打刻はまだありません')

    // 取得が完了すれば「まだありません」に切り替わる
    resolvePunches!({ punches: [] })
    await flush()
    expect(wrapper.text()).toContain('本日の打刻はまだありません')
    wrapper.unmount()
  })

  it('取得に失敗したら「打刻履歴を読み込めませんでした」を出す (「まだありません」でも「読み込み中…」のままでもない、Refs #238)', async () => {
    listTimePunchesMock.mockRejectedValueOnce(new Error('network error'))
    const wrapper = await mountSuspended(TodayPunchHistory)
    await flush()
    expect(wrapper.text()).toContain('打刻履歴を読み込めませんでした')
    expect(wrapper.text()).not.toContain('本日の打刻はまだありません')
    expect(wrapper.text()).not.toContain('読み込み中…')
    wrapper.unmount()
  })

  it('社員解決できたタップは社員名を、未解決の未登録カードは「未登録カード <id>」を出す', async () => {
    getEmployeesMock.mockResolvedValueOnce([{ id: 'emp-1', name: '山田太郎' }] as any)
    listTimePunchesMock.mockResolvedValueOnce({
      punches: [
        { id: 'p1', employee_id: 'emp-1', employee_name: null, card_id: null, punched_at: '2026-09-11T00:00:00Z' },
        { id: 'p2', employee_id: null, employee_name: null, card_id: 'card-xyz', punched_at: '2026-09-11T00:01:00Z' },
      ],
    })
    const wrapper = await mountSuspended(TodayPunchHistory)
    // mountSuspended は onMounted 内の await 群の完了までは待たない (Suspense は
    // setup() の非同期のみを見る) ので、DOM への反映を明示的に待つ
    await flush()
    expect(wrapper.text()).toContain('山田太郎')
    expect(wrapper.text()).toContain('未登録カード card-xyz')
    wrapper.unmount()
  })

  it('★ 測定と結ばれた行は「点呼」とアルコール値を出す (0 は通常、0 より上は赤)。結ばれていない行は今どおり (Refs ippoan/alc-app#436)', async () => {
    listTimePunchesMock.mockResolvedValueOnce({
      punches: [
        { id: 'p1', employee_id: null, employee_name: '田中太郎', card_id: null, measurement_id: 'm-1', alcohol_level: 0.05, result: 'normal', tenko_recorded: false, punched_at: '2026-10-20T00:02:00Z' },
        { id: 'p2', employee_id: null, employee_name: '鈴木花子', card_id: null, measurement_id: 'm-2', alcohol_level: 0, result: 'normal', tenko_recorded: true, punched_at: '2026-10-20T00:01:00Z' },
        { id: 'p3', employee_id: null, employee_name: '佐藤次郎', card_id: null, punched_at: '2026-10-20T00:00:00Z' },
      ],
    })
    const wrapper = await mountSuspended(TodayPunchHistory)
    await flush()
    const rows = wrapper.findAll('tbody tr')
    expect(rows).toHaveLength(3)

    expect(rows[0]!.find('[data-testid="today-punch-tenko"]').text()).toBe('点呼')
    expect(rows[0]!.find('[data-testid="today-punch-alcohol-value"]').text()).toBe('0.050 mg/L')
    const detected = rows[0]!.find('[data-testid="today-punch-alcohol-result"]')
    expect(detected.text()).toBe('検知')
    expect(detected.classes()).toContain('bg-red-100')
    expect(rows[0]!.find('[data-testid="today-punch-tenko-status"]').exists()).toBe(true)

    expect(rows[1]!.find('[data-testid="today-punch-alcohol-value"]').text()).toBe('0.0 mg/L')
    const normal = rows[1]!.find('[data-testid="today-punch-alcohol-result"]')
    expect(normal.text()).toBe('正常')
    expect(normal.classes()).toContain('bg-green-100')
    expect(rows[1]!.find('[data-testid="today-punch-tenko-status"]').exists()).toBe(false)

    expect(rows[2]!.find('[data-testid="today-punch-tenko"]').exists()).toBe(false)
    expect(rows[2]!.text()).toContain('佐藤次郎')
    wrapper.unmount()
  })

  it('★ 打刻時刻に出どころ (端末 / 受信) を添える。返さない backend では添えない', async () => {
    listTimePunchesMock.mockResolvedValueOnce({
      punches: [
        { id: 'p1', employee_id: null, employee_name: 'a', card_id: null, punched_at: '2026-10-20T00:02:00Z', punched_at_source: 'device' },
        { id: 'p2', employee_id: null, employee_name: 'b', card_id: null, punched_at: '2026-10-20T00:01:00Z', punched_at_source: 'received' },
        { id: 'p3', employee_id: null, employee_name: 'c', card_id: null, punched_at: '2026-10-20T00:00:00Z' },
      ],
    })
    const wrapper = await mountSuspended(TodayPunchHistory)
    await flush()
    const rows = wrapper.findAll('tbody tr')
    const source = (i: number) => rows[i]!.find('[data-testid="today-punch-time-source"]')
    expect(source(0).text()).toBe('端末')
    expect(source(1).text()).toBe('受信')
    expect(source(1).attributes('title')).toContain('サーバが受け取った時刻')
    expect(source(2).exists()).toBe(false)
    wrapper.unmount()
  })

  it('★ 名前の列 (バッジ並び) と時刻の列 (時刻 + 受信) は折り返さず、収まらない幅では枠ごと横にずらす (Refs #676)', async () => {
    listTimePunchesMock.mockResolvedValueOnce({
      punches: [
        { id: 'p1', employee_id: null, employee_name: 'a', card_id: null, measurement_id: 'm-p1', tenko_method: '遠隔点呼', tenko_type: 'post_operation', tenko_status: 'cancelled', tenko_recorded: true, alcohol_level: 0, result: 'normal', punched_at: '2026-10-20T00:00:00Z', punched_at_source: 'received' },
      ],
    })
    const wrapper = await mountSuspended(TodayPunchHistory)
    await flush()
    const row = wrapper.find('tbody tr')
    expect(row.find('[data-testid="today-punch-name-cell"]').classes()).toContain('whitespace-nowrap')
    expect(row.find('[data-testid="today-punch-time-cell"]').classes()).toContain('whitespace-nowrap')
    expect(row.find('[data-testid="today-punch-time-cell"] [data-testid="today-punch-time-source"]').text()).toBe('受信')
    expect(wrapper.find('[data-testid="today-punch-scroll"]').classes()).toEqual(expect.arrayContaining(['overflow-x-auto', 'overflow-y-auto']))
    wrapper.unmount()
  })

  it('★ 点呼のバッジは区分 (IT・対面・遠隔。末尾の「点呼」は外す)、状態は判定待ち・中止を添える。済は添えない', async () => {
    const row = (id: string, extra: Record<string, unknown>) => ({
      id, employee_id: null, employee_name: id, card_id: null, measurement_id: `m-${id}`, punched_at: '2026-10-20T00:00:00Z', ...extra,
    })
    listTimePunchesMock.mockResolvedValueOnce({
      punches: [
        row('a', { tenko_method: 'IT点呼', tenko_status: 'judgment_pending', tenko_recorded: true }),
        row('b', { tenko_method: 'IT点呼', manager_judgment_method: 'in_person', tenko_status: 'completed', tenko_recorded: true }),
        row('c', { tenko_method: '遠隔点呼', tenko_status: 'cancelled', tenko_recorded: true }),
      ],
    })
    const wrapper = await mountSuspended(TodayPunchHistory)
    await flush()
    const rows = wrapper.findAll('tbody tr')
    const badge = (i: number) => rows[i]!.find('[data-testid="today-punch-tenko"]').text()
    const status = (i: number) => rows[i]!.find('[data-testid="today-punch-tenko-status"]')
    expect(badge(0)).toBe('IT')
    expect(status(0).text()).toBe('判定待ち')
    expect(status(0).classes()).toContain('text-gray-500')
    expect(status(0).classes()).not.toContain('bg-red-100')
    expect(badge(1)).toBe('対面')
    expect(status(1).exists()).toBe(false)
    expect(badge(2)).toBe('遠隔')
    expect(status(2).text()).toBe('中止')
    expect(status(2).classes()).toEqual(expect.arrayContaining(['bg-red-100', 'text-red-800']))
    expect(status(2).classes()).not.toContain('text-gray-500')
    wrapper.unmount()
  })

  it('★ 種別は区分の前に灰色のバッジで「業前」「業後」。返さない backend では出さない', async () => {
    const row = (id: string, extra: Record<string, unknown>) => ({
      id, employee_id: null, employee_name: id, card_id: null, measurement_id: `m-${id}`, tenko_method: 'IT点呼', punched_at: '2026-10-20T00:00:00Z', ...extra,
    })
    listTimePunchesMock.mockResolvedValueOnce({
      punches: [row('a', { tenko_type: 'pre_operation' }), row('b', { tenko_type: 'post_operation' }), row('c', {})],
    })
    const wrapper = await mountSuspended(TodayPunchHistory)
    await flush()
    const rows = wrapper.findAll('tbody tr')
    const type = (i: number) => rows[i]!.find('[data-testid="today-punch-tenko-type"]')
    expect(type(0).text()).toBe('業前')
    expect(type(0).classes()).toEqual(expect.arrayContaining(['bg-gray-100', 'text-gray-700']))
    expect(type(0).element.nextElementSibling?.getAttribute('data-testid')).toBe('today-punch-tenko')
    expect(type(1).text()).toBe('業後')
    expect(type(2).exists()).toBe(false)
    wrapper.unmount()
  })

  it('★ 「中止」は「正常」と同じ形のバッジ (class の差は色だけ)', async () => {
    listTimePunchesMock.mockResolvedValueOnce({
      punches: [
        { id: 'p1', employee_id: null, employee_name: 'a', card_id: null, measurement_id: 'm-1', alcohol_level: 0, result: 'normal', tenko_method: '遠隔点呼', tenko_status: 'cancelled', tenko_recorded: true, punched_at: '2026-10-20T00:00:00Z' },
      ],
    })
    const wrapper = await mountSuspended(TodayPunchHistory)
    await flush()
    const shape = (testid: string) =>
      wrapper.find(`[data-testid="${testid}"]`).classes().filter(c => !/^(bg|text)-[a-z]+-\d+$/.test(c)).sort()
    expect(wrapper.find('[data-testid="today-punch-alcohol-result"]').text()).toBe('正常')
    expect(wrapper.find('[data-testid="today-punch-tenko-status"]').text()).toBe('中止')
    expect(shape('today-punch-tenko-status')).toEqual(shape('today-punch-alcohol-result'))
    wrapper.unmount()
  })

  it('結ばれていても結果がまだ無い行は「点呼」だけを出す', async () => {
    listTimePunchesMock.mockResolvedValueOnce({
      punches: [
        { id: 'p1', employee_id: null, employee_name: '田中太郎', card_id: null, measurement_id: 'm-1', alcohol_level: null, result: null, punched_at: '2026-10-20T00:00:00Z' },
      ],
    })
    const wrapper = await mountSuspended(TodayPunchHistory)
    await flush()
    expect(wrapper.find('[data-testid="today-punch-tenko"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="today-punch-alcohol-value"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="today-punch-alcohol-result"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('card_kind が license の行だけ「免許」チップを出す (Refs ippoan/rust-alc-api#644)', async () => {
    listTimePunchesMock.mockResolvedValueOnce({
      punches: [
        { id: 'p1', employee_id: null, employee_name: '田中太郎', card_id: null, card_kind: 'license', punched_at: '2026-09-16T00:00:00Z' },
        { id: 'p2', employee_id: null, employee_name: '鈴木花子', card_id: null, card_kind: 'felica_idm', punched_at: '2026-09-16T00:01:00Z' },
        { id: 'p3', employee_id: null, employee_name: '佐藤次郎', card_id: null, card_kind: null, punched_at: '2026-09-16T00:02:00Z' },
      ],
    })
    const wrapper = await mountSuspended(TodayPunchHistory)
    await flush()

    const rows = wrapper.findAll('tbody tr')
    const licenseRow = rows.find(r => r.text().includes('田中太郎'))!
    const felicaRow = rows.find(r => r.text().includes('鈴木花子'))!
    const browserRow = rows.find(r => r.text().includes('佐藤次郎'))!

    expect(licenseRow.text()).toContain('免許')
    expect(felicaRow.text()).not.toContain('免許')
    expect(browserRow.text()).not.toContain('免許')
    wrapper.unmount()
  })

  it('★ 携帯での打刻は「携帯」、社員番号を打った打刻は「手入力」と出す (Refs ippoan/alc-app#1250)', async () => {
    listTimePunchesMock.mockResolvedValueOnce({
      punches: [
        { id: 'p1', employee_id: null, employee_name: '田中太郎', card_id: null, card_kind: 'phone', punched_at: '2026-09-16T00:00:00Z' },
        { id: 'p2', employee_id: null, employee_name: '鈴木花子', card_id: null, card_kind: 'manual', punched_at: '2026-09-16T00:01:00Z' },
        { id: 'p3', employee_id: null, employee_name: '佐藤次郎', card_id: null, card_kind: null, punched_at: '2026-09-16T00:02:00Z' },
      ],
    })
    const wrapper = await mountSuspended(TodayPunchHistory)
    await flush()

    const rows = wrapper.findAll('tbody tr')
    const phoneRow = rows.find(r => r.text().includes('田中太郎'))!
    const manualRow = rows.find(r => r.text().includes('鈴木花子'))!
    const browserRow = rows.find(r => r.text().includes('佐藤次郎'))!

    expect(phoneRow.text()).toContain('携帯')
    expect(phoneRow.text()).not.toContain('手入力')
    expect(manualRow.text()).toContain('手入力')
    expect(browserRow.text()).not.toContain('携帯')
    wrapper.unmount()
  })

  it('card_kind の 3 値 (license / IC / チップ無し) で表示するチップが分かれる (Refs ippoan/rust-alc-api#644)', async () => {
    listTimePunchesMock.mockResolvedValueOnce({
      punches: [
        { id: 'p1', employee_id: null, employee_name: '一郎', card_id: null, card_kind: 'license', punched_at: '2026-09-17T00:00:00Z' },
        { id: 'p2', employee_id: null, employee_name: '二郎', card_id: null, card_kind: 'felica_idm', punched_at: '2026-09-17T00:01:00Z' },
        { id: 'p3', employee_id: null, employee_name: '三郎', card_id: null, card_kind: 'nfca_uid', punched_at: '2026-09-17T00:02:00Z' },
        { id: 'p4', employee_id: null, employee_name: '四郎', card_id: null, card_kind: null, punched_at: '2026-09-17T00:03:00Z' },
        // card_kind フィールド自体が無い (サーバが古い場合の防御)
        { id: 'p5', employee_id: null, employee_name: '五郎', card_id: null, punched_at: '2026-09-17T00:04:00Z' },
      ],
    })
    const wrapper = await mountSuspended(TodayPunchHistory)
    await flush()

    const rows = wrapper.findAll('tbody tr')
    const licenseRow = rows.find(r => r.text().includes('一郎'))!
    const felicaRow = rows.find(r => r.text().includes('二郎'))!
    const nfcaRow = rows.find(r => r.text().includes('三郎'))!
    const nullRow = rows.find(r => r.text().includes('四郎'))!
    const undefinedRow = rows.find(r => r.text().includes('五郎'))!

    // license → 免許チップのみ
    expect(licenseRow.text()).toContain('免許')
    expect(licenseRow.text()).not.toContain('IC')

    // felica_idm → IC チップのみ
    expect(felicaRow.text()).toContain('IC')
    expect(felicaRow.text()).not.toContain('免許')

    // nfca_uid → IC チップ
    expect(nfcaRow.text()).toContain('IC')
    expect(nfcaRow.text()).not.toContain('免許')

    // card_kind: null → どちらのチップも出ない
    expect(nullRow.text()).not.toContain('免許')
    expect(nullRow.text()).not.toContain('IC')

    // card_kind フィールドが無い (undefined) → どちらのチップも出ない
    expect(undefinedRow.text()).not.toContain('免許')
    expect(undefinedRow.text()).not.toContain('IC')

    wrapper.unmount()
  })

  it('購読の onChange が呼ばれたら一覧を引き直す', async () => {
    const wrapper = await mountSuspended(TodayPunchHistory)
    listTimePunchesMock.mockClear()
    expect(watchOnChange).toBeTruthy()
    watchOnChange!()
    await Promise.resolve()
    expect(listTimePunchesMock).toHaveBeenCalled()
    wrapper.unmount()
  })

  it('unmount で購読を止める', async () => {
    const wrapper = await mountSuspended(TodayPunchHistory)
    expect(watchStopMock).not.toHaveBeenCalled()
    wrapper.unmount()
    expect(watchStopMock).toHaveBeenCalled()
  })
})

describe('TodayPunchHistory — reload / highlight の公開 (親から呼ぶ)', () => {
  beforeEach(() => {
    listTimePunchesMock.mockClear()
    getEmployeesMock.mockClear()
  })

  it('reload() で引き直し、先頭行 (直近の打刻) をハイライトする', async () => {
    listTimePunchesMock.mockResolvedValueOnce({ punches: [] })
    const wrapper = await mountSuspended(TodayPunchHistory)

    listTimePunchesMock.mockResolvedValueOnce({
      punches: [
        { id: 'new-1', employee_id: null, employee_name: '鈴木花子', card_id: null, punched_at: '2026-09-11T01:00:00Z' },
      ],
    })
    await (wrapper.vm as any).reload()
    await wrapper.vm.$nextTick()

    expect(wrapper.text()).toContain('鈴木花子')
    expect(wrapper.find('.bg-green-100').exists()).toBe(true)
    wrapper.unmount()
  })

  it('highlight(null) で強調を消せる', async () => {
    listTimePunchesMock.mockResolvedValueOnce({
      punches: [
        { id: 'p1', employee_id: null, employee_name: '佐藤一郎', card_id: null, punched_at: '2026-09-11T01:00:00Z' },
      ],
    })
    const wrapper = await mountSuspended(TodayPunchHistory)
    ;(wrapper.vm as any).highlight('p1')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.bg-green-100').exists()).toBe(true)

    ;(wrapper.vm as any).highlight(null)
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.bg-green-100').exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('TodayPunchHistory — 端末 JWT が取れたら一覧を引き直す (Refs #238)', () => {
  beforeEach(() => {
    deviceJwtReady.value = false
    getEmployeesMock.mockClear()
    listTimePunchesMock.mockClear()
  })

  it('hasDeviceJwt が true になったら employees と本日の打刻を引き直す', async () => {
    const wrapper = await mountSuspended(TodayPunchHistory)
    await flush()
    expect(getEmployeesMock).toHaveBeenCalledTimes(1)
    expect(listTimePunchesMock).toHaveBeenCalledTimes(1)

    deviceJwtReady.value = true
    await flush()
    expect(getEmployeesMock).toHaveBeenCalledTimes(2)
    expect(listTimePunchesMock).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })

  it('JWT が無くて最初の取得が失敗しても、hasDeviceJwt が true になったら取り直して表示する (index.vue に置いたときの再現、Refs #238)', async () => {
    listTimePunchesMock.mockRejectedValueOnce(new Error('unauthorized'))
    const wrapper = await mountSuspended(TodayPunchHistory)
    await flush()
    // JWT 無しの最初の取得は失敗 → 「まだありません」ではなく「読み込めませんでした」
    expect(wrapper.text()).toContain('打刻履歴を読み込めませんでした')
    expect(wrapper.text()).not.toContain('本日の打刻はまだありません')

    listTimePunchesMock.mockResolvedValueOnce({
      punches: [
        { id: 'p1', employee_id: null, employee_name: '田中次郎', card_id: null, punched_at: '2026-09-11T02:00:00Z' },
      ],
    })
    deviceJwtReady.value = true
    await flush()
    expect(wrapper.text()).toContain('田中次郎')
    expect(wrapper.text()).not.toContain('読み込み中…')
    expect(wrapper.text()).not.toContain('読み込めませんでした')
    wrapper.unmount()
  })

  it('hasDeviceJwt が false に戻っても (抜線でキャッシュ破棄) 引き直さない', async () => {
    deviceJwtReady.value = true
    const wrapper = await mountSuspended(TodayPunchHistory)
    await flush()
    getEmployeesMock.mockClear()
    listTimePunchesMock.mockClear()

    deviceJwtReady.value = false
    await flush()
    expect(getEmployeesMock).not.toHaveBeenCalled()
    expect(listTimePunchesMock).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})

describe('TodayPunchHistory — 打刻を測定の案内へ渡さない (他の営業所の端末で反応させない)', () => {
  beforeEach(() => {
    listTimePunchesMock.mockClear()
    getEmployeesMock.mockClear()
    watchOnChange = null
  })

  it('★ 打刻の合図で引き直しても、最新の打刻を呼び出し元へ上げない', async () => {
    listTimePunchesMock.mockResolvedValue({ punches: [] })
    const wrapper = await mountSuspended(TodayPunchHistory)
    await flush()

    // 一覧はテナント全体の打刻。上げると他の営業所の端末の打刻でもこの端末が反応する
    listTimePunchesMock.mockResolvedValue({
      punches: [
        { id: 'p9', employee_id: 'emp-1', employee_name: '佐藤次郎', card_id: null, card_kind: 'felica_idm', punched_at: '2026-09-17T00:05:00Z' },
      ],
    })
    const calls = listTimePunchesMock.mock.calls.length
    watchOnChange!()
    await flush()

    expect(listTimePunchesMock.mock.calls.length).toBe(calls + 1)
    expect(wrapper.text()).toContain('佐藤次郎')
    expect(wrapper.emitted('latest')).toBeUndefined()
    wrapper.unmount()
  })
})

describe('TodayPunchHistory — 点呼受付の「昨日・今日の点呼履歴」(days=2・席の鍵・最小化)', () => {
  beforeEach(() => {
    // 前の describe で使われずに残った mockResolvedValueOnce を捨てる
    listTimePunchesMock.mockReset()
    listTimePunchesMock.mockImplementation(async () => ({ punches: [] }))
    getEmployeesMock.mockClear()
    localStorage.removeItem('punch-history-collapsed')
  })

  it('★ 昨日の 0 時から席の鍵で引き、昨日の行に「昨日」を付けて件数で切らずに全部出す', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-16T03:00:00Z')) // JST 12-16 12:00
    const punches = Array.from({ length: 25 }, (_, i) => ({
      id: `p${i}`, employee_id: null, employee_name: `社員${i}`, card_id: null,
      // 先頭 5 件は今日 (JST 12-16)、残りは昨日 (JST 12-15)
      punched_at: i < 5 ? '2026-12-16T00:00:00Z' : '2026-12-15T05:00:00Z',
    }))
    listTimePunchesMock.mockResolvedValueOnce({ punches })
    const wrapper = await mountSuspended(TodayPunchHistory, { props: { days: 2, scope: 'manager-device', collapsible: true } })
    await flush()
    expect(listTimePunchesMock).toHaveBeenCalledWith({ date_from: '2026-12-14T15:00:00.000Z', per_page: 200 }, 'manager-device')
    expect(getEmployeesMock).toHaveBeenCalledWith('manager-device')
    expect(wrapper.text()).toContain('昨日 12/15・今日 12/16 の点呼履歴')
    const times = wrapper.findAll('[data-testid="today-punch-time-cell"]').map(c => c.text())
    expect(times).toHaveLength(25)
    expect(times[0]).toMatch(/^12\/16 /)
    expect(times[5]).toMatch(/^12\/15 /)
    vi.useRealTimers()
    wrapper.unmount()
  })

  it('★ 点呼受付 (席の鍵) は購読も席の鍵で張る。既定はキオスクの鍵を選ぶ', async () => {
    const desk = await mountSuspended(TodayPunchHistory, { props: { days: 2, scope: 'manager-device' } })
    expect(await watchGetToken!()).toBe('seat-jwt')
    desk.unmount()
    const kiosk = await mountSuspended(TodayPunchHistory)
    // キオスクの鍵 (mock は null を返す) を selectSendToken で選ぶ経路を通る
    expect(await watchGetToken!()).toBeNull()
    kiosk.unmount()
  })

  it('0 件なら「昨日・今日の打刻はまだありません」(見出しは出したまま)', async () => {
    const wrapper = await mountSuspended(TodayPunchHistory, { props: { days: 2, scope: 'manager-device', collapsible: true } })
    await flush()
    expect(wrapper.text()).toMatch(/昨日 \d+\/\d+・今日 \d+\/\d+ の点呼履歴/)
    expect(wrapper.text()).toContain('昨日・今日の打刻はまだありません')
    wrapper.unmount()
  })

  it('★ 最小化すると一覧を隠して件数だけ出し、端末に覚える。開くと戻る', async () => {
    listTimePunchesMock.mockResolvedValueOnce({
      punches: [{ id: 'p1', employee_id: null, employee_name: '田中太郎', card_id: null, punched_at: '2026-12-16T00:00:00Z' }],
    })
    const wrapper = await mountSuspended(TodayPunchHistory, { props: { days: 2, scope: 'manager-device', collapsible: true } })
    await flush()
    const toggle = wrapper.find('[data-testid="punch-history-toggle"]')
    expect(toggle.text()).toBe('最小化')
    expect(toggle.attributes('aria-expanded')).toBe('true')
    const card = wrapper.find('[data-testid="punch-history"]')
    expect(card.attributes('data-collapsed')).toBe('false')
    // 表の高さは渡されたクラスで決める。渡さなければ今までどおり
    const scroll = () => wrapper.find('[data-testid="today-punch-scroll"]').classes()
    expect(scroll()).toContain('max-h-[calc(100vh-10rem)]')
    await wrapper.setProps({ scrollClass: 'xl:max-h-none' })
    expect(scroll()).toEqual(['overflow-y-auto', 'overflow-x-auto', 'xl:max-h-none'])
    await toggle.trigger('click')
    expect(card.attributes('data-collapsed')).toBe('true')
    expect(wrapper.text()).not.toContain('田中太郎')
    expect(wrapper.text()).toContain('(1 件)')
    expect(toggle.text()).toBe('開く')
    expect(localStorage.getItem('punch-history-collapsed')).toBe('1')
    await toggle.trigger('click')
    expect(wrapper.text()).toContain('田中太郎')
    expect(localStorage.getItem('punch-history-collapsed')).toBe('0')
    wrapper.unmount()
  })

  it('最小化した状態は開き直しても残る (読み込み中は件数を出さない)', async () => {
    localStorage.setItem('punch-history-collapsed', '1')
    let resolvePunches: ((v: { punches: any[] }) => void) | undefined
    listTimePunchesMock.mockImplementationOnce(() => new Promise((resolve) => { resolvePunches = resolve }))
    const wrapper = await mountSuspended(TodayPunchHistory, { props: { days: 2, scope: 'manager-device', collapsible: true } })
    await flush()
    expect(wrapper.find('[data-testid="punch-history-toggle"]').text()).toBe('開く')
    expect(wrapper.text()).not.toContain('件)')
    expect(wrapper.text()).not.toContain('読み込み中…')
    resolvePunches!({ punches: [] })
    await flush()
    expect(wrapper.text()).toContain('(0 件)')
    wrapper.unmount()
  })

  it('collapsible でなければ覚えた状態を読まず、最小化のボタンも出さない', async () => {
    localStorage.setItem('punch-history-collapsed', '1')
    listTimePunchesMock.mockResolvedValueOnce({
      punches: [{ id: 'p1', employee_id: null, employee_name: '田中太郎', card_id: null, punched_at: '2026-12-16T00:00:00Z' }],
    })
    const wrapper = await mountSuspended(TodayPunchHistory)
    await flush()
    expect(wrapper.find('[data-testid="punch-history-toggle"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('田中太郎')
    wrapper.unmount()
  })
})

describe('TodayPunchHistory — 日付の切り替わりの太い線', () => {
  it.each([
    ['★ 2 日の一覧では、日付 (日本時間) が変わる行にだけ引く', { days: 2 as const }, ['2026-12-20T01:00:00Z', '2026-12-19T15:00:00Z', '2026-12-19T14:59:59Z', '2026-12-19T01:00:00Z'], [false, false, true, false]],
    ['1 日分だけなら引かない', {}, ['2026-12-20T01:00:00Z', '2026-12-19T15:00:00Z'], [false, false]],
  ])('%s', async (_name, props, times, expected) => {
    listTimePunchesMock.mockResolvedValueOnce({ punches: times.map((punched_at, i) => ({ id: `p${i}`, employee_id: null, employee_name: '架空 太郎', card_id: null, punched_at })) })
    const wrapper = await mountSuspended(TodayPunchHistory, { props })
    await flush()
    expect(wrapper.findAll('tbody tr').map(r => r.attributes('class')!.includes('shadow-[inset'))).toEqual(expected)
    wrapper.unmount()
  })
})

describe('TodayPunchHistory — 点呼受付の日付の移動', () => {
  const PROPS = { days: 2 as const, scope: 'manager-device' as const, collapsible: true }
  beforeEach(() => {
    listTimePunchesMock.mockReset()
    listTimePunchesMock.mockImplementation(async () => ({ punches: [] }))
    localStorage.removeItem('punch-history-collapsed')
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-16T03:00:00Z')) // JST 12-16 12:00
  })
  afterEach(() => { vi.useRealTimers() })

  const lastFilter = () => listTimePunchesMock.mock.calls.at(-1)![0]

  it('★ 前の日へ動かすと、その日と前の日を日の終わりまでで引き、見出しと前の日の行に日付を出す', async () => {
    const wrapper = await mountSuspended(TodayPunchHistory, { props: PROPS })
    await flush()
    expect(wrapper.find('[data-testid="punch-history-next"]').attributes('disabled')).toBeDefined()
    expect(wrapper.find('[data-testid="punch-history-today"]').exists()).toBe(false)
    expect((wrapper.find('[data-testid="punch-history-date"]').element as HTMLInputElement).value).toBe('2026-12-16')

    listTimePunchesMock.mockResolvedValueOnce({
      punches: [
        { id: 'a', employee_id: null, employee_name: '見ている日', card_id: null, punched_at: '2026-12-15T01:00:00Z' },
        { id: 'b', employee_id: null, employee_name: '前の日', card_id: null, punched_at: '2026-12-14T01:00:00Z' },
      ],
    })
    await wrapper.find('[data-testid="punch-history-prev"]').trigger('click')
    await flush()
    expect(lastFilter()).toEqual({ date_from: '2026-12-13T15:00:00.000Z', date_to: '2026-12-15T14:59:59.999Z', per_page: 200 })
    expect(wrapper.text()).toContain('12/14・12/15 の点呼履歴')
    const times = wrapper.findAll('[data-testid="today-punch-time-cell"]').map(c => c.text())
    expect(times[0]).toMatch(/^12\/15 /)
    expect(times[1]).toMatch(/^12\/14 /)
    expect(wrapper.find('[data-testid="punch-history-next"]').attributes('disabled')).toBeUndefined()
    expect(wrapper.find('[data-testid="punch-history-today"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('次の日で今日まで戻ると「昨日・今日」に戻り、今日に付いていく (date_to を付けない)', async () => {
    const wrapper = await mountSuspended(TodayPunchHistory, { props: PROPS })
    await flush()
    await wrapper.find('[data-testid="punch-history-prev"]').trigger('click')
    await flush()
    await wrapper.find('[data-testid="punch-history-next"]').trigger('click')
    await flush()
    expect(lastFilter()).toEqual({ date_from: '2026-12-14T15:00:00.000Z', per_page: 200 })
    expect(wrapper.text()).toContain('昨日 12/15・今日 12/16 の点呼履歴')
    expect(wrapper.find('[data-testid="punch-history-today"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('日付の欄で選んだ日へ飛ぶ。「今日へ」で戻る。空・今日以降・同じ日は引き直さない (今日以降は今日扱い)', async () => {
    const wrapper = await mountSuspended(TodayPunchHistory, { props: PROPS })
    await flush()
    const input = wrapper.find('[data-testid="punch-history-date"]')
    await input.setValue('2026-12-10')
    await flush()
    expect(lastFilter()).toEqual({ date_from: '2026-12-08T15:00:00.000Z', date_to: '2026-12-10T14:59:59.999Z', per_page: 200 })
    expect(wrapper.text()).toContain('この 2 日の打刻はありません')

    const calls = listTimePunchesMock.mock.calls.length
    await input.setValue('')
    await input.setValue('2026-12-10')
    await flush()
    expect(listTimePunchesMock.mock.calls.length).toBe(calls)

    await wrapper.find('[data-testid="punch-history-today"]').trigger('click')
    await flush()
    expect(lastFilter()).toEqual({ date_from: '2026-12-14T15:00:00.000Z', per_page: 200 })
    await input.setValue('2026-12-20')
    await flush()
    expect(listTimePunchesMock.mock.calls.length).toBe(calls + 1)
    wrapper.unmount()
  })

  it('★ 日付を続けて動かしたとき、古い日の応答 (成功でも失敗でも) で新しい日の一覧を上書きしない', async () => {
    const wrapper = await mountSuspended(TodayPunchHistory, { props: PROPS })
    await flush()
    let resolveOld: ((v: { punches: any[] }) => void) | undefined
    let rejectOld: ((e: Error) => void) | undefined
    listTimePunchesMock.mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve }))
    listTimePunchesMock.mockImplementationOnce(() => new Promise((_, reject) => { rejectOld = reject }))
    listTimePunchesMock.mockResolvedValueOnce({
      punches: [{ id: 'n', employee_id: null, employee_name: '新しい日', card_id: null, punched_at: '2026-12-13T01:00:00Z' }],
    })
    const prev = wrapper.find('[data-testid="punch-history-prev"]')
    await prev.trigger('click')
    await prev.trigger('click')
    await prev.trigger('click')
    await flush()
    expect(wrapper.text()).toContain('新しい日')
    resolveOld!({ punches: [{ id: 'o', employee_id: null, employee_name: '古い日', card_id: null, punched_at: '2026-12-15T01:00:00Z' }] })
    rejectOld!(new Error('late'))
    await flush()
    expect(wrapper.text()).toContain('新しい日')
    expect(wrapper.text()).not.toContain('古い日')
    expect(wrapper.text()).not.toContain('読み込めませんでした')
    wrapper.unmount()
  })

  it('今日だけの一覧 (通常点呼) には日付の移動を出さない', async () => {
    const wrapper = await mountSuspended(TodayPunchHistory)
    await flush()
    expect(wrapper.find('[data-testid="punch-history-date-nav"]').exists()).toBe(false)
    wrapper.unmount()
  })
})
