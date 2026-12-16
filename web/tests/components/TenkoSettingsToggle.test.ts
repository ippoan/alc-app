import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import TenkoSettingsToggle from '~/components/TenkoSettingsToggle.vue'

// 点呼の企業設定を設定マーク (⚙) で開閉する部品。中身は TenkoSettingsPanel.test.ts (Refs yhonda-ohishi-alc/alc-app#676)
describe('TenkoSettingsToggle — 設定マークで点呼の企業設定を開閉する', () => {
  const stubs = { TenkoSettingsPanel: { name: 'TenkoSettingsPanel', template: '<div data-testid="tenko-settings-panel" />' } }

  it('★ 最初は閉じていて、歯車を押すと開き、もう一度押すと閉じる', async () => {
    const wrapper = await mountSuspended(TenkoSettingsToggle, { global: { stubs } })
    const toggle = wrapper.find('[data-testid="tenko-settings-toggle"]')
    expect(toggle.attributes('aria-label')).toBe('点呼の設定')
    expect(toggle.attributes('aria-expanded')).toBe('false')
    expect(wrapper.find('[data-testid="tenko-settings-panel"]').exists()).toBe(false)

    await toggle.trigger('click')
    expect(toggle.attributes('aria-expanded')).toBe('true')
    expect(wrapper.find('[data-testid="tenko-settings-panel"]').exists()).toBe(true)

    await toggle.trigger('click')
    expect(toggle.attributes('aria-expanded')).toBe('false')
    expect(wrapper.find('[data-testid="tenko-settings-panel"]').exists()).toBe(false)
    wrapper.unmount()
  })
})
