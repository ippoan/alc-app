import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import PhoneCallNth from '~/components/PhoneCallNth.vue'

describe('PhoneCallNth', () => {
  it.each([
    [{ n: 1, latest: false }, '1', ['bg-violet-200', 'text-violet-900'], 'この日 1 回目の着信'],
    [{ n: 2, latest: false }, '2', ['bg-pink-300', 'text-pink-900'], 'この日 2 回目の着信'],
    [{ n: 3, latest: false }, '3', ['bg-amber-800', 'text-white'], 'この日 3 回目の着信'],
    [{ n: 4, latest: false }, '4', ['bg-amber-800', 'text-white'], 'この日 4 回目の着信'],
    [{ n: 2, latest: true }, '新', ['bg-gray-800', 'text-white'], 'この日 2 回目 (一番新しい着信)'],
  ])('★ %o → %s', async (nth, text, color, title) => {
    const mark = (await mountSuspended(PhoneCallNth, { props: { nth } })).find('[data-testid="phone-history-nth"]')
    expect(mark.text()).toBe(text)
    expect(mark.classes()).toEqual(['min-w-[calc(1em+0.25rem)]', 'rounded', 'px-0.5', 'text-center', 'text-xs', ...color])
    expect(mark.attributes('title')).toBe(title)
  })

  it('数えられない着信では出さない', async () => {
    expect((await mountSuspended(PhoneCallNth, { props: { nth: undefined } })).find('[data-testid="phone-history-nth"]').exists()).toBe(false)
  })
})
