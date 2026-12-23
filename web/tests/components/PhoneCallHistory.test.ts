import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { nextTick, ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import OfficeShortNames from '~/components/OfficeShortNames.vue'
import PhoneCallHistory from '~/components/PhoneCallHistory.vue'
import PhoneBookModal from '~/components/PhoneBookModal.vue'
import PhoneCallLinkModal from '~/components/PhoneCallLinkModal.vue'
import PhoneCallPositions from '~/components/PhoneCallPositions.vue'
import type { PhoneReadLog, RegisteredPhone } from '~/composables/useActiveRooms'
import { readReloadContext, resetReloadContext } from '~/composables/useKioskScreen'
import { MANAGER_DEVICE_AUTH_FAILED_MESSAGE } from '~/utils/api'
import type { MeasureRow } from '~/utils/measure-rows'

const h = vi.hoisted(() => ({ list: vi.fn(), save: vi.fn(), name: vi.fn(), relink: vi.fn(), book: vi.fn(), positions: vi.fn(), offices: vi.fn(), owner: vi.fn(), employees: vi.fn() }))
const changes = ref(0)
const reading = { isReading: ref(false), message: ref<string | null>(null), phones: ref<RegisteredPhone[]>([]), log: ref<PhoneReadLog[]>([]), read: vi.fn() }
mockNuxtImport('usePhoneHistoryRead', () => () => reading)
const measures = {
  rows: ref<MeasureRow[]>([]), error: ref(''), legacyError: ref(''), legacyLoading: ref(false), legacyPartial: ref(false),
  refresh: vi.fn(), update: vi.fn(), loadPeople: vi.fn(), saveKinds: vi.fn(),
}
const measureArgs = vi.fn()
mockNuxtImport('useMeasureRows', () => (...args: unknown[]) => {
  measureArgs(...args)
  return measures
})
mockNuxtImport('usePhoneCallChanges', () => () => changes)
mockNuxtImport('useManagerDeviceToken', () => () => ({ managerJwtRecoveredCount: ref(0) }))
vi.mock('~/utils/api', async importOriginal => ({
  ...await importOriginal<object>(), listPhoneCalls: h.list, savePhoneCall: h.save, setPhoneName: h.name, relinkPhoneCalls: h.relink, listPhoneBook: h.book, listPhoneCallPositions: h.positions, listOfficeShortNames: h.offices, getPhoneCallOwner: h.owner, getEmployees: h.employees,
}))

const MAC = '02:00:00:00:00:0a'
const call = (extra = {}) => ({
  id: 'c1', source: 'auto', phone_mac: MAC, caller_number: '0300000000', caller_name: null, memo: null,
  started_at: '2026-12-20T07:03:36Z', answered_at: null, ended_at: null, dev: false,
  employee_id: null, employee_name: null, employee_code: null, ...extra,
})

describe('PhoneCallHistory', () => {
  let w: Awaited<ReturnType<typeof mountSuspended>>
  const find = (id: string) => w.find(`[data-testid="${id}"]`)
  const rows = () => w.findAll('[data-testid="phone-history-row"]')
  const cells = (i: number) => rows()[i]!.findAll('td').map(t => t.text())

  beforeEach(() => {
    vi.resetAllMocks()
    vi.useFakeTimers({ now: new Date('2026-12-20T08:00:00Z'), toFake: ['Date', 'setInterval', 'clearInterval'] })
    resetReloadContext()
    h.list.mockResolvedValue({ calls: [], phones: [] })
    h.book.mockResolvedValue({ entries: [] })
    h.positions.mockResolvedValue({ points: [] })
    h.offices.mockResolvedValue({ offices: [] })
    h.owner.mockResolvedValue({ name: '架空 太郎', linked: false })
    h.employees.mockResolvedValue([])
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
    expect(offices.slice(0, 4).map(o => [o.text(), o.attributes('title')])).toEqual([['架', '架空営業所'], ['架', '架'], ['架空営業所', '架空営業所'], ['架空営業所', '架空営業所']])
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
    expect(w.findAll('th').map(t => t.text())).toEqual(['着信時刻▼', '相手・メモ', '点呼', '結果', '携帯', ''])
    // 行の中は上下の中央にそろえる
    expect(rows()[0]!.classes()).toContain('align-middle')
    const first = rows().map(r => r.findAll('td')[1]!.find('p'))
    expect(first.map(p => p.attributes('title'))).toEqual(['0300000000', '0300000000', '0300000000', undefined, undefined, undefined, undefined])
    expect(first.slice(0, 3).map(p => p.find('span[title]').exists() && p.find('span[title]').attributes('title'))).toEqual(['LINE WORKS の番号から', false, '電話帳'])
    expect(first[6]!.text()).toBe('番号なし')
  })

  it('★ その日の何回目かを月日の右に出し、一番新しい着信は「新」。次の着信が入ると数字に戻り、上限いっぱいなら古い日には出さない', async () => {
    const marks = () => rows().map(r => r.find('[data-testid="phone-history-nth"]')).map(m => m.exists() ? m.text() : null)
    const first = call({ started_at: '2026-12-20T07:00:00Z' })
    const second = call({ id: 'c2', started_at: '2026-12-20T07:10:00Z', book_name: '架空 商店' })
    await mount([second, first])
    expect(marks()).toEqual(['新', '1'])
    expect(w.findAll('[data-testid="phone-history-nth"]').map(m => m.attributes('title'))).toEqual(['この日 2 回目 (一番新しい着信)', 'この日 1 回目の着信'])
    h.list.mockResolvedValue({ calls: [call({ id: 'c3', started_at: '2026-12-20T07:20:00Z' }), second, first], phones: [] })
    vi.advanceTimersByTime(60_000)
    await flushPromises()
    expect(marks()).toEqual(['新', '2', '1'])
    const old = Array.from({ length: 198 }, (_, i) => call({ id: `o${i}`, started_at: '2026-12-19T07:00:00Z' }))
    h.list.mockResolvedValue({ calls: [second, first, ...old], phones: [] })
    vi.advanceTimersByTime(60_000)
    await flushPromises()
    expect(marks()).toEqual(['新', '1', ...old.map(() => null)])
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

  it('★ 「電話帳に登録」の名前の初期値は、無ければ携帯の連絡先の名前 (行には出さない)', async () => {
    await mount([call({ phone_contact_name: '架空 携帯' }), call({ id: 'c2', caller_name: '架空 商店', phone_contact_name: '架空 携帯' })])
    expect(w.text()).not.toContain('架空 携帯')
    const modal = () => w.findComponent(PhoneBookModal)
    const adds = w.findAll('[data-testid="phone-history-book-add"]')
    await adds[0]!.trigger('click')
    expect(modal().props('initial')).toEqual({ number: '0300000000', name: '架空 携帯' })
    modal().vm.$emit('close')
    await nextTick()
    await adds[1]!.trigger('click')
    expect(modal().props('initial')).toEqual({ number: '0300000000', name: '架空 商店' })
  })

  it('★ 始業・中間・終業の印を行で付けたら、着信を読み直す', async () => {
    await mount([call({ tenko_kinds: [] })])
    await find('phone-kind-mid').trigger('click')
    await flushPromises()
    expect(h.save).toHaveBeenCalledWith(expect.objectContaining({ tenko_kinds: ['mid'] }), 'c1')
    expect(h.list).toHaveBeenCalledTimes(2)
  })

  // --- 行を選んでキーで印を付ける ---

  const box = () => find('phone-history-scroll').element as HTMLElement
  const selectedRows = () => rows().flatMap((r, i) => r.attributes('aria-current') ? [i] : [])
  const press = async (code: string, init: KeyboardEventInit = {}, on: Element = document.activeElement!) => {
    const e = new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true, ...init })
    on.dispatchEvent(e)
    await nextTick()
    return e
  }
  const clickOn = async (el: Element) => { el.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })); await nextTick() }
  const marks = () => rows().map(r => r.findAll('[aria-pressed]').map(b => b.attributes('aria-pressed') === 'true' ? b.text() : '').join(''))
  const list = (n: number, kinds: string[][] = []) => Array.from({ length: n }, (_, i) => call({ id: `c${i}`, tenko_kinds: kinds[i] ?? [] }))
  async function mountTable(calls: unknown[]) {
    h.list.mockResolvedValue({ calls, phones: [] })
    w = await mountSuspended(PhoneCallHistory, { attachTo: document.body })
    await flushPromises()
    // 時計が止まったままだと、Vue は登録と同じ時刻の click を親の行で捨てる
    vi.advanceTimersByTime(1)
  }

  it('★ 行を押すと選ばれて focus が表に入り、↑↓ で前後の行へ動く。端では止まり、Shift・Ctrl と一緒なら動かない', async () => {
    await mountTable(list(3))
    expect(find('phone-history-keys').text()).toContain('A 地図・S 始業・D 中間・F 終業')
    // 選んでいなければ印は付かない
    await press('KeyS', {}, box())
    expect(h.save).not.toHaveBeenCalled()
    await clickOn(rows()[1]!.find('[data-testid="phone-history-number"]').element)
    expect(document.activeElement).toBe(box())
    expect(selectedRows()).toEqual([1])
    expect(rows()[1]!.classes()).toContain('bg-blue-100')
    expect((await press('ArrowDown')).defaultPrevented).toBe(true)
    expect(selectedRows()).toEqual([2])
    await press('ArrowDown')
    expect(selectedRows()).toEqual([2])
    for (const held of [{ shiftKey: true }, { ctrlKey: true }]) expect((await press('ArrowUp', held)).defaultPrevented).toBe(false)
    expect(selectedRows()).toEqual([2])
    // ↑↓ は押しっぱなしでも動く
    for (let i = 0; i < 3; i++) await press('ArrowUp', { repeat: true })
    expect(selectedRows()).toEqual([0])
  })

  it('★ 日付 (日本時間) が変わる行に太い線を引く。その行を選んでも、選んだ印と両方出る', async () => {
    await mountTable(['2026-12-20T01:00:00Z', '2026-12-19T15:00:00Z', '2026-12-19T14:59:59Z'].map((started_at, i) => call({ id: `c${i}`, started_at, tenko_kinds: [] })))
    expect(lined()).toEqual([false, false, true])
    await clickOn(rows()[2]!.element)
    expect(lined()).toEqual([false, false, true])
    expect(rows()[2]!.classes()).toContain('bg-blue-100')
  })

  // --- 人で絞る・並べ替える ---

  /** 行の時刻 (HH:mm) */
  const ids = () => rows().map(r => r.find('[data-testid="phone-history-time"]').text().slice(-8, -3))
  const only = (i: number) => rows()[i]!.find('[data-testid="phone-history-only"]')
  /** 15 時から 1 時間ずつ古くなる 5 件: 太郎・商店・太郎 (別の番号)・番号なし・商店 (前の日) */
  const taro = { employee_id: 'e1', employee_name: '架空 太郎' }
  const shop = { caller_number: '0300000002', book_name: 'アイウ商店' }
  const people = () => [
    taro, shop, { ...taro, caller_number: '0300000001' }, { caller_number: null, caller_name: '非通知' }, { ...shop, started_at: '2026-12-19T01:00:00Z' },
  ].map((extra, i) => call({ id: `c${i}`, started_at: `2026-12-20T0${6 - i}:00:00Z`, tenko_kinds: [], ...extra }))
  const ALL = ['15:00', '14:00', '13:00', '12:00', '10:00']
  const filter = () => find('phone-history-filter')
  const lined = () => rows().map(r => r.attributes('class')!.includes('shadow-[inset'))
  const nths = () => Object.fromEntries(rows().map((r, i) => [ids()[i], r.find('[data-testid="phone-history-nth"]').exists() ? r.find('[data-testid="phone-history-nth"]').text() : '']))

  it('★ 名前を押すとその人の着信だけに絞り (社員は別の番号も)、もう一度押すか「すべて表示」で戻る。番号の無い着信は押せない', async () => {
    await mountTable(people())
    expect(ids()).toEqual(ALL)
    expect(filter().exists()).toBe(false)
    expect(only(3).exists()).toBe(false)
    const before = nths()
    await clickOn(only(0).element)
    expect(ids()).toEqual(['15:00', '13:00'])
    expect(filter().text()).toContain('架空 太郎 の着信だけ (2 件)')
    // 何回目かは、絞っても変わらない
    expect(nths()).toEqual({ '15:00': before['15:00'], '13:00': before['13:00'] })
    await clickOn(only(1).element)
    expect(ids()).toEqual(ALL)
    await clickOn(only(1).element)
    expect(ids()).toEqual(['14:00', '10:00'])
    expect(lined()).toEqual([false, true])
    box().blur()
    await clickOn(find('phone-history-show-all').element)
    expect(ids()).toEqual(ALL)
    expect(filter().exists()).toBe(false)
    expect(document.activeElement).toBe(box())
  })

  it('★ 名前が無ければ番号で絞れる', async () => {
    await mountTable([call(), call({ id: 'c2', caller_number: '0300000009' }), call({ id: 'c3', caller_name: '架空 商店' })])
    await clickOn(only(0).element)
    expect(rows()).toHaveLength(2)
    expect(filter().text()).toContain('0300000000 の着信だけ (2 件)')
  })

  it('★ 絞っている間の ↑↓・S・A は、見えている行の中だけで動く', async () => {
    const position = { at: '2026-12-20T07:00:00Z', address: null, speed: null, vehicle_name: null }
    await mountTable(people().map(c => ({ ...c, position })))
    await clickOn(only(0).element)
    expect(selectedRows()).toEqual([0])
    await press('KeyS')
    await press('KeyS')
    await press('ArrowDown')
    expect(h.save.mock.calls.map(([, id]) => id)).toEqual(['c0', 'c2'])
    expect(selectedRows()).toEqual([1])
    await press('KeyA')
    expect(w.findComponent(PhoneCallPositions).props('call')).toMatchObject({ id: 'c2' })
  })

  it('★ 読み直しで番号に社員が結び付いても、同じ人に絞ったまま。押した着信が消える・番号が空になると全部に戻り、次の 1 回で絞れる', async () => {
    const reload = async (calls: unknown[]) => {
      h.list.mockResolvedValue({ calls, phones: [] })
      vi.advanceTimersByTime(60_000)
      await flushPromises()
    }
    const plain = people().map(c => ({ ...c, employee_id: null, employee_name: null }))
    await mountTable(plain)
    await clickOn(only(0).element)
    expect(ids()).toEqual(['15:00'])
    await reload(people())
    expect(ids()).toEqual(['15:00', '13:00'])
    expect(filter().text()).toContain('架空 太郎')
    await reload(people().slice(1))
    expect(ids()).toEqual(ALL.slice(1))
    expect(filter().exists()).toBe(false)
    await clickOn(only(0).element)
    expect(ids()).toEqual(['14:00', '10:00'])
    await reload(people().map(c => c.id === 'c1' ? { ...c, caller_number: null } : c))
    expect(ids()).toEqual(ALL)
    await clickOn(only(0).element)
    expect(ids()).toEqual(['15:00', '13:00'])
  })

  it('★ 見出しを押すと、時刻は新しい順 ⇄ 古い順、人は昇順 ⇄ 降順。太線は時刻の並びだけ、何回目かは変わらない。絞り込みと一緒に使え、↑↓ は見えている並びで動く', async () => {
    await mountTable(people())
    const before = nths()
    const heads = () => w.findAll('th').slice(0, 2).map(t => [t.text(), t.attributes('aria-sort')])
    const sort = (by: string) => clickOn(find(`phone-history-sort-${by}`).element)
    expect(heads()).toEqual([['着信時刻▼', 'descending'], ['相手・メモ', undefined]])
    expect(lined()).toEqual([false, false, false, false, true])
    await sort('time')
    expect(heads()).toEqual([['着信時刻▲', 'ascending'], ['相手・メモ', undefined]])
    expect(ids()).toEqual([...ALL].reverse())
    expect(lined()).toEqual([false, true, false, false, false])
    await sort('caller')
    expect(heads()).toEqual([['着信時刻', undefined], ['相手・メモ▲', 'ascending']])
    const shopFirst = ['14:00', '10:00', '15:00', '13:00', '12:00']
    expect(ids()).toEqual(shopFirst)
    expect(lined()).toEqual([false, false, false, false, false])
    expect(nths()).toEqual(before)
    await clickOn(rows()[1]!.element)
    await press('ArrowDown')
    expect(selectedRows()).toEqual([2])
    expect(ids()[2]).toBe('15:00')
    await sort('caller')
    expect(heads()[1]).toEqual(['相手・メモ▼', 'descending'])
    expect(ids()).toEqual(['15:00', '13:00', '14:00', '10:00', '12:00'])
    // ほかの並びから戻ると、時刻は新しい順から
    await sort('time')
    expect(ids()).toEqual(ALL)
    await sort('time')
    await clickOn(only(0).element)
    expect(ids()).toEqual(['10:00', '14:00'])
  })

  describe('未登録の着信だけに絞る', () => {
    const toggle = () => find('phone-unregistered-toggle')
    const empty = () => find('phone-history-unregistered-empty')
    /** 太郎・未登録・商店・番号なし・未登録 (名前だけ書いた)・商店 */
    const mixed = () => [
      taro, {}, shop, { caller_number: null, caller_name: '非通知' }, { caller_number: '0300000009', caller_name: '折り返し待ち' }, shop,
    ].map((extra, i) => call({ id: `c${i}`, started_at: `2026-12-20T0${6 - i}:00:00Z`, tenko_kinds: [], ...extra }))
    const reload = async (calls: unknown[]) => {
      h.list.mockResolvedValue({ calls, phones: [] })
      vi.advanceTimersByTime(60_000)
      await flushPromises()
    }

    it('★ 件数を出し、押すと「電話帳に登録」の出る着信だけ、もう一度で戻る。社員・電話帳・番号なしは入らない。並べ替え・何回目かは効いたまま', async () => {
      await mountTable(mixed())
      const all = ids()
      const before = nths()
      expect([toggle().text(), toggle().attributes('aria-pressed')]).toEqual(['未登録 (2)', 'false'])
      await clickOn(toggle().element)
      expect([toggle().text(), toggle().attributes('aria-pressed')]).toEqual(['未登録 (2)', 'true'])
      expect(toggle().classes()).toContain('bg-blue-600')
      expect(ids()).toEqual(['14:00', '11:00'])
      expect(rows().every(r => r.find('[data-testid="phone-history-book-add"]').exists())).toBe(true)
      expect(nths()).toEqual({ '14:00': before['14:00'], '11:00': before['11:00'] })
      await clickOn(find('phone-history-sort-time').element)
      expect(ids()).toEqual(['11:00', '14:00'])
      await clickOn(find('phone-history-sort-time').element)
      await clickOn(toggle().element)
      expect([ids(), toggle().attributes('aria-pressed')]).toEqual([all, 'false'])
    })

    it('★ 名前の絞り込みとは切り替わる', async () => {
      await mountTable(mixed())
      await clickOn(only(0).element)
      expect(filter().exists()).toBe(true)
      await clickOn(toggle().element)
      expect([ids(), filter().exists()]).toEqual([['14:00', '11:00'], false])
      await clickOn(only(1).element)
      expect([ids(), toggle().attributes('aria-pressed')]).toEqual([['11:00'], 'false'])
      expect(filter().text()).toContain('折り返し待ち の着信だけ (1 件)')
      // 戻すと全部が出る (未登録には戻らない)
      await clickOn(only(0).element)
      expect(rows()).toHaveLength(6)
    })

    it('★ 絞った中で ↑↓ と S が動く。絞る・戻すと、選んでいる行が見える所までスクロールする', async () => {
      await mountTable(mixed())
      await clickOn(toggle().element)
      await clickOn(rows()[0]!.element)
      await press('KeyS')
      expect(selectedRows()).toEqual([1])
      await press('ArrowUp')
      expect(selectedRows()).toEqual([0])
      await press('ArrowDown')
      await press('KeyS')
      expect(h.save.mock.calls.map(([, id]) => id)).toEqual(['c1', 'c4'])
      const spy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {})
      await clickOn(toggle().element)
      await nextTick()
      expect(selectedRows()).toEqual([4])
      expect(spy.mock.contexts).toEqual([rows()[4]!.element])
      spy.mockRestore()
    })

    it('★ 登録・結び付けをした着信は読み直しで消え、0 件なら文を出す。押したまま戻せて、次の着信が入れば表に出る', async () => {
      await mountTable(mixed())
      await clickOn(toggle().element)
      await clickOn(rows()[0]!.element)
      const one = mixed().map(c => c.id === 'c1' ? { ...c, book_name: '架空 工業' } : c)
      const none = one.map(c => c.id === 'c4' ? { ...c, ...taro } : c)
      await reload(one)
      expect([ids(), toggle().text(), empty().exists()]).toEqual([['11:00'], '未登録 (1)', false])
      await reload(none)
      expect([rows().length, toggle().text(), empty().text()]).toEqual([0, '未登録 (0)', '未登録の着信はありません'])
      expect(find('phone-history-empty').exists()).toBe(false)
      await reload(one)
      expect(ids()).toEqual(['11:00'])
      await reload(none)
      await clickOn(toggle().element)
      expect([rows().length, empty().exists()]).toEqual([6, false])
      await clickOn(toggle().element)
      expect(empty().exists()).toBe(true)
    })

    it('★ 開き直したら全部が出る', async () => {
      await mountTable(mixed())
      await clickOn(toggle().element)
      w.unmount()
      await mountTable(mixed())
      expect([rows().length, toggle().attributes('aria-pressed')]).toEqual([6, 'false'])
    })
  })

  it('★ 戻した・並べ替えた後は、選んでいる行が見える所までスクロールする。選んでいなければ動かさず、選びもしない', async () => {
    await mountTable(people())
    const scrolled: string[] = []
    const spy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
      scrolled.push(ids()[rows().findIndex(r => r.element === this)]!)
    })
    const go = async (id: string) => { await clickOn(find(id).element); await nextTick() }
    await go('phone-history-sort-caller')
    expect(scrolled).toEqual([])
    expect(selectedRows()).toEqual([])
    await clickOn(only(2).element)
    await nextTick()
    expect(scrolled).toEqual(['15:00'])
    await go('phone-history-show-all')
    await go('phone-history-sort-time')
    expect(scrolled).toEqual(['15:00', '15:00', '15:00'])
    expect(selectedRows()).toEqual([0])
    spy.mockRestore()
  })

  it('★ 見出しの下・枠の外に隠れる行へ動いたら、枠の中を見える所までスクロールし、続けて画面も動かす (端に余白を空ける)', async () => {
    await mountTable(list(6))
    const size = (el: Element, sizes: Record<string, number>) => {
      for (const [k, value] of Object.entries(sizes)) Object.defineProperty(el, k, { value, configurable: true })
    }
    // 枠 100、見出し 20、行 30
    size(box(), { clientHeight: 100 })
    size(box().querySelector('thead')!, { offsetHeight: 20 })
    rows().forEach((r, i) => size(r.element, { offsetTop: 20 + i * 30, offsetHeight: 30 }))
    const shown: [number, number][] = []
    let rect = { top: 100, bottom: 130 }
    rows().forEach((r, i) => Object.assign(r.element, {
      scrollIntoView: (arg: unknown) => { expect(arg).toEqual({ block: 'nearest' }); shown.push([i, box().scrollTop]) },
      getBoundingClientRect: () => rect,
    }))
    const scrollBy = vi.spyOn(window, 'scrollBy').mockImplementation(() => {})
    await clickOn(rows()[0]!.element)
    expect(shown).toEqual([])
    const tops: number[] = []
    for (const code of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowUp', 'ArrowUp']) {
      await press(code)
      tops.push(box().scrollTop)
    }
    expect(tops).toEqual([0, 10, 40, 40, 30, 0])
    expect(shown).toEqual([[1, 0], [2, 10], [3, 40], [2, 40], [1, 30], [0, 0]])
    // 余裕を持って見えていれば、画面は動かさない
    expect(scrollBy).not.toHaveBeenCalled()
    // 画面の端に張り付いた行は、32px の余白が空くまで動かす
    const height = window.innerHeight
    for (const [at, by] of [[{ top: height - 30, bottom: height }, 32], [{ top: 0, bottom: 30 }, -32], [{ top: 32, bottom: 62 }, null], [{ top: height - 62, bottom: height - 32 }, null]] as const) {
      scrollBy.mockClear()
      rect = at
      await press('ArrowDown')
      expect(scrollBy.mock.calls).toEqual(by === null ? [] : [[0, by]])
    }
    scrollBy.mockRestore()
  })

  it('★ S・D・F で始業・中間・終業を付け外しし、保存を待たずに次の行へ移る。日本語入力でも効く。最後の行ではそのまま', async () => {
    await mountTable(list(3, [[], ['mid'], ['pre', 'mid']]))
    await clickOn(rows()[0]!.element)
    h.save.mockReturnValue(new Promise(() => {}))
    await press('KeyS', { key: 'Process' })
    expect(selectedRows()).toEqual([1])
    await press('KeyD', { key: 'ｄ' })
    await press('KeyF')
    expect(h.save.mock.calls.map(([body, id]) => [id, body.tenko_kinds])).toEqual([['c0', ['pre']], ['c1', []], ['c2', ['post']]])
    expect(selectedRows()).toEqual([2])
    expect(marks()).toEqual(['始', '', '終'])
    // 保存の途中の行には付けられず、選択も動かない
    await press('ArrowUp')
    await press('KeyS')
    expect(h.save).toHaveBeenCalledTimes(3)
    expect(selectedRows()).toEqual([1])
  })

  it('★ Ctrl・Alt・Meta と一緒・押しっぱなし・ほかのキーでは印を付けない', async () => {
    await mountTable(list(2))
    await clickOn(rows()[0]!.element)
    for (const init of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }, { repeat: true }]) await press('KeyS', init)
    await press('KeyG')
    expect(h.save).not.toHaveBeenCalled()
    expect(selectedRows()).toEqual([0])
  })

  it('★ 欄・窓が開いている間と、表の外の入力では効かない', async () => {
    const position = { at: '2026-12-20T07:00:00Z', address: null, speed: null, vehicle_name: null }
    await mountTable(list(2).map(c => ({ ...c, position })))
    const closed = async () => {
      await press('KeyS', {}, box())
      await press('ArrowDown', {}, box())
      expect(h.save).not.toHaveBeenCalled()
      expect(selectedRows()).toEqual([0])
    }
    const open = async (id: string) => { await clickOn(find(id).element); await flushPromises() }
    await open('phone-history-edit')
    await closed()
    await press('KeyS', {}, find('phone-form-memo').element)
    await closed()
    await find('phone-form-cancel').trigger('click')
    await open('phone-history-phone')
    await closed()
    await find('phone-naming-cancel').trigger('click')
    for (const [id, component] of [['phone-history-book-add', PhoneBookModal], ['phone-history-position', PhoneCallPositions], ['office-short-open', OfficeShortNames]] as const) {
      await open(id)
      await closed()
      w.findComponent(component).vm.$emit('close')
      await nextTick()
    }
    await press('KeyS', {}, box())
    expect(h.save).toHaveBeenCalledTimes(1)
  })

  it('★ 行の中のボタンは今までどおり動き、その行が選ばれて続けてキーが効く。キーで押したボタンからは focus を奪わない', async () => {
    await mountTable(list(3))
    await clickOn(rows()[1]!.find('[data-testid="phone-kind-pre"]').element)
    expect(h.save).toHaveBeenLastCalledWith(expect.objectContaining({ tenko_kinds: ['pre'] }), 'c1')
    expect(selectedRows()).toEqual([1])
    expect(document.activeElement).toBe(box())
    await press('ArrowDown')
    expect(selectedRows()).toEqual([2])
    const edit = rows()[0]!.find('[data-testid="phone-history-edit"]').element as HTMLElement
    edit.focus()
    edit.click()
    await nextTick()
    expect(document.activeElement).toBe(edit)
    expect(selectedRows()).toEqual([0])
    expect(find('phone-history-form').exists()).toBe(true)
  })

  it('★ A で選んだ行の位置の窓を開き、もう一度 A で閉じる。1 回の A で開いてすぐ閉じない。閉じたら続けてキーが効く', async () => {
    const position = { at: '2026-12-20T07:00:00Z', address: null, speed: null, vehicle_name: null }
    const [first, second] = list(2)
    await mountTable([{ ...first, position }, second])
    const modal = () => w.findComponent(PhoneCallPositions)
    const key = async (init: KeyboardEventInit = {}) => { await press('KeyA', init); await flushPromises() }
    // 選んでいない
    await press('KeyA', {}, box())
    expect(modal().exists()).toBe(false)
    await clickOn(rows()[0]!.element)
    for (const init of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }, { repeat: true }]) await key(init)
    expect(modal().exists()).toBe(false)
    // ブラウザでは、表の受け手が終わった所で窓が出て、同じ A がそのまま document へ届く
    const opening = await press('KeyA')
    expect(modal().props('call').id).toBe('c0')
    expect(opening.defaultPrevented).toBe(true)
    await flushPromises()
    document.dispatchEvent(opening)
    await nextTick()
    expect(modal().exists()).toBe(true)
    // 開いている間は表のキーは効かず、押しっぱなしの A でも閉じない
    for (const code of ['ArrowDown', 'KeyS']) await press(code, {}, box())
    await key({ repeat: true })
    expect([selectedRows(), h.save.mock.calls.length, modal().exists()]).toEqual([[0], 0, true])
    await key()
    expect(modal().exists()).toBe(false)
    expect(selectedRows()).toEqual([0])

    // マウスで開いた窓も A で閉じられる。どの閉じ方でも focus は表へ戻る
    const closers = [
      () => press('KeyA', {}, document.body),
      () => press('Escape', { key: 'Escape' }, document.body),
      () => clickOn(document.querySelector('[data-testid="phone-positions-close"]')!),
      () => clickOn(document.querySelector('[data-testid="phone-positions-modal"]')!),
    ]
    for (const close of closers) {
      await clickOn(find('phone-history-position').element)
      await flushPromises()
      vi.advanceTimersByTime(1)
      box().blur()
      expect(modal().exists()).toBe(true)
      await close()
      expect(modal().exists()).toBe(false)
      expect(document.activeElement).toBe(box())
    }
    await press('KeyS')
    expect(h.save).toHaveBeenCalledTimes(1)
    // 位置の無い着信
    expect(selectedRows()).toEqual([1])
    expect((await press('KeyA')).defaultPrevented).toBe(false)
    expect(modal().exists()).toBe(false)
  })

  it('★ 続けて 5 行付けても、読み直しの古い応答で印が戻らない。選択は増えた着信でずれない', async () => {
    await mountTable(list(6))
    // サーバー: 保存が済んだ時点の印。読み直しは、始めた時点の中身を後から返す
    const server = new Map(list(6).map(c => [c.id, c]))
    const saves: (() => void)[] = []
    const loads: (() => void)[] = []
    h.save.mockImplementation((body, id) => new Promise<void>((resolve) => {
      saves.push(() => { server.set(id, { ...server.get(id)!, ...body }); resolve() })
    }))
    h.list.mockImplementation(() => {
      const calls = [...server.values()]
      return new Promise((resolve) => { loads.push(() => resolve({ calls, phones: [] })) })
    })
    const want = ['始', '始', '始', '始', '始', '']
    await clickOn(rows()[0]!.element)
    // 印を付ける前に始まった 1 分ごとの読み直し
    changes.value++
    await nextTick()
    for (let i = 0; i < 5; i++) await press('KeyS')
    expect([marks(), selectedRows()]).toEqual([want, [5]])
    // 保存は順番どおりに終わらない。読み直しの応答は、保存の合間に届く・後から古いものが届く
    loads[0]!()
    await flushPromises()
    expect(marks()).toEqual(want)
    for (const i of [1, 0, 3]) {
      saves[i]!()
      await flushPromises()
      expect(marks()).toEqual(want)
    }
    expect(loads).toHaveLength(4)
    for (const i of [3, 1, 2]) {
      loads[i]!()
      await flushPromises()
      expect(marks()).toEqual(want)
    }
    // ほかの PC の着信が上に増えた
    server.clear()
    for (const c of [call({ id: 'new', tenko_kinds: [] }), ...list(6, [['pre'], ['pre'], [], ['pre']])]) server.set(c.id, c)
    for (const i of [4, 2]) {
      saves[i]!()
      await flushPromises()
    }
    loads.at(-1)!()
    await flushPromises()
    expect([marks(), selectedRows()]).toEqual([['', ...want], [6]])
  })

  it('★ 保存に失敗したら、その行に理由を出して印を戻す。選択は先へ進んだまま', async () => {
    await mountTable(list(2))
    h.save.mockRejectedValueOnce(new Error('offline'))
    await clickOn(rows()[0]!.element)
    await press('KeyS')
    await flushPromises()
    expect(rows()[0]!.find('[data-testid="phone-kind-error"]').text()).toContain('offline')
    expect(rows()[1]!.find('[data-testid="phone-kind-error"]').exists()).toBe(false)
    expect([marks(), selectedRows()]).toEqual([['', ''], [1]])
  })

  it('★ 印を持たない古いサーバーの応答では、案内を出さず、選択もキーも効かない', async () => {
    await mountTable([call()])
    expect(find('phone-history-keys').exists()).toBe(false)
    expect(box().hasAttribute('tabindex')).toBe(false)
    await clickOn(rows()[0]!.element)
    await press('ArrowDown', {}, box())
    expect(selectedRows()).toEqual([])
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
    expect(shown.map(p => p.findAll('span.w-fit').map(l => l.text()))).toEqual([
      ['長崎県 佐世保市 架空町', '架空市場', '16:03 40 km/h'], ['架空市1', '16:03 0 km/h'], ['位置なし', '16:03 0 km/h'], ['架空市1', '16:03'],
    ])
    // 住所も場所の名前も 1 行に収めて切り、全部は title で読める
    const place = shown[0]!.find('[data-testid="address-place"]')
    expect([place.classes('truncate'), place.attributes('title')]).toEqual([true, '架空市場'])
    const main = shown[0]!.find('[data-testid="address-main"]')
    expect([main.classes('truncate'), main.attributes('title')]).toEqual([true, '長崎県 佐世保市 架空町'])
    // 行の高さをそろえる: 場所の名前が無くても 3 行とし、空けた行は押せない (w-fit でない)。位置の無い着信も 3 行分を空ける
    expect(shown.map(p => p.element.children.length)).toEqual([3, 3, 3, 3])
    expect(shown[1]!.element.children[1]!.textContent).toBe('\u00A0')
    expect(shown[1]!.element.children[1]!.querySelector('.w-fit')).toBeNull()
    expect(w.findAll('[data-testid="phone-history-no-position"]').map(p => p.element.textContent)).toEqual([' \n \n ', ' \n \n '])
    // 押せるのは文字の上だけ (空いた所は行の選択)
    expect(shown[0]!.classes()).toEqual(expect.arrayContaining(['pointer-events-none', '[&_.w-fit]:pointer-events-auto']))
    // 電話の瞬間の位置ではないことは title に残す
    expect(shown[0]!.attributes('title')).toContain('電話に一番近いデジタコの記録 (約 10 分おき)')
    await shown[1]!.trigger('click')
    const modal = () => w.findComponent(PhoneCallPositions)
    expect(modal().props('call').id).toBe('c2')
    modal().vm.$emit('close')
    await nextTick()
    expect(modal().exists()).toBe(false)
  })

  it('★ 社員の決まっていない番号に、LINE WORKS に在るかを出す。直し方はマウスを載せると出る。社員・番号なし・まだ引いていない・古いサーバーでは出さず、行の高さは同じ', async () => {
    const match = (id: string, lineworks_match?: string | null, extra = {}) => call({ id, lineworks_match, ...extra })
    await mount([
      match('c1', 'none'), match('c2', 'one', { book_name: '架空 商店' }), match('c3', 'many', { caller_name: '折り返し待ち' }),
      match('c4', null), match('c5'), match('c6', 'one', { employee_id: 'e1', employee_name: '架空 太郎' }), match('c7', 'none', { caller_number: null }),
    ])
    const shown = rows().map(r => r.find('[data-testid="phone-history-lineworks"]')).map(l => l.exists() ? [l.text(), l.attributes('title')] : null)
    expect(shown).toEqual([
      ['LINE WORKS に無い番号', undefined],
      ['LINE WORKS にあり (社員と未結び付け)', '「社員と結び付ける」で社員を選ぶと、名前が付きます'],
      ['LINE WORKS で 2 人以上が同じ番号', 'LINE WORKS の番号を 1 人だけに直すと、社員と結び付けられます'],
      null, null, null, null,
    ])
    // その場で結び付けられるのは、1 人だけ在る番号
    const buttons = rows().map(r => r.find('[data-testid="phone-history-link"]').exists())
    expect(buttons).toEqual([false, true, false, false, false, false, false])
    // どの行も 3 行分: 出した行 + 残りの空き
    const blank = (i: number) => rows()[i]!.find('[data-testid="phone-history-no-position"] [aria-hidden]').element.textContent!.split('\n').length
    expect(rows().map((_, i) => Number(shown[i] !== null) + Number(buttons[i]) + blank(i))).toEqual(Array(7).fill(3))
  })

  it('★ 「社員と結び付ける」で、その着信の窓を開く。結び付けたら閉じて着信を読み直す。開いている間は表のキーを効かせない', async () => {
    await mount([call({ tenko_kinds: [], lineworks_match: 'one' }), call({ id: 'c2', tenko_kinds: [], lineworks_match: 'one' })])
    const modal = () => w.findComponent(PhoneCallLinkModal)
    const open = (i: number) => rows()[i]!.find('[data-testid="phone-history-link"]').trigger('click')
    await open(1)
    expect(modal().props('call').id).toBe('c2')
    // 押した行が選ばれたまま動かない
    const box = find('phone-history-scroll')
    const selected = () => rows().map(r => r.attributes('aria-current') === 'true')
    await box.trigger('keydown', { code: 'ArrowUp' })
    expect(selected()).toEqual([false, true])
    modal().vm.$emit('close')
    await nextTick()
    expect(modal().exists()).toBe(false)
    expect(h.list).toHaveBeenCalledTimes(1)
    await box.trigger('keydown', { code: 'ArrowUp' })
    expect(selected()).toEqual([true, false])
    await open(0)
    modal().vm.$emit('linked')
    await flushPromises()
    expect(modal().exists()).toBe(false)
    expect(h.list).toHaveBeenCalledTimes(2)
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

  it('★ 見出しの携帯のボタンで、その携帯の着信を隠す・戻す。携帯の無い手入力の着信はいつも出し、ほかの絞り込みと一緒に掛かる', async () => {
    const B = '02:00:00:00:00:0b'
    await mount([
      call({ id: 'a1' }), call({ id: 'b1', phone_mac: B, started_at: '2026-12-20T06:00:00Z' }),
      call({ id: 'm1', source: 'manual', phone_mac: null, caller_number: '0300000009', started_at: '2026-12-20T05:00:00Z' }),
    ], [{ phone_mac: MAC, name: '株' }, { phone_mac: B, name: '有' }])
    const buttons = () => w.findAll('[data-testid="phone-filter-phone"]')
    expect(buttons().map(b => [b.text(), b.attributes('aria-pressed')])).toEqual([['株', 'true'], ['有', 'true']])
    const before = rows().length
    await buttons()[0]!.trigger('click')
    expect(buttons()[0]!.attributes('aria-pressed')).toBe('false')
    expect(buttons()[0]!.classes()).toContain('line-through')
    expect(rows()).toHaveLength(before - 1)
    // 未登録の絞り込みとも一緒に掛かる (株の着信は未登録でも出ない)
    await find('phone-unregistered-toggle').trigger('click')
    expect(rows()).toHaveLength(2)
    await buttons()[1]!.trigger('click')
    expect(rows()).toHaveLength(1)
    await find('phone-unregistered-toggle').trigger('click')
    // 手入力 (携帯なし) だけが残る
    expect(rows()).toHaveLength(1)
    await buttons()[0]!.trigger('click')
    await buttons()[1]!.trigger('click')
    expect(rows()).toHaveLength(before)
  })

  it('選んだ携帯の着信が無ければそう出す', async () => {
    await mount([call()], [{ phone_mac: MAC, name: '株' }])
    await find('phone-filter-phone').trigger('click')
    expect(find('phone-history-unregistered-empty').text()).toBe('選んだ携帯の着信はありません')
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
    expect(cells(0).slice(0, 5)).toEqual(['12/20416:03:36', '架空商店折り返す', '', '出た', '本社の携帯'])
    // 着信時刻は月日 (と何回目かの印) と時刻の 2 行
    expect(find('phone-history-time').findAll('span.flex').map(s => s.text())).toEqual(['12/204', '16:03:36'])
    expect(cells(2).slice(1, 4)).toEqual(['番号なし', '', expect.stringContaining('不在')])
    expect(cells(2)[3]).toContain('開発用')
    expect(cells(3).slice(3, 5)).toEqual([expect.stringMatching(/出た\s*手入力/), ''])
    expect(cells(4)[3]).toBe('不明')
    expect(cells(5)[3]).toBe('着信中')
  })

  it('表の高さは渡されたクラスで決める。渡さなければ今までどおり', async () => {
    await mount([call()])
    expect(find('phone-history-scroll').classes()).toEqual(['overflow-auto', '-outline-offset-2', 'max-h-96'])
    await w.setProps({ scrollClass: 'xl:max-h-none' })
    expect(find('phone-history-scroll').classes()).toEqual(['overflow-auto', '-outline-offset-2', 'xl:max-h-none'])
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

  it('★ 1 行ずつ除外でき、消さずに取り消し線で出して「未登録」に数えない。もう一度押すと戻る。失敗したら理由を出す', async () => {
    await mount([call({ tenko_kinds: [] })])
    const button = () => find('phone-history-exclude')
    const state = () => [button().text(), find('phone-history-row').attributes('data-excluded'), find('phone-history-row').classes().some(x => x.includes('line-through')), find('phone-unregistered-toggle').text(), find('phone-history-book-add').exists()]
    expect(state()).toEqual(['除外', 'false', false, '未登録 (1)', true])
    h.save.mockRejectedValueOnce(new Error('offline'))
    await button().trigger('click')
    await flushPromises()
    expect(find('phone-history-error').text()).toContain('除外を保存できませんでした')
    h.list.mockResolvedValue({ calls: [call({ tenko_kinds: ['skip'] })], phones: [] })
    await button().trigger('click')
    await flushPromises()
    expect(h.save).toHaveBeenLastCalledWith(expect.objectContaining({ started_at: '2026-12-20T07:03:36Z', caller_number: '0300000000', tenko_kinds: ['skip'] }), 'c1')
    expect(state()).toEqual(['戻す', 'true', true, '未登録 (0)', false])
    await button().trigger('click')
    await flushPromises()
    expect(h.save).toHaveBeenLastCalledWith(expect.objectContaining({ tenko_kinds: [] }), 'c1')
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

  describe('検知器の測定', () => {
    const measure = (extra: Partial<MeasureRow> = {}): MeasureRow => ({
      id: 'session s1', source: 'session', ref: 's1', started_at: '2026-12-20T07:02:00Z', employee_id: 'e1', employee_code: '9001', employee_name: '架空 太郎',
      employee_department: '架空営業所', employee_office: '架', alcohol: '0.000', alert: false, tenko_kinds: [], position: null, ...extra,
    })
    const ids = () => rows().map(r => r.find('[data-testid="phone-history-time"]').text())
    beforeEach(() => {
      localStorage.setItem('alc-phone-history-measures', '1')
      Object.assign(measures, { rows: ref([]), error: ref(''), legacyError: ref(''), legacyLoading: ref(false), legacyPartial: ref(false) })
      measures.saveKinds.mockResolvedValue(undefined)
    })
    afterEach(() => {
      localStorage.removeItem('alc-phone-history-measures')
      measures.rows.value = []
    })

    it('★ ボタンで出し隠しし、この PC が覚える。出している間だけ「検知器を更新」を出す。読み直しは着信と一緒', async () => {
      localStorage.removeItem('alc-phone-history-measures')
      await mount([call()])
      const on = measureArgs.mock.lastCall![0] as { value: boolean }
      const toggle = () => find('phone-measures-toggle')
      expect([toggle().attributes('aria-pressed'), find('phone-measures-update').exists(), on.value]).toEqual(['false', false, false])
      measures.refresh.mockClear()
      await toggle().trigger('click')
      expect([toggle().attributes('aria-pressed'), on.value, localStorage.getItem('alc-phone-history-measures')]).toEqual(['true', true, '1'])
      expect(measures.refresh).toHaveBeenCalledTimes(1)
      await find('phone-measures-update').trigger('click')
      expect(measures.update).toHaveBeenCalledTimes(1)
      measures.legacyLoading.value = true
      await nextTick()
      expect([find('phone-measures-update').text(), find('phone-measures-update').attributes('disabled')]).toEqual(['旧検知機を読み込み中…', ''])
      vi.advanceTimersByTime(60_000)
      await flushPromises()
      expect(measures.refresh).toHaveBeenCalledTimes(2)
      await toggle().trigger('click')
      expect([on.value, localStorage.getItem('alc-phone-history-measures')]).toEqual([false, '0'])
    })

    it('★ 期間は一番古い着信から今まで。7 日まで。着信が無ければ 7 日', async () => {
      const from = () => (measureArgs.mock.lastCall![1] as () => { from: string, to: string })()
      await mount([call(), call({ id: 'c2', started_at: '2026-12-18T00:00:00Z' })])
      expect(from()).toEqual({ from: '2026-12-18T00:00:00.000Z', to: '2026-12-20T09:00:00.000Z' })
      w.unmount()
      await mount([call({ started_at: '2026-12-01T00:00:00Z' })])
      expect(from().from).toBe('2026-12-13T08:00:00.000Z')
      w.unmount()
      await mount()
      expect(from().from).toBe('2026-12-13T08:00:00.000Z')
    })

    it('★ 時刻の順に混ぜ、名前・営業所・車両と記録の時刻・値・出どころを出す。編集・除外・携帯・何回目かは出さない', async () => {
      const employee = { employee_id: 'e1', employee_name: '架空 太郎' }
      measures.rows.value = [
        measure({ position: { at: '2026-12-20T07:10:00Z', vehicle_name: '車両 1' } }),
        measure({ id: 'legacy a', source: 'legacy', started_at: '2026-12-20T06:00:00Z', alcohol: '0.120', alert: true, employee_office: null }),
        measure({ id: 'legacy b', source: 'legacy', started_at: '2026-12-20T05:00:00Z', alcohol: '', alert: true, employee_id: null, employee_name: null, employee_department: null, employee_office: null }),
        measure({ id: 'legacy c', source: 'legacy', started_at: '2026-12-20T04:00:00Z', alcohol: null, employee_id: null, employee_name: null, employee_code: null }),
      ]
      await mount([call({ ...employee }), call({ ...employee, id: 'c2', started_at: '2026-12-20T06:30:00Z' })])
      expect(ids().map(t => t.replace(/^12\/20/, ''))).toEqual(['新16:03:36', '16:02:00', '115:30:00', '15:00:00', '14:00:00', '13:00:00'])
      expect([1, 3, 4, 5].map(i => cells(i).slice(1))).toEqual([
        ['架空 太郎(9001)架車両 1 (16:10 の記録)', '始中終×', '0.000', '新検知', ''],
        ['架空 太郎(9001)架空営業所', '始中終×', '0.120', '旧検知', ''],
        ['9001', '始中終×', '値なし', '旧検知', ''],
        ['社員不明架', '始中終×', '—', '旧検知', ''],
      ])
      expect(rows().map(r => r.find('[data-testid="phone-measure-alcohol"]')).map(a => a.exists() && a.classes().includes('text-red-600'))).toEqual([false, false, false, true, true, false])
      expect(rows()[5]!.find('[data-testid="phone-measure-alcohol"]').attributes('title')).toContain('旧検知機の PC')
      for (const i of [1, 3, 4, 5]) for (const t of ['edit', 'delete', 'nth', 'phone']) expect(rows()[i]!.find(`[data-testid="phone-history-${t}"]`).exists()).toBe(false)
      expect(rows()[5]!.find('[data-testid="phone-history-only"]').exists()).toBe(false)
    })

    it('★ 名前で絞ると、その人の着信と測定が両方残る。測定の名前からも絞れて、人の並びでも続く', async () => {
      measures.rows.value = [measure(), measure({ id: 'session s2', started_at: '2026-12-20T07:01:00Z', employee_id: 'e2', employee_name: '架空 次郎' })]
      await mount([call({ employee_id: 'e1', employee_name: '架空 太郎' }), call({ id: 'c2', started_at: '2026-12-20T07:00:00Z', employee_id: 'e2', employee_name: '架空 次郎' })])
      await rows()[1]!.find('[data-testid="phone-history-only"]').trigger('click')
      expect([rows().length, find('phone-history-filter').text()]).toEqual([2, '架空 太郎 の着信と測定だけ (2 件) すべて表示'])
      await rows()[1]!.find('[data-testid="phone-history-only"]').trigger('click')
      expect(rows()).toHaveLength(4)
      await find('phone-history-sort-caller').trigger('click')
      expect(rows().map(r => r.text().includes('次郎'))).toEqual([true, true, false, false])
    })

    it('★ 「未登録」に測定の行は入らず、件数にも数えない。着信が無く測定だけでも、押せて戻せる', async () => {
      measures.rows.value = [measure(), measure({ id: 'legacy a', source: 'legacy', employee_id: null, employee_name: null, employee_code: null })]
      await mount([call()])
      const toggle = () => find('phone-unregistered-toggle')
      expect([rows().length, toggle().text()]).toEqual([3, '未登録 (1)'])
      await toggle().trigger('click')
      expect([rows().length, find('phone-measure-alcohol').exists()]).toEqual([1, false])
      w.unmount()
      await mount()
      await toggle().trigger('click')
      expect([rows().length, find('phone-history-unregistered-empty').exists()]).toEqual([0, true])
      await toggle().trigger('click')
      expect(rows()).toHaveLength(2)
    })

    it('★ ↑↓ と S・D・F は測定の行でも効き、測定の保存のしかたで残す。A では何も開かない', async () => {
      measures.rows.value = [measure({ position: { at: '2026-12-20T07:10:00Z', vehicle_name: '車両 1' } })]
      await mount([call({ tenko_kinds: [] })])
      await rows()[0]!.trigger('click')
      const press = (code: string) => find('phone-history-scroll').trigger('keydown', { code })
      await press('ArrowDown')
      await press('KeyA')
      expect(w.findComponent(PhoneCallPositions).exists()).toBe(false)
      await press('KeyF')
      expect(measures.saveKinds).toHaveBeenCalledWith(measures.rows.value[0], ['post'])
      expect(h.save).not.toHaveBeenCalled()
    })

    it('★ 読めなかったことを知らせる。着信が無くても測定は出す。営業所の略称を変えたら引き直す', async () => {
      measures.rows.value = [measure()]
      await mount()
      expect([rows().length, find('phone-history-empty').exists()]).toEqual([1, false])
      for (const id of ['error', 'legacy-error', 'partial']) expect(find(`phone-measures-${id}`).exists()).toBe(false)
      measures.error.value = '読めませんでした'
      measures.legacyError.value = 'つながりません'
      measures.legacyPartial.value = true
      await nextTick()
      expect(find('phone-measures-error').text()).toBe('読めませんでした')
      expect(find('phone-measures-legacy-error').text()).toBe('旧検知機の、印の無い測定は出ていないことがあります: つながりません')
      expect(find('phone-measures-partial').exists()).toBe(true)
      await find('office-short-open').trigger('click')
      w.findComponent(OfficeShortNames).vm.$emit('changed')
      await flushPromises()
      expect(measures.loadPeople).toHaveBeenCalledTimes(1)
    })
  })
})
