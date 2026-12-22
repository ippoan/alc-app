import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import TipsBox from '~/components/TipsBox.vue'

describe('TipsBox', () => {
  const mount = (since?: string, title = '使い方') => mountSuspended(TipsBox, { props: { title, since }, slots: { default: () => '押します' } })
  const isNew = async (since?: string, title?: string) => (await mount(since, title)).find('[data-testid="tips-new"]').exists()
  beforeEach(() => {
    localStorage.clear()
    vi.useFakeTimers({ now: new Date('2026-12-22T03:00:00Z'), toFake: ['Date'] })
  })
  afterEach(() => {
    vi.useRealTimers()
    localStorage.clear()
  })

  it('初めは閉じていて、見出しと中身を出す。公開日が無ければ「新機能」は出さない', async () => {
    const c = await mount()
    expect(c.find('details').attributes('open')).toBeUndefined()
    expect(c.find('summary').text().replace(/\s+/g, ' ')).toBe('Tips使い方')
    expect(c.find('details > div').text()).toBe('押します')
  })

  it('★ 「新機能」は公開日から 7 日で消える (日本時間の日付で)', async () => {
    expect(await isNew('2026-12-22')).toBe(true)
    vi.setSystemTime(new Date('2026-12-28T14:59:59Z'))
    expect(await isNew('2026-12-22')).toBe(true)
    vi.setSystemTime(new Date('2026-12-28T15:00:00Z'))
    expect(await isNew('2026-12-22')).toBe(false)
  })

  it('★ 「×」で消すと開き直しても出ない。説明は開かず、ほかの Tips と次の公開日の印は残る', async () => {
    const c = await mount('2026-12-22')
    const click = new MouseEvent('click', { bubbles: true, cancelable: true })
    c.find('[data-testid="tips-new-hide"]').element.dispatchEvent(click)
    await c.vm.$nextTick()
    expect(click.defaultPrevented).toBe(true)
    expect(c.find('[data-testid="tips-new"]').exists()).toBe(false)
    expect(await isNew('2026-12-22')).toBe(false)
    expect(await isNew('2026-12-22', '別の使い方')).toBe(true)
    expect(await isNew('2026-12-23')).toBe(true)
  })
})
