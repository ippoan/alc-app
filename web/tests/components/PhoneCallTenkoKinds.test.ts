import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import PhoneCallTenkoKinds from '~/components/PhoneCallTenkoKinds.vue'
import type { PhoneCall, PhoneCallTenkoKind } from '~/types'
import type { MeasureRow } from '~/utils/measure-rows'

const h = vi.hoisted(() => ({ save: vi.fn() }))
vi.mock('~/utils/api', async importOriginal => ({ ...await importOriginal<object>(), savePhoneCall: h.save }))

const values = {
  phone_mac: '02:00:00:00:00:0a', caller_number: '0300000000', caller_name: null, memo: 'メモ',
  started_at: '2026-12-20T07:03:36Z', answered_at: null, ended_at: null,
}
const call = (tenko_kinds?: PhoneCallTenkoKind[]): PhoneCall => ({
  id: 'c1', source: 'auto', dev: false, employee_id: null, employee_name: null, employee_code: null, ...values, tenko_kinds,
})

describe('PhoneCallTenkoKinds', () => {
  let w: Awaited<ReturnType<typeof mountSuspended>>
  const buttons = () => w.findAll('button')
  const checked = () => buttons().map(b => b.attributes('aria-pressed') === 'true')
  const disabled = () => buttons().map(b => (b.element as HTMLButtonElement).disabled)
  beforeEach(() => { vi.resetAllMocks() })
  const mount = async (c: PhoneCall) => { w = await mountSuspended(PhoneCallTenkoKinds, { props: { call: c } }) }

  it('印を持たない古いサーバーの応答では出さない', async () => {
    await mount(call())
    expect(buttons()).toHaveLength(0)
  })

  it('★ 「始」「中」「終」のボタンで、付いているものだけ塗る。元の言葉は title に出す', async () => {
    await mount(call(['mid']))
    expect(buttons().map(b => [b.text(), b.attributes('title'), b.attributes('aria-pressed'), b.classes().includes('bg-blue-600')])).toEqual([
      ['始', '始業 (右クリックで選択肢)', 'false', false], ['中', '中間 (右クリックで選択肢)', 'true', true],
      ['終', '終業 (右クリックで選択肢)', 'false', false], ['×', '点呼簿に登録しない (右クリックで選択肢)', 'false', false],
    ])
  })

  it('★ 印は 1 つだけ。別の印を押すと入れ替わり、付いている印を押すと外れる。前から 2 つ付いていれば両方見せ、押した印だけにする', async () => {
    for (const [before, kind, after] of [
      [[], 'mid', ['mid']], [['mid'], 'post', ['post']], [['mid'], 'mid', []],
      [['mid', 'post'], 'post', ['post']], [['mid', 'post'], 'mid', ['mid']], [['mid', 'post'], 'pre', ['pre']],
    ] as [PhoneCallTenkoKind[], PhoneCallTenkoKind, PhoneCallTenkoKind[]][]) {
      const shown = (on: PhoneCallTenkoKind[]) => (['pre', 'mid', 'post', 'skip'] as const).map(k => on.includes(k))
      await mount(call(before))
      expect(checked()).toEqual(shown(before))
      await w.find(`[data-testid="phone-kind-${kind}"]`).trigger('click')
      expect(h.save).toHaveBeenLastCalledWith({ ...values, tenko_kinds: after }, 'c1')
      await flushPromises()
      expect(checked()).toEqual(shown(after))
      w.unmount()
    }
  })

  it('★ 終業＋次の始業は黄色。欄 (shownAs) の中ではその欄のボタンだけ光る。ほかの印は青のまま', async () => {
    const color = () => buttons().map(b => b.classes().includes('bg-yellow-300') ? 'y' : b.classes().includes('bg-blue-600') ? 'b' : '-')
    await mount(call(['pre', 'post']))
    expect(color()).toEqual(['y', '-', 'y', '-'])
    w.unmount()
    for (const [shownAs, want] of [['post', ['-', '-', 'y', '-']], ['pre', ['y', '-', '-', '-']]] as [PhoneCallTenkoKind, string[]][]) {
      w = await mountSuspended(PhoneCallTenkoKinds, { props: { call: call(['pre', 'post']), shownAs } })
      expect(color()).toEqual(want)
      expect(checked()).toEqual([true, false, true, false])
      w.unmount()
    }
    w = await mountSuspended(PhoneCallTenkoKinds, { props: { call: call(['post']), shownAs: 'post' } })
    expect(color()).toEqual(['-', '-', 'b', '-'])
  })

  it('★ 右クリックで選択肢を出し、選んだ印にする。「終業＋次の始業」は始業と終業の両方。今の印は太字、外を押すと閉じる', async () => {
    await mount(call(['post']))
    const menu = () => w.find('[data-testid="phone-kind-menu"]')
    expect(menu().exists()).toBe(false)
    await w.find('[data-testid="phone-kind-mid"]').trigger('contextmenu')
    const choices = () => w.findAll('[data-testid="phone-kind-choice"]')
    expect(choices().map(c => [c.text(), c.attributes('aria-checked')])).toEqual([
      ['始業', 'false'], ['中間', 'false'], ['終業', 'true'], ['終業＋次の始業', 'false'], ['点呼簿に登録しない', 'false'], ['印を外す', 'false'],
    ])
    await w.find('[data-testid="phone-kind-menu-close"]').trigger('click')
    expect(menu().exists()).toBe(false)
    expect(h.save).not.toHaveBeenCalled()
    for (const [i, after] of [[3, ['pre', 'post']], [5, []], [4, ['skip']]] as [number, PhoneCallTenkoKind[]][]) {
      await w.find('[data-testid="phone-kind-post"]').trigger('contextmenu')
      await choices()[i]!.trigger('click')
      expect(h.save).toHaveBeenLastCalledWith({ ...values, tenko_kinds: after }, 'c1')
      expect(menu().exists()).toBe(false)
      await flushPromises()
    }
    await w.find('[data-testid="phone-kind-pre"]').trigger('contextmenu')
    await w.find('[data-testid="phone-kind-menu-close"]').trigger('contextmenu')
    expect(menu().exists()).toBe(false)
  })

  it('★ 押したらその場で、今の行の値と一緒に保存する。途中はどれも押せず、途中の読み直しでも戻らない', async () => {
    await mount(call(['post']))
    expect(checked()).toEqual([false, false, true, false])
    let done!: () => void
    h.save.mockReturnValueOnce(new Promise<void>((r) => { done = r }))
    await w.find('[data-testid="phone-kind-pre"]').trigger('click')
    expect(h.save).toHaveBeenCalledWith({ ...values, tenko_kinds: ['pre'] }, 'c1')
    expect(disabled()).toEqual([true, true, true, true])
    await w.setProps({ call: call(['post']) })
    expect(checked()).toEqual([true, false, false, false])
    expect(w.emitted('saved')).toBeUndefined()
    done()
    await flushPromises()
    expect(w.emitted('saved')).toHaveLength(1)
    expect(disabled()).toEqual([false, false, false, false])
    expect(checked()).toEqual([true, false, false, false])
    // 読み直した着信が届いたら、サーバーの値を出す
    await w.setProps({ call: call(['mid']) })
    expect(checked()).toEqual([false, true, false, false])
  })

  it('★ 外から呼んでもボタンと同じ 1 つの保存。保存の途中・印を持たない応答では何もしない', async () => {
    await mount(call(['post']))
    const press = (k: PhoneCallTenkoKind) => (w.vm as unknown as { press: (k: PhoneCallTenkoKind) => boolean }).press(k)
    h.save.mockReturnValueOnce(new Promise<void>(() => {}))
    expect(press('pre')).toBe(true)
    expect(press('mid')).toBe(false)
    expect(h.save).toHaveBeenCalledTimes(1)
    expect(h.save).toHaveBeenCalledWith({ ...values, tenko_kinds: ['pre'] }, 'c1')
    w.unmount()
    await mount(call())
    expect(press('pre')).toBe(false)
    expect(h.save).toHaveBeenCalledTimes(1)
  })

  it('★ 自動の印は点線と「自動」で出し、押すと外れずに人の印になる。選択肢に「印を外す」は出さない', async () => {
    await mount({ ...call(['pre']), tenko_auto: true })
    const pre = w.find('[data-testid="phone-kind-pre"]')
    expect([pre.classes().includes('border-dashed'), pre.classes().includes('bg-blue-600'), pre.attributes('title')]).toEqual([true, false, '始業 (自動。押すと手動の印にします)'])
    expect(w.find('[data-testid="phone-kind-auto"]').text()).toBe('自動')
    await pre.trigger('contextmenu')
    expect(w.findAll('[data-testid="phone-kind-choice"]').map(b => b.text())).toEqual(['始業', '中間', '終業', '終業＋次の始業', '点呼簿に登録しない'])
    await w.find('[data-testid="phone-kind-menu-close"]').trigger('click')
    await pre.trigger('click')
    await flushPromises()
    expect(h.save).toHaveBeenCalledWith({ ...values, tenko_kinds: ['pre'] }, 'c1')
    expect([w.find('[data-testid="phone-kind-auto"]').exists(), pre.classes().includes('bg-blue-600')]).toEqual([false, true])
  })

  it('★ 失敗したら元に戻して理由を出す。次に押すと理由は消える', async () => {
    await mount(call(['pre']))
    h.save.mockRejectedValueOnce(new Error('offline'))
    await w.find('[data-testid="phone-kind-pre"]').trigger('click')
    await flushPromises()
    expect(checked()).toEqual([true, false, false, false])
    expect(disabled()).toEqual([false, false, false, false])
    expect(w.find('[data-testid="phone-kind-error"]').text()).toBe('印を保存できませんでした: offline')
    expect(w.emitted('saved')).toBeUndefined()
    await w.find('[data-testid="phone-kind-pre"]').trigger('click')
    await flushPromises()
    expect(h.save).toHaveBeenLastCalledWith({ ...values, tenko_kinds: [] }, 'c1')
    expect(w.find('[data-testid="phone-kind-error"]').exists()).toBe(false)
  })

  it('★ 検知器の測定では、渡された保存のしかたで印を残す (着信の口は呼ばない)。失敗したら戻して理由を出す', async () => {
    const row = { id: 'session s1', source: 'session', ref: 's1', tenko_kinds: ['pre'] } as unknown as MeasureRow
    const save = vi.fn().mockResolvedValue(undefined)
    w = await mountSuspended(PhoneCallTenkoKinds, { props: { call: row, save } })
    await w.find('[data-testid="phone-kind-post"]').trigger('click')
    await flushPromises()
    expect(save).toHaveBeenCalledWith(row, ['post'])
    expect([h.save.mock.calls.length, w.emitted('saved')?.length, checked()]).toEqual([0, 1, [false, false, true, false]])
    save.mockRejectedValue(new Error('500'))
    await w.find('[data-testid="phone-kind-mid"]').trigger('click')
    await flushPromises()
    expect([checked(), w.find('[data-testid="phone-kind-error"]').text()]).toEqual([[true, false, false, false], '印を保存できませんでした: 500'])
  })
})
