import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import AuthLogPhoto from '~/components/AuthLogPhoto.vue'

/** 認証の履歴の 1 行の写真 (Refs yhonda-ohishi-alc/alc-app#676)。行が見えたときだけ鍵付きで取る */

const api = vi.hoisted(() => ({ fetchAuthLogPhoto: vi.fn() }))
vi.mock('~/utils/api', () => api)

/** 見えたかを手で知らせる IntersectionObserver */
let observers: Array<{ cb: IntersectionObserverCallback, disconnect: ReturnType<typeof vi.fn>, observed: Element[] }> = []
class FakeObserver {
  disconnect = vi.fn()
  observed: Element[] = []
  constructor(public cb: IntersectionObserverCallback) {
    observers.push(this)
  }

  observe(el: Element) {
    this.observed.push(el)
  }
}

const revoke = vi.fn()

beforeEach(() => {
  observers = []
  api.fetchAuthLogPhoto.mockReset().mockResolvedValue('blob:x')
  vi.stubGlobal('IntersectionObserver', FakeObserver)
  revoke.mockReset()
  URL.revokeObjectURL = revoke
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const props = { method: 'vein' as const, id: 'v-1', scope: 'manager-device' as const }

describe('AuthLogPhoto', () => {
  it('★ 見えるまで取らない。見えたら 1 回だけ取り、押すと open で URL を渡す。外れたら revoke', async () => {
    const wrapper = await mountSuspended(AuthLogPhoto, { props })
    await flushPromises()
    expect(api.fetchAuthLogPhoto).not.toHaveBeenCalled()
    expect(observers).toHaveLength(1)
    const o = observers[0]!
    expect(o.observed).toEqual([wrapper.element])
    o.cb([{ isIntersecting: false } as IntersectionObserverEntry], o as unknown as IntersectionObserver)
    await flushPromises()
    expect(api.fetchAuthLogPhoto).not.toHaveBeenCalled()
    o.cb([{ isIntersecting: true } as IntersectionObserverEntry], o as unknown as IntersectionObserver)
    await flushPromises()
    expect(o.disconnect).toHaveBeenCalled()
    expect(api.fetchAuthLogPhoto).toHaveBeenCalledWith('vein', 'v-1', 'manager-device')
    const img = wrapper.find('[data-testid="val-photo"] img')
    expect(img.attributes('src')).toBe('blob:x')
    await wrapper.find('[data-testid="val-photo"]').trigger('click')
    expect(wrapper.emitted('open')).toEqual([['blob:x']])
    wrapper.unmount()
    expect(revoke).toHaveBeenCalledWith('blob:x')
  })

  it('取れなければ (null) 何も出さず、外れても revoke しない', async () => {
    api.fetchAuthLogPhoto.mockResolvedValueOnce(null)
    const wrapper = await mountSuspended(AuthLogPhoto, { props })
    const o = observers[0]!
    o.cb([{ isIntersecting: true } as IntersectionObserverEntry], o as unknown as IntersectionObserver)
    await flushPromises()
    expect(wrapper.find('[data-testid="val-photo"]').exists()).toBe(false)
    wrapper.unmount()
    expect(revoke).not.toHaveBeenCalled()
  })

  it('取っている間に外れたら、届いた URL をすぐ revoke する (null なら何もしない)', async () => {
    let resolve!: (v: string | null) => void
    api.fetchAuthLogPhoto.mockReturnValueOnce(new Promise(r => { resolve = r }))
    const wrapper = await mountSuspended(AuthLogPhoto, { props })
    const o = observers[0]!
    o.cb([{ isIntersecting: true } as IntersectionObserverEntry], o as unknown as IntersectionObserver)
    wrapper.unmount()
    resolve('blob:late')
    await flushPromises()
    expect(revoke).toHaveBeenCalledWith('blob:late')

    api.fetchAuthLogPhoto.mockResolvedValueOnce(null)
    const again = await mountSuspended(AuthLogPhoto, { props })
    const o2 = observers[1]!
    o2.cb([{ isIntersecting: true } as IntersectionObserverEntry], o2 as unknown as IntersectionObserver)
    again.unmount()
    await flushPromises()
    expect(revoke).toHaveBeenCalledTimes(1)
  })

  it('見えたかを測れないブラウザはすぐ取る', async () => {
    vi.stubGlobal('IntersectionObserver', undefined)
    const wrapper = await mountSuspended(AuthLogPhoto, { props: { ...props, method: 'face' } })
    await flushPromises()
    expect(api.fetchAuthLogPhoto).toHaveBeenCalledWith('face', 'v-1', 'manager-device')
    expect(wrapper.find('[data-testid="val-photo"]').exists()).toBe(true)
  })
})
