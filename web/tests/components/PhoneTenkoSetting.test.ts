// 点呼端末の「携帯で点呼」の設定 (Refs ippoan/alc-app#1237)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import PhoneTenkoSetting from '~/components/PhoneTenkoSetting.vue'
import { loadPhoneTenkoSettings, savePhoneTenkoSettings } from '~/utils/phone-tenko'

const m = vi.hoisted(() => ({ status: vi.fn() }))
vi.mock('~/utils/phone-tenko', async o => ({ ...(await o() as object), fetchPhoneTenkoStatus: m.status }))
const fit = { running: ref(false), rounds: ref(0), error: ref<string | null>(null), usedName: ref<string | null>(null), message: ref<string | null>(null), start: vi.fn(), stop: vi.fn(), onFit: (_: number) => {} }
mockNuxtImport('usePhoneTenkoFit', () => (onFit: (n: number) => void) => Object.assign(fit, { onFit }))

const id = (name: string) => `[data-testid="phone-tenko-${name}"]`
let w: Awaited<ReturnType<typeof mountSuspended>>
const mount = async () => {
  w = await mountSuspended(PhoneTenkoSetting)
  await flushPromises()
}
const toggle = async (on: boolean) => {
  await w.find(id('enabled')).setValue(on)
  await flushPromises()
}
beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
  fit.running.value = false
  fit.error.value = fit.usedName.value = fit.message.value = null
  m.status.mockResolvedValue({ usable: true, message: null })
})
afterEach(() => { w.unmount() })

describe('PhoneTenkoSetting', () => {
  it('★ 既定はオフで、開いただけでは拡張に聞かない', async () => {
    await mount()
    expect(m.status).not.toHaveBeenCalled()
    expect(w.find(id('fit')).exists()).toBe(false)
  })

  it('★ オンにしても、合わせるまでは使えない。合わせたら基準を保存する', async () => {
    await mount()
    await toggle(true)
    expect(loadPhoneTenkoSettings()).toEqual({ enabled: true, deskMin: null })
    expect(w.find(id('state')).text()).toContain('まだ使えません')
    await w.find(id('fit')).trigger('click')
    expect(fit.start).toHaveBeenCalledTimes(1)
    fit.running.value = true
    fit.rounds.value = 2
    fit.message.value = 'Bluetooth がオフです'
    await flushPromises()
    expect(w.find(id('progress')).text()).toContain('(2/4)')
    expect(w.find(id('fit-message')).text()).toBe('Bluetooth がオフです')
    await w.find(id('cancel')).trigger('click')
    expect(fit.stop).toHaveBeenCalledTimes(1)
    fit.running.value = false
    fit.onFit(-55)
    fit.usedName.value = 'テスト太郎'
    await flushPromises()
    expect(loadPhoneTenkoSettings()).toEqual({ enabled: true, deskMin: -55 })
    expect(w.find(id('state')).text()).toContain('基準 -55 dBm')
    expect(w.find(id('fit-done')).text()).toContain('テスト太郎 さんの携帯で')
    await toggle(false)
    expect(fit.stop).toHaveBeenCalledTimes(2)
    expect(loadPhoneTenkoSettings().enabled).toBe(false)
  })

  it('★ 使えない PC では理由を出し、オンにならない', async () => {
    m.status.mockResolvedValue({ usable: false, message: 'Bluetooth がありません' })
    await mount()
    await toggle(true)
    expect(w.find(id('reason')).text()).toBe('Bluetooth がありません')
    expect((w.find(id('enabled')).element as HTMLInputElement).checked).toBe(false)
    expect(loadPhoneTenkoSettings().enabled).toBe(false)
    w.unmount()
    // オンの端末で使えなくなっていたら、開いたときに理由を出し、合わせられない
    savePhoneTenkoSettings({ enabled: true, deskMin: -55 })
    await mount()
    expect(w.find(id('reason')).exists()).toBe(true)
    expect(w.find(id('fit')).exists()).toBe(false)
  })

  it('★ 合わせてあっても、Bluetooth がオフ等の間は「使えます」と言わない', async () => {
    savePhoneTenkoSettings({ enabled: true, deskMin: -55 })
    await mount()
    expect(w.find(id('state')).text()).toContain('使えます。通常点呼の画面で、登録した携帯を机に置くと名前が出ます')
    w.unmount()
    m.status.mockResolvedValue({ usable: true, message: 'Bluetooth がオフです' })
    await mount()
    expect(w.find(id('state')).text()).toContain('いまは使えません')
    expect(w.find(id('reason')).text()).toBe('Bluetooth がオフです')
  })
})
