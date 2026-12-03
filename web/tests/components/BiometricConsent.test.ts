import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import BiometricConsent from '~/components/BiometricConsent.vue'
import { BIOMETRIC_CONSENT_ITEMS, BIOMETRIC_CONSENT_PURPOSE, BIOMETRIC_CONSENT_TITLE, BIOMETRIC_CONSENT_VERSION } from '~/utils/biometric-consent'

describe('BiometricConsent', () => {
  it('氏名・題・取得する情報・目的を出し、同意する / 同意しないを返す', async () => {
    const wrapper = await mountSuspended(BiometricConsent, { props: { name: 'テスト太郎' } })
    const text = wrapper.text()
    expect(text).toContain('テスト太郎さん')
    expect(text).toContain(BIOMETRIC_CONSENT_TITLE)
    for (const item of BIOMETRIC_CONSENT_ITEMS) expect(text).toContain(item)
    expect(text).toContain(BIOMETRIC_CONSENT_PURPOSE)
    await wrapper.find('[data-testid="biometric-consent-agree"]').trigger('click')
    await wrapper.find('[data-testid="biometric-consent-decline"]').trigger('click')
    expect(wrapper.emitted('agree')).toHaveLength(1)
    expect(wrapper.emitted('decline')).toHaveLength(1)
  })

  it('版はサーバーの上限 (32 文字) に収まる', () => {
    expect(BIOMETRIC_CONSENT_VERSION.length).toBeGreaterThan(0)
    expect(BIOMETRIC_CONSENT_VERSION.length).toBeLessThanOrEqual(32)
  })
})
