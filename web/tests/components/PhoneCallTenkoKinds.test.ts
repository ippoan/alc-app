import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import PhoneCallTenkoKinds from '~/components/PhoneCallTenkoKinds.vue'
import type { PhoneCall, PhoneCallTenkoKind } from '~/types'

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
      ['始', '始業', 'false', false], ['中', '中間', 'true', true], ['終', '終業', 'false', false],
    ])
  })

  it('★ 押したらその場で、今の行の値と一緒に保存する。途中は 3 つとも押せず、途中の読み直しでも戻らない', async () => {
    await mount(call(['post']))
    expect(checked()).toEqual([false, false, true])
    let done!: () => void
    h.save.mockReturnValueOnce(new Promise<void>((r) => { done = r }))
    await w.find('[data-testid="phone-kind-pre"]').trigger('click')
    expect(h.save).toHaveBeenCalledWith({ ...values, tenko_kinds: ['pre', 'post'] }, 'c1')
    expect(disabled()).toEqual([true, true, true])
    await w.setProps({ call: call(['post']) })
    expect(checked()).toEqual([true, false, true])
    expect(w.emitted('saved')).toBeUndefined()
    done()
    await flushPromises()
    expect(w.emitted('saved')).toHaveLength(1)
    expect(disabled()).toEqual([false, false, false])
    expect(checked()).toEqual([true, false, true])
    // 読み直した着信が届いたら、サーバーの値を出す
    await w.setProps({ call: call(['mid']) })
    expect(checked()).toEqual([false, true, false])
  })

  it('★ 外から呼んでもボタンと同じ 1 つの保存。保存の途中・印を持たない応答では何もしない', async () => {
    await mount(call(['post']))
    const press = (k: PhoneCallTenkoKind) => (w.vm as unknown as { press: (k: PhoneCallTenkoKind) => boolean }).press(k)
    h.save.mockReturnValueOnce(new Promise<void>(() => {}))
    expect(press('pre')).toBe(true)
    expect(press('mid')).toBe(false)
    expect(h.save).toHaveBeenCalledTimes(1)
    expect(h.save).toHaveBeenCalledWith({ ...values, tenko_kinds: ['pre', 'post'] }, 'c1')
    w.unmount()
    await mount(call())
    expect(press('pre')).toBe(false)
    expect(h.save).toHaveBeenCalledTimes(1)
  })

  it('★ 失敗したら元に戻して理由を出す。次に押すと理由は消える', async () => {
    await mount(call(['pre']))
    h.save.mockRejectedValueOnce(new Error('offline'))
    await w.find('[data-testid="phone-kind-pre"]').trigger('click')
    await flushPromises()
    expect(checked()).toEqual([true, false, false])
    expect(disabled()).toEqual([false, false, false])
    expect(w.find('[data-testid="phone-kind-error"]').text()).toBe('印を保存できませんでした: offline')
    expect(w.emitted('saved')).toBeUndefined()
    await w.find('[data-testid="phone-kind-pre"]').trigger('click')
    await flushPromises()
    expect(h.save).toHaveBeenLastCalledWith({ ...values, tenko_kinds: [] }, 'c1')
    expect(w.find('[data-testid="phone-kind-error"]').exists()).toBe(false)
  })
})
