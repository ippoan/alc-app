// 開発用の端末の「指静脈の確認」タブ (Refs ippoan/alc-app#436)。手順と判定は useVeinTest のテストで見るので、
// ここは「機体を使用中」の申告の配線だけを見る (Refs ippoan/alc-app#813)
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import VeinTestPanel from '~/components/VeinTestPanel.vue'
import { resetReloadContext, useKioskScreen } from '~/composables/useKioskScreen'

const vein = vi.hoisted(() => ({
  isSupported: true,
  isConnected: null as unknown as { value: boolean },
  connect: vi.fn(async () => true),
  request: vi.fn(),
}))
mockNuxtImport('useVeinSerial', () => () => vein)

describe('VeinTestPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetReloadContext()
    vein.isConnected = ref(true)
  })

  it('★ 照合・登録の間だけ「機体を使用中」と申告し、タブを離れたら取り下げる (指静脈端末の更新をその間は始めない)', async () => {
    const { isDeviceBusy } = useKioskScreen()
    let reply: (line: string) => void = () => {}
    vein.request.mockImplementation(() => new Promise((resolve) => { reply = resolve }))
    const w = await mountSuspended(VeinTestPanel)
    expect(vein.connect).toHaveBeenCalled()
    expect(isDeviceBusy.value).toBe(false)

    await w.find('[data-testid="vein-test-verify"]').trigger('click')
    await flushPromises()
    expect(isDeviceBusy.value).toBe(true)

    w.unmount()
    expect(isDeviceBusy.value).toBe(false)
    reply('VEIN FINGER 0')
    await flushPromises()
  })
})
