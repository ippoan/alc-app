import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import FaceAuth from '~/components/FaceAuth.vue'

/**
 * 顔認証の画面の「× 中止」(Refs ippoan/alc-app#975)。カメラ・モデルは差し替え、押すと検出とカメラを止めて
 * cancel を出すこと、済んだ後は出さないことだけを見る。
 */

const cam = vi.hoisted(() => ({ start: vi.fn(), stop: vi.fn() }))
const det = vi.hoisted(() => ({ load: vi.fn(), detect: vi.fn(), terminateAll: vi.fn(), refreshEmbedding: vi.fn() }))

mockNuxtImport('useCamera', () => () => ({
  videoRef: ref(null),
  start: cam.start,
  stop: cam.stop,
  isActive: ref(true),
  takeSnapshotAsync: vi.fn(async () => null),
  permissionDenied: ref(false),
}))
mockNuxtImport('useFaceDetection', () => () => ({
  isReady: ref(false),
  isLoading: ref(false),
  error: ref(null),
  load: det.load,
  detect: det.detect,
  latestEmbedding: ref(null),
  terminateAll: det.terminateAll,
  refreshEmbedding: det.refreshEmbedding,
  NORM_SIZE: 256,
}))
mockNuxtImport('useFaceAuth', () => () => ({ verify: vi.fn(), register: vi.fn() }))
mockNuxtImport('useFingerprint', () => () => ({ deviceModel: ref('') }))

async function mountFaceAuth() {
  const wrapper = await mountSuspended(FaceAuth, { props: { employeeId: 'emp-face-1', mode: 'verify' as const, demoMode: true } })
  await flushPromises()
  return wrapper
}

describe('FaceAuth の「× 中止」', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    cam.start.mockResolvedValue(undefined)
  })

  it('★ 押すと検出とカメラを止めて cancel を出す', async () => {
    const wrapper = await mountFaceAuth()
    const button = wrapper.find('[data-testid="face-auth-cancel"]')
    expect(button.text()).toBe('× 中止')
    await button.trigger('click')
    expect(cam.stop).toHaveBeenCalled()
    expect(det.terminateAll).toHaveBeenCalled()
    expect(wrapper.emitted('cancel')).toEqual([[]])
    wrapper.unmount()
  })

  it('カメラが起きなかったときも中止できる', async () => {
    cam.start.mockRejectedValue(new Error('カメラが無い'))
    const wrapper = await mountFaceAuth()
    expect(wrapper.text()).toContain('カメラが無い')
    await wrapper.find('[data-testid="face-auth-cancel"]').trigger('click')
    expect(wrapper.emitted('cancel')).toEqual([[]])
    wrapper.unmount()
  })
})
