import { describe, expect, it } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import TipsBox from '~/components/TipsBox.vue'

describe('TipsBox', () => {
  it('初めは閉じていて、見出しと中身を出す', async () => {
    const c = await mountSuspended(TipsBox, { props: { title: '使い方' }, slots: { default: () => '押します' } })
    expect(c.find('details').attributes('open')).toBeUndefined()
    expect(c.find('summary').text().replace(/\s+/g, ' ')).toBe('Tips使い方')
    expect(c.find('details > div').text()).toBe('押します')
  })
})
