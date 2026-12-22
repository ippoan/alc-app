import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import BtDeskPanel from '~/components/BtDeskPanel.vue'

const fit = { running: ref(false), rounds: ref(0), error: ref<string | null>(null), start: vi.fn(), stop: vi.fn(), address: () => '', onFit: (_: number) => {} }
mockNuxtImport('useBtDeskFit', () => (address: () => string, onFit: (n: number) => void) => {
  Object.assign(fit, { address, onFit })
  return fit
})
const id = (name: string) => `[data-testid="bt-desk-${name}"]`
const mount = (deskMin: number | null) => mountSuspended(BtDeskPanel, { props: { address: 'phone', deskMin } })

beforeEach(() => {
  vi.clearAllMocks()
  fit.running.value = false
  fit.error.value = null
})

describe('BtDeskPanel', () => {
  it('★ 合わせていなければ、合わせると机の上に限れると書く。測っている間は進み具合を出し、やめられる', async () => {
    const w = await mount(null)
    expect(fit.address()).toBe('phone')
    expect(w.find(id('state')).text()).toContain('合わせると、携帯が机の上にあるときだけ入れるようになります')
    expect(w.find(id('form')).exists()).toBe(false)
    await w.find(id('fit')).trigger('click')
    expect(fit.start).toHaveBeenCalledTimes(1)
    fit.running.value = true
    fit.rounds.value = 2
    fit.error.value = 'だめでした'
    await w.vm.$nextTick()
    expect(w.find(id('progress')).text()).toContain('(2/4)')
    expect(w.find(id('error')).text()).toBe('だめでした')
    await w.find(id('cancel')).trigger('click')
    expect(fit.stop).toHaveBeenCalledTimes(1)
    fit.onFit(-55)
    await w.setProps({ deskMin: -55 })
    expect(w.emitted('save')).toEqual([[-55]])
    expect(w.find(id('saved')).text()).toContain('-55 dBm')
    expect((w.find(id('value')).element as HTMLInputElement).value).toBe('-55')
    w.unmount()
  })

  it('★ 基準を手で直せる (範囲の中だけ)。「机の上に限る」をやめられる', async () => {
    const w = await mount(-55)
    expect(w.find(id('state')).text()).toContain('机から離したまま PC を 5 分操作しないとログアウト')
    await w.find(id('value')).setValue('5')
    await w.find(id('form')).trigger('submit')
    expect(w.find(id('value-error')).text()).toContain('-100〜0')
    expect(w.emitted('save')).toBeUndefined()
    await w.find(id('value')).setValue('-60')
    await w.find(id('form')).trigger('submit')
    expect(w.find(id('value-error')).exists()).toBe(false)
    expect(w.find(id('saved')).text()).toBe('保存しました')
    await w.find(id('off')).trigger('click')
    expect(w.emitted('save')).toEqual([[-60], [null]])
    expect(w.find(id('saved')).exists()).toBe(false)
    w.unmount()
  })
})
