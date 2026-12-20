import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { nextTick, ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import OfficeShortNames from '~/components/OfficeShortNames.vue'
import PhoneCallHistory from '~/components/PhoneCallHistory.vue'
import PhoneBookModal from '~/components/PhoneBookModal.vue'
import PhoneCallPositions from '~/components/PhoneCallPositions.vue'
import type { PhoneReadLog, RegisteredPhone } from '~/composables/useActiveRooms'
import { readReloadContext, resetReloadContext } from '~/composables/useKioskScreen'
import { MANAGER_DEVICE_AUTH_FAILED_MESSAGE } from '~/utils/api'

const h = vi.hoisted(() => ({ list: vi.fn(), save: vi.fn(), remove: vi.fn(), name: vi.fn(), relink: vi.fn(), book: vi.fn(), positions: vi.fn(), offices: vi.fn() }))
const changes = ref(0)
const reading = { isReading: ref(false), message: ref<string | null>(null), phones: ref<RegisteredPhone[]>([]), log: ref<PhoneReadLog[]>([]), read: vi.fn() }
mockNuxtImport('usePhoneHistoryRead', () => () => reading)
mockNuxtImport('usePhoneCallChanges', () => () => changes)
mockNuxtImport('useManagerDeviceToken', () => () => ({ managerJwtRecoveredCount: ref(0) }))
vi.mock('~/utils/api', async importOriginal => ({
  ...await importOriginal<object>(), listPhoneCalls: h.list, savePhoneCall: h.save, deletePhoneCall: h.remove, setPhoneName: h.name, relinkPhoneCalls: h.relink, listPhoneBook: h.book, listPhoneCallPositions: h.positions, listOfficeShortNames: h.offices,
}))

const MAC = '02:00:00:00:00:0a'
const call = (extra = {}) => ({
  id: 'c1', source: 'auto', phone_mac: MAC, caller_number: '0300000000', caller_name: null, memo: null,
  started_at: '2026-12-20T07:03:36Z', answered_at: null, ended_at: null, dev: false,
  employee_id: null, employee_name: null, employee_code: null, ...extra,
})

describe('PhoneCallHistory', () => {
  let w: Awaited<ReturnType<typeof mountSuspended>>
  const ask = vi.fn()
  const find = (id: string) => w.find(`[data-testid="${id}"]`)
  const rows = () => w.findAll('[data-testid="phone-history-row"]')
  const cells = (i: number) => rows()[i]!.findAll('td').map(t => t.text())

  beforeEach(() => {
    vi.resetAllMocks()
    vi.useFakeTimers({ now: new Date('2026-12-20T08:00:00Z'), toFake: ['Date', 'setInterval', 'clearInterval'] })
    resetReloadContext()
    vi.stubGlobal('confirm', ask)
    h.list.mockResolvedValue({ calls: [], phones: [] })
    h.book.mockResolvedValue({ entries: [] })
    h.positions.mockResolvedValue({ points: [] })
    h.offices.mockResolvedValue({ offices: [] })
  })
  afterEach(() => {
    w.unmount()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
  async function mount(calls: unknown[] = [], phones: unknown[] = []) {
    h.list.mockResolvedValue({ calls, phones })
    w = await mountSuspended(PhoneCallHistory)
    await flushPromises()
  }

  it('番号から分かった社員を、人が書いた名前と並べて出す', async () => {
    await mount([
      call({ employee_id: 'e1', employee_name: '架空 太郎', employee_code: '9001', caller_name: '折り返し待ち' }),
      call({ id: 'c2', employee_id: 'e2', employee_name: '架空 次郎' }),
      call({ id: 'c3', caller_name: '架空 商店' }),
    ])
    expect([0, 1, 2].map(i => cells(i)[1])).toEqual(['L架空 太郎(9001)折り返し待ち', 'L架空 次郎', '架空 商店'])
  })

  it('★ 社員でなければ電話帳の名前に「電」の印を付け、社員には営業所を添える。古いサーバーの応答では何も増えない', async () => {
    await mount([
      call({ book_name: '架空 商店', employee_department: null }),
      call({ id: 'c2', caller_name: '折り返し待ち', book_name: '架空 商店' }),
      call({ id: 'c3', employee_id: 'e1', employee_name: '架空 太郎', employee_code: '9001', employee_department: '架空営業所', book_name: '架空 商店' }),
      call({ id: 'c4' }),
    ])
    expect([0, 1, 2, 3].map(i => cells(i)[1])).toEqual(['電架空 商店', '折り返し待ち電架空 商店', 'L架空 太郎(9001)架空営業所', '0300000000'])
    expect(cells(3)[2]).toBe('')
  })

  it('★ 営業所は略称が在れば略称を出し、マウスを載せると元の名前が出る。略称が無ければ名前のまま', async () => {
    const employee = { employee_id: 'e1', employee_name: '架空 太郎' }
    await mount([
      call({ ...employee, employee_department: '架空営業所', employee_office: '架' }),
      call({ ...employee, id: 'c2', employee_department: null, employee_office: '架' }),
      call({ ...employee, id: 'c3', employee_department: '架空営業所', employee_office: null }),
      call({ ...employee, id: 'c4', employee_department: '架空営業所' }),
      call({ ...employee, id: 'c5', employee_department: null, employee_office: null }),
    ])
    const offices = rows().map(r => r.find('[data-testid="phone-history-department"]'))
    expect(offices.slice(0, 4).map(o => [o.text(), o.attributes('title')])).toEqual([['架', '架空営業所'], ['架', undefined], ['架空営業所', undefined], ['架空営業所', undefined]])
    expect(offices[4]!.exists()).toBe(false)
    // 列の右端に寄せる
    for (const o of offices.slice(0, 4)) expect(o.classes()).toContain('ml-auto')
  })

  it('★ 営業所の略称の窓を開く。保存したら着信を読み直す', async () => {
    await mount()
    const modal = () => w.findComponent(OfficeShortNames)
    expect(modal().exists()).toBe(false)
    await find('office-short-open').trigger('click')
    modal().vm.$emit('changed')
    await flushPromises()
    expect(h.list).toHaveBeenCalledTimes(2)
    modal().vm.$emit('close')
    await nextTick()
    expect(modal().exists()).toBe(false)
  })

  it('★ 名前にマウスを載せると番号が出る。印には出どころを出し、名前も番号も無ければ「番号なし」', async () => {
    const names = [{ employee_id: 'e1', employee_name: '架空 太郎' }, { caller_name: '折り返し待ち' }, { book_name: '架空 商店' }]
    await mount([...names.map(n => call(n)), ...names.map(n => call({ ...n, caller_number: null })), call({ caller_number: null })].map((c, i) => ({ ...c, id: `c${i}` })))
    expect(w.findAll('th').map(t => t.text())).toEqual(['着信時刻', '相手・メモ', '点呼', '結果', '携帯', ''])
    const first = rows().map(r => r.findAll('td')[1]!.find('p'))
    expect(first.map(p => p.attributes('title'))).toEqual(['0300000000', '0300000000', '0300000000', undefined, undefined, undefined, undefined])
    expect(first.slice(0, 3).map(p => p.find('span[title]').exists() && p.find('span[title]').attributes('title'))).toEqual(['LINE WORKS の番号から', false, '電話帳'])
    expect(first[6]!.text()).toBe('番号なし')
  })

  it('★ 電話帳を開く・行から番号と名前を入れて登録する。保存したら着信を読み直す', async () => {
    await mount([
      call({ caller_name: '架空 商店' }), call({ id: 'c2', caller_number: null }), call({ id: 'c3', employee_id: 'e1', employee_name: '架空 太郎' }),
      call({ id: 'c4', book_name: '登録済み' }), call({ id: 'c5' }),
    ])
    expect(rows().map(r => r.find('[data-testid="phone-history-book-add"]').exists())).toEqual([true, false, false, false, true])
    const modal = () => w.findComponent(PhoneBookModal)
    await find('phone-book-open').trigger('click')
    expect(modal().props('initial')).toBeUndefined()
    modal().vm.$emit('close')
    await nextTick()
    expect(modal().exists()).toBe(false)
    const adds = w.findAll('[data-testid="phone-history-book-add"]')
    await adds[1]!.trigger('click')
    expect(modal().props('initial')).toEqual({ number: '0300000000', name: '' })
    modal().vm.$emit('close')
    await nextTick()
    await adds[0]!.trigger('click')
    expect(modal().props('initial')).toEqual({ number: '0300000000', name: '架空 商店' })
    const loads = h.list.mock.calls.length
    modal().vm.$emit('changed')
    await flushPromises()
    expect(h.list).toHaveBeenCalledTimes(loads + 1)
  })

  it('★ 始業・中間・終業の印を行で付けたら、着信を読み直す', async () => {
    await mount([call({ tenko_kinds: [] })])
    await find('phone-kind-mid').trigger('click')
    await flushPromises()
    expect(h.save).toHaveBeenCalledWith(expect.objectContaining({ tenko_kinds: ['mid'] }), 'c1')
    expect(h.list).toHaveBeenCalledTimes(2)
  })

  it('★ デジタコの更新日時を、携帯の登録が無くても出す。60 分より古くなったら赤くして知らせる。無ければ出さない', async () => {
    // いまは 17:00 (日本時間)
    await mount()
    const line = () => find('phone-dtako-updated')
    expect(line().exists()).toBe(false)
    h.list.mockResolvedValue({ calls: [], phones: [], dtako_updated_at: '2026-12-20T16:00:00+09:00' })
    changes.value++
    await flushPromises()
    expect(line().text()).toBe('デジタコ更新 12/20 16:00 (10 分おき)')
    expect(line().classes()).not.toContain('text-red-600')
    // 同じ時刻のまま 1 分ごとの読み直しが来ても、古くなったことに気付く
    vi.advanceTimersByTime(60_000)
    await flushPromises()
    expect(line().text()).toContain('止まっているかもしれません')
    expect(line().classes()).toContain('text-red-600')
    h.list.mockResolvedValue({ calls: [], phones: [], dtako_updated_at: null })
    changes.value++
    await flushPromises()
    expect(line().exists()).toBe(false)
  })

  it('★ 電話に一番近い記録の住所と速度を、記録の時刻を添えて出し、押すと前後の位置を開く。位置の無い着信には出さない', async () => {
    const position = { at: '2026-12-20T16:03:00+09:00', address: '架空市1', speed: 40.4, vehicle_name: '架空 1' }
    await mount([
      call({ position: { ...position, address: '架空市場長崎県佐世保市架空町' } }), call({ id: 'c2', position: { ...position, speed: 0 } }), call({ id: 'c3', position: { ...position, address: null, speed: 0 } }),
      call({ id: 'c6', position: { ...position, speed: null } }),
      call({ id: 'c4', position: null }), call({ id: 'c5' }),
    ])
    const shown = w.findAll('[data-testid="phone-history-position"]')
    // 住所 → 場所の名前 (在るときだけ) → 記録の時刻と速度の印
    expect(shown.map(p => p.findAll('span.block').map(l => l.text()))).toEqual([
      ['長崎県 佐世保市 架空町', '架空市場', '16:03 40 km/h'], ['架空市1', '16:03 0 km/h'], ['位置なし', '16:03 0 km/h'], ['架空市1', '16:03'],
    ])
    // 電話の瞬間の位置ではないことは title に残す
    expect(shown[0]!.attributes('title')).toContain('電話に一番近いデジタコの記録 (約 10 分おき)')
    await shown[1]!.trigger('click')
    const modal = () => w.findComponent(PhoneCallPositions)
    expect(modal().props('call').id).toBe('c2')
    modal().vm.$emit('close')
    await nextTick()
    expect(modal().exists()).toBe(false)
  })

  it('★ 今すぐ取得は全部の携帯。登録済みの携帯ごとにも取得でき、結果と名前を出す', async () => {
    reading.phones.value = [{ mac: MAC, code: 0, count: 54, at: '2026-12-20T07:40:00.000Z' }, { mac: '02:00:00:00:00:0b', code: null, count: 0, at: null }]
    await mount([], [{ phone_mac: MAC, name: '本社' }])
    await find('phone-read').trigger('click')
    expect(reading.read).toHaveBeenLastCalledWith(null)
    const list = w.findAll('[data-testid="phone-registered-row"]')
    expect(list.map(r => r.text())).toEqual([expect.stringMatching(/本社.*54 件読めました.*16:40:00/), expect.stringMatching(/0b.*まだ取得していません/)])
    await list[1]!.find('[data-testid="phone-registered-read"]').trigger('click')
    expect(reading.read).toHaveBeenLastCalledWith('02:00:00:00:00:0b')
    await list[1]!.find('[data-testid="phone-registered-name"]').trigger('click')
    expect(find('phone-naming').text()).toContain('02:00:00:00:00:0b')
    reading.isReading.value = true
    reading.message.value = '携帯から読んでいます'
    await nextTick()
    expect(find('phone-read').attributes('disabled')).toBeDefined()
    expect(find('phone-registered-read').attributes('disabled')).toBeDefined()
    expect(find('phone-read-message').text()).toBe('携帯から読んでいます')
    reading.isReading.value = false
    reading.message.value = null
    reading.phones.value = []
  })

  it('★ 携帯ごとに色を分ける。同じ携帯は表でも登録済みの一覧でも同じ色', async () => {
    reading.phones.value = [{ mac: '02:00:00:00:00:0b', code: null, count: 0, at: null }]
    await mount([call(), call({ id: 'c2', phone_mac: '02:00:00:00:00:0b' }), call({ id: 'c3' })])
    const color = (e: { classes: () => string[] }) => e.classes().find(c => c.startsWith('bg-'))
    const [a, b, again] = w.findAll('[data-testid="phone-history-phone"]').map(color)
    expect(a).toMatch(/^bg-/)
    expect(b).not.toBe(a)
    expect(again).toBe(a)
    expect(color(find('phone-registered-name'))).toBe(b)
    // 印は角を少し丸めた四角
    for (const id of ['phone-history-phone', 'phone-registered-name']) expect(find(id).classes()).toContain('rounded')
    reading.phones.value = []
  })

  it('★ 最終更新と、取得の記録 (自動・手動、新しく増えた件数) を出す', async () => {
    reading.phones.value = [
      { mac: MAC, code: 0, count: 54, at: '2026-12-20T07:40:00.000Z' }, { mac: 'b', code: 0, count: 1, at: '2026-12-20T07:45:00.000Z' },
      { mac: 'c', code: 4, count: 0, at: '2026-12-20T07:50:00.000Z' },
    ]
    await mount()
    expect(find('phone-last-read').text()).toContain('最終更新 12/20 16:45:00')
    expect(find('phone-log').exists()).toBe(false)
    await find('phone-log-toggle').trigger('click')
    expect(find('phone-log').text()).toBe('まだ記録がありません')
    reading.log.value = [
      { mac: MAC, code: 0, count: 54, at: '2026-12-20T07:40:00.000Z', added: 2, auto: true }, { mac: 'c', code: null, count: 0, at: null, added: 0, auto: false },
    ]
    await nextTick()
    const log = w.findAll('[data-testid="phone-log-row"]').map(r => r.text())
    expect(log[0]).toMatch(/16:40:00 自動 .*54 件読めました、新しく 2 件/)
    expect(log[1]).toMatch(/— 手動 c: 読めませんでした/)
    reading.phones.value = [{ mac: MAC, code: null, count: 0, at: null }]
    await nextTick()
    expect(find('phone-last-read').text()).toContain('最終更新 —')
    reading.phones.value = []
    reading.log.value = []
  })

  it('★ 名前を取り直す: 更新した件数を出して読み直す。失敗したら理由を出す', async () => {
    await mount([call()])
    const press = async () => { await find('phone-relink').trigger('click'); await flushPromises(); return find('phone-relink-message').text() }
    const loads = h.list.mock.calls.length
    h.relink.mockResolvedValueOnce({ linked: 4 }).mockResolvedValueOnce({ linked: 0 }).mockRejectedValueOnce(new Error('x'))
    expect(await press()).toBe('4 件の名前を更新しました')
    expect(h.list).toHaveBeenCalledTimes(loads + 1)
    expect(await press()).toContain('ありません')
    expect(await press()).toContain('取り直せませんでした: x')
    expect(find('phone-relink').attributes('disabled')).toBeUndefined()
  })

  it('席の鍵もログインも無い PC では、警告を出さない', async () => {
    h.list.mockRejectedValue(new Error(MANAGER_DEVICE_AUTH_FAILED_MESSAGE))
    w = await mountSuspended(PhoneCallHistory)
    await flushPromises()
    expect(find('phone-history-error').exists()).toBe(false)
    expect(find('phone-history-empty').text()).toBe('この PC では表示できません')
  })

  it('★ 着信時刻 (日本時間)・番号・相手・結果・携帯を表に出す', async () => {
    await mount([
      call({ answered_at: '2026-12-20T07:03:40Z', ended_at: '2026-12-20T07:05:45Z', caller_name: '架空商店', memo: '折り返す' }),
      call({ id: 'c2', answered_at: '2026-12-20T07:03:40Z', ended_at: '2026-12-20T07:03:52Z' }),
      call({ id: 'c3', ended_at: '2026-12-20T07:04:00Z', caller_number: null, dev: true }),
      call({ id: 'c4', answered_at: '2026-12-20T07:03:40Z', source: 'manual', phone_mac: null }),
      call({ id: 'c5' }),
      call({ id: 'c6', started_at: '2026-12-20T07:59:30Z' }),
    ], [{ phone_mac: MAC, name: '本社の携帯' }])
    expect(cells(0).slice(0, 5)).toEqual(['12/2016:03:36', '架空商店折り返す', '', '出た', '本社の携帯'])
    // 着信時刻は月日と時刻の 2 行
    expect(find('phone-history-time').findAll('span.block').map(s => s.text())).toEqual(['12/20', '16:03:36'])
    expect(cells(2).slice(1, 4)).toEqual(['番号なし', '', expect.stringContaining('不在')])
    expect(cells(2)[3]).toContain('開発用')
    expect(cells(3).slice(3, 5)).toEqual([expect.stringMatching(/出た\s*手入力/), ''])
    expect(cells(4)[3]).toBe('不明')
    expect(cells(5)[3]).toBe('着信中')
  })

  it('表の高さは渡されたクラスで決める。渡さなければ今までどおり', async () => {
    await mount([call()])
    expect(find('phone-history-scroll').classes()).toEqual(['overflow-auto', 'max-h-96'])
    await w.setProps({ scrollClass: 'xl:max-h-none' })
    expect(find('phone-history-scroll').classes()).toEqual(['overflow-auto', 'xl:max-h-none'])
  })

  it('★ 着信が残ったとき・1 分ごとに読み直す。読めなければ理由を出し、前の一覧は残す', async () => {
    await mount([call()])
    changes.value++
    await flushPromises()
    expect(h.list).toHaveBeenCalledTimes(2)
    h.list.mockRejectedValueOnce(new Error('席の鍵が取れません'))
    vi.advanceTimersByTime(60_000)
    await flushPromises()
    expect(find('phone-history-error').text()).toContain('席の鍵が取れません')
    expect(rows()).toHaveLength(1)
    vi.advanceTimersByTime(60_000)
    await flushPromises()
    expect(find('phone-history-error').exists()).toBe(false)
  })

  it('★ 手入力で足せる。日時は日本時間、番号は全角・かっこ入りでも受ける', async () => {
    await mount()
    expect(find('phone-history-empty').text()).toBe('着信はまだありません')
    await find('phone-history-add').trigger('click')
    expect((find('phone-form-at').element as HTMLInputElement).value).toBe('2026-12-20T17:00')
    expect(readReloadContext().blocked).toBe(1)
    await find('phone-form-at').setValue('2026-12-19T09:30')
    await find('phone-form-number').setValue('０３（００００）１１１１')
    await find('phone-form-result').setValue('missed')
    await find('phone-form-name').setValue('架空 太郎')
    await find('phone-history-form').trigger('submit')
    await flushPromises()
    const at = '2026-12-19T00:30:00.000Z'
    expect(h.save).toHaveBeenCalledWith({
      started_at: at, phone_mac: null, caller_number: '0300001111', caller_name: '架空 太郎', memo: null, answered_at: null, ended_at: at,
    }, undefined)
    expect(find('phone-history-form').exists()).toBe(false)
    expect(h.list).toHaveBeenCalledTimes(2)
  })

  it('番号でない文字・保存の失敗は理由を出して、入力を残す。やめれば閉じる', async () => {
    await mount()
    await find('phone-history-add').trigger('click')
    await find('phone-form-number').setValue('ひみつ')
    await find('phone-history-form').trigger('submit')
    await flushPromises()
    expect(find('phone-form-error').text()).toContain('数字とハイフン')
    expect(h.save).not.toHaveBeenCalled()
    h.save.mockRejectedValueOnce(new Error('offline'))
    await find('phone-form-number').setValue('')
    await find('phone-form-result').setValue('unknown')
    await find('phone-history-form').trigger('submit')
    await flushPromises()
    expect(find('phone-form-error').text()).toContain('offline')
    await find('phone-form-cancel').trigger('click')
    expect(find('phone-history-form').exists()).toBe(false)
  })

  it('★ 自動の行は名前とメモだけ、手入力の行は全部を書き直せる', async () => {
    await mount([
      call({ caller_name: '旧', ended_at: '2026-12-20T07:04:00Z' }),
      call({ id: 'm1', source: 'manual', answered_at: '2026-12-20T07:03:36Z', memo: 'メモ' }), call({ id: 'c3', caller_number: null }),
    ])
    await w.findAll('[data-testid="phone-history-edit"]')[0]!.trigger('click')
    expect(find('phone-form-number').exists()).toBe(false)
    expect(find('phone-form-number-text').text()).toBe('電話番号 0300000000')
    await find('phone-form-memo').setValue('済')
    await find('phone-history-form').trigger('submit')
    await flushPromises()
    expect(h.save).toHaveBeenCalledWith(expect.objectContaining({ caller_name: '旧', memo: '済' }), 'c1')
    await w.findAll('[data-testid="phone-history-edit"]')[1]!.trigger('click')
    expect(find('phone-form-number-text').exists()).toBe(false)
    expect((find('phone-form-result').element as HTMLSelectElement).value).toBe('answered')
    expect((find('phone-form-phone').element as HTMLSelectElement).value).toBe(MAC)
    await w.findAll('[data-testid="phone-history-edit"]')[2]!.trigger('click')
    expect(find('phone-form-number-text').text()).toBe('電話番号 番号なし')
  })

  it('★ 1 行ずつ消せる。確かめてから消し、失敗したら理由を出す', async () => {
    await mount([call()])
    ask.mockReturnValueOnce(false)
    await find('phone-history-delete').trigger('click')
    expect(h.remove).not.toHaveBeenCalled()
    ask.mockReturnValue(true)
    h.remove.mockRejectedValueOnce(new Error('offline'))
    await find('phone-history-delete').trigger('click')
    await flushPromises()
    expect(find('phone-history-error').text()).toContain('消せませんでした')
    await find('phone-history-delete').trigger('click')
    await flushPromises()
    expect(h.remove).toHaveBeenLastCalledWith('c1')
    expect(ask.mock.calls[0]![0]).toContain('12/20 16:03:36')
  })

  it('★ 携帯の列を押して名前を付ける・やめる。入力の途中は読み込み直しをさせない。最小化できる', async () => {
    await mount([call(), call({ id: 'c2', phone_mac: '02:00:00:00:00:0b' }), call({ id: 'c3', source: 'manual', phone_mac: null })], [{ phone_mac: '02:00:00:00:00:0b', name: '営業所' }])
    const phones = w.findAll('[data-testid="phone-history-phone"]')
    expect(phones.map(p => p.text())).toEqual([MAC, '営業所'])
    const input = () => find('phone-name').element as HTMLInputElement
    await phones[1]!.trigger('click')
    expect(input().value).toBe('営業所')
    expect(readReloadContext().blocked).toBe(1)
    await find('phone-naming-cancel').trigger('click')
    expect(find('phone-naming').exists()).toBe(false)
    await phones[0]!.trigger('click')
    expect(input().value).toBe('')
    await find('phone-name').setValue(' 本社 ')
    await find('phone-naming').trigger('submit')
    await flushPromises()
    expect(h.name).toHaveBeenCalledWith(MAC, '本社')
    expect(find('phone-naming').exists()).toBe(false)
    expect(find('phone-history').attributes('data-collapsed')).toBe('false')
    await find('phone-history-toggle').trigger('click')
    await nextTick()
    expect(rows()).toHaveLength(0)
    expect(find('phone-history').attributes('data-collapsed')).toBe('true')
  })
})
