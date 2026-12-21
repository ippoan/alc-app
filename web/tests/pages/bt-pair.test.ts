import { describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import BtPair from '~/pages/bt-pair.vue'

describe('pages/bt-pair', () => {
  it('★ アプリで読むように案内するだけで、ペアリングを始めない', async () => {
    const pairBluetooth = vi.fn()
    ;(window as any).Android = { pairBluetooth }
    const w = await mountSuspended(BtPair, { route: '/bt-pair?a=AA:BB:CC:00:11:22&n=PC' })
    expect(w.text()).toBe('alc のアプリ (AlcoholChecker) の QR 読み取りで読んでください')
    expect(pairBluetooth).not.toHaveBeenCalled()
    w.unmount()
    delete (window as any).Android
  })
})
