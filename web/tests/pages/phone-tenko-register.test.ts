import { expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import Page from '~/pages/phone-tenko-register.vue'

it('★ アプリで読むように案内するだけで、コードをどこにも送らない (1 回しか使えないため)', async () => {
  const fetchSpy = vi.spyOn(globalThis, 'fetch')
  const setPhoneTenkoKey = vi.fn()
  ;(window as any).Android = { setPhoneTenkoKey }
  const w = await mountSuspended(Page, { route: '/phone-tenko-register?c=CODE' })
  expect(w.text()).toContain('「QR を読む」で、この QR をもう一度読んでください')
  expect(fetchSpy.mock.calls.filter(c => String(c[0]).includes('employee-phones'))).toEqual([])
  expect(setPhoneTenkoKey).not.toHaveBeenCalled()
  w.unmount()
  delete (window as any).Android
  fetchSpy.mockRestore()
})

it('★ 開いたら URL からコードを落とす (履歴の状態は変えない)', async () => {
  window.history.replaceState({ kept: 1 }, '', '/phone-tenko-register?c=CODE')
  const w = await mountSuspended(Page, { route: false })
  expect(window.location.pathname + window.location.search).toBe('/phone-tenko-register')
  expect(window.history.state).toEqual({ kept: 1 })
  w.unmount()
  window.history.replaceState({}, '', '/')
})
