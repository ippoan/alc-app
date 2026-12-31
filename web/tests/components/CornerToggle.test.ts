// 右下のボタンを畳む・出す。隠す規則 (app.vue の style) は印 `corner-min` と `corner-item` だけを見る
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import CornerToggle from '~/components/CornerToggle.vue'

afterEach(() => localStorage.clear())
const button = (w: Awaited<ReturnType<typeof mountSuspended>>) => w.get('[data-testid=corner-toggle]')
const mount = async () => {
  const w = await mountSuspended(CornerToggle)
  await flushPromises()
  return w
}

describe('CornerToggle', () => {
  it('最初は出ていて、押すと畳み、もう一度で戻る。畳んだ状態は次に開いたときも残る', async () => {
    const w = await mount()
    expect(button(w).text()).toBe('最小化')
    expect(button(w).attributes('aria-expanded')).toBe('true')
    await button(w).trigger('click')
    expect(button(w).text()).toBe('')
    expect(button(w).attributes('aria-label')).toBe('報告・画面共有のボタンを出す')
    w.unmount()

    const again = await mount()
    expect(button(again).attributes('aria-expanded')).toBe('false')
    await button(again).trigger('click')
    expect(button(again).attributes('aria-expanded')).toBe('true')
    again.unmount()
  })

  it('★ 畳んでも、画面を共有中の枠があるボタンは残す', () => {
    const style = /<style>([^]*)<\/style>/.exec(readFileSync('app/app.vue', 'utf8'))![1]!
    const selector = /^(\.corner-min [^{]+) \{\n\s*display: none/m.exec(style)![1]!
    document.body.innerHTML = '<div class="corner-min"><p class="corner-item" id="a"></p><p class="corner-item" id="b"><i class="corner-keep"></i></p><p id="c"></p></div>'
    expect([...document.querySelectorAll(selector)].map(e => e.id)).toEqual(['a'])
    document.body.innerHTML = ''
  })
})
