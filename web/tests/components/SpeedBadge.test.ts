import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import SpeedBadge from '~/components/SpeedBadge.vue'

describe('SpeedBadge', () => {
  it.each([
    [0, '0', 'gray'], [0.4, '0', 'gray'], [0.5, '1', 'green'], [60.4, '60', 'green'],
    [60.5, '61', 'yellow'], [90.4, '90', 'yellow'], [90.5, '91', 'red'],
  ])('★ %s → %s km/h は %s (四捨五入した後の値で分ける)', async (speed, text, color) => {
    const badge = (await mountSuspended(SpeedBadge, { props: { speed } })).find('[data-testid="speed-badge"]')
    expect(badge.text()).toBe(`${text} km/h`)
    expect(badge.classes().filter(c => c.startsWith('bg-'))).toEqual([`bg-${color}-200`])
  })

  it('速度の無い記録では出さない', async () => {
    expect((await mountSuspended(SpeedBadge, { props: { speed: null } })).find('[data-testid="speed-badge"]').exists()).toBe(false)
  })
})
