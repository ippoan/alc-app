import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { h } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import TipsBox from '~/components/TipsBox.vue'

describe('TipsBox', () => {
  const mount = (since?: string, title = '使い方') =>
    mountSuspended(TipsBox, { props: { title, since }, slots: { default: () => h('button', '取り込む'), tips: () => '押します' } })
  const isNew = async (since?: string, title?: string) => (await mount(since, title)).find('[data-testid="tips-new"]').exists()
  beforeEach(() => {
    localStorage.clear()
    vi.useFakeTimers({ now: new Date('2026-12-22T03:00:00Z'), toFake: ['Date'] })
  })
  afterEach(() => {
    vi.useRealTimers()
    localStorage.clear()
  })

  it('ボタンと、マウスを乗せると出る説明を出す。公開日が無ければ「NEW」は付けない', async () => {
    const c = await mount()
    expect(c.find('button').text()).toBe('取り込む')
    expect(c.find('[data-testid="tips-body"]').classes()).toEqual(expect.arrayContaining(['hidden', 'group-hover/tips:block']))
    expect(c.find('[data-testid="tips-body"]').text()).toBe('使い方押します')
    expect(c.findAll('[data-testid="tips-new"], [data-testid="tips-new-hide"]')).toHaveLength(0)
  })

  it('説明は左に揃え、right なら右に揃える', async () => {
    const c = await mount()
    expect(c.find('[data-testid="tips-body"]').classes()).toContain('left-0')
    await c.setProps({ align: 'right' })
    expect(c.find('[data-testid="tips-body"]').classes()).toContain('right-0')
  })

  it('★ 「NEW」は公開日から 7 日で消える (日本時間の日付で)', async () => {
    expect(await isNew('2026-12-22')).toBe(true)
    vi.setSystemTime(new Date('2026-12-28T14:59:59Z'))
    expect(await isNew('2026-12-22')).toBe(true)
    vi.setSystemTime(new Date('2026-12-28T15:00:00Z'))
    expect(await isNew('2026-12-22')).toBe(false)
  })

  it('★ 「NEW の印を消す」を押すと開き直しても出ない。説明は残り、ほかの Tips と次の公開日の印は残る', async () => {
    const c = await mount('2026-12-22')
    await c.find('[data-testid="tips-new-hide"]').trigger('click')
    expect(c.find('[data-testid="tips-body"]').text()).toBe('使い方押します')
    expect(c.find('[data-testid="tips-new"]').exists()).toBe(false)
    expect(await isNew('2026-12-22')).toBe(false)
    expect(await isNew('2026-12-22', '別の使い方')).toBe(true)
    expect(await isNew('2026-12-23')).toBe(true)
  })
})
