// 携帯のアプリの「携帯で点呼」の登録の状態と解除 (Refs ippoan/alc-app#1237)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import PhoneTenkoPhone from '~/components/PhoneTenkoPhone.vue'

const state = { registered: true, listening: true, message: null as string | null }
const unregisterPhoneTenko = vi.fn()
const id = (name = '') => `[data-testid="phone-tenko-phone${name}"]`
const reply = async (action: string, ok: boolean, message: string | null = null) => {
  window.dispatchEvent(new CustomEvent('phone-tenko-result', { detail: { action, ok, message } }))
  await nextTick()
}
beforeEach(() => {
  Object.assign(state, { registered: true, listening: true, message: null })
  unregisterPhoneTenko.mockClear()
  ;(window as any).Android = { setPhoneTenkoKey: vi.fn(), unregisterPhoneTenko, getPhoneTenkoState: () => JSON.stringify(state) }
})
afterEach(() => { delete (window as any).Android })

describe('PhoneTenkoPhone', () => {
  it.each([[undefined], [{}]])('★ アプリでない・橋の無い古いアプリでは何も出さない (%j)', async (android) => {
    ;(window as any).Android = android
    const w = await mountSuspended(PhoneTenkoPhone)
    expect(w.find(id()).exists()).toBe(false)
    w.unmount()
  })

  it('★ 1 回確かめてから消す。消せなければ登録は残り、もう一度できる', async () => {
    const w = await mountSuspended(PhoneTenkoPhone)
    expect(w.find(id('-state')).text()).toBe('登録済み・使えます')
    await w.find(id('-remove')).trigger('click')
    await w.find(id('-remove-no')).trigger('click')
    expect(unregisterPhoneTenko).not.toHaveBeenCalled()
    await w.find(id('-remove')).trigger('click')
    await w.find(id('-remove-yes')).trigger('click')
    expect(unregisterPhoneTenko).toHaveBeenCalledTimes(1)
    expect(w.find(id('-remove')).exists()).toBe(false)
    await reply('unregister', false)
    expect(w.find(id('-result')).text()).toContain('あとでもう一度')
    expect(w.find(id('-remove')).exists()).toBe(true)
    state.registered = state.listening = false
    await reply('unregister', true)
    expect(w.find(id('-result')).text()).toBe('この携帯の登録を消しました')
    expect(w.find(id('-state')).text()).toContain('まだ登録していません')
    w.unmount()
  })

  it('★ 登録済みでも使えない理由を出し、設定から戻ったら読み直す', async () => {
    Object.assign(state, { listening: false, message: 'スマホの Bluetooth をオンにしてください' })
    const w = await mountSuspended(PhoneTenkoPhone)
    expect(w.find(id('-state')).text()).toBe('登録済み・いまは使えません')
    expect(w.find(id('-message')).text()).toContain('Bluetooth をオン')
    Object.assign(state, { listening: true, message: null })
    document.dispatchEvent(new Event('visibilitychange'))
    await nextTick()
    expect(w.find(id('-state')).text()).toBe('登録済み・使えます')
    // 登録の返事では状態だけ読み直す
    await reply('register', true)
    expect(w.find(id('-result')).exists()).toBe(false)
    w.unmount()
  })
})
