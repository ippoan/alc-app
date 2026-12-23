// 端末の設定「携帯をかざして点呼」(Refs ippoan/alc-app#1250)
import { afterEach, beforeEach, expect, it } from 'vitest'
import { nextTick, ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import PhoneNfcSetting from '~/components/PhoneNfcSetting.vue'
import { loadPhoneNfcEnabled } from '~/utils/phone-nfc'

const isConnected = ref(false)
const deviceInfo = ref<{ caps?: string[] } | null>(null)
mockNuxtImport('useVeinSerial', () => () => ({ isConnected, deviceInfo }))
let w: Awaited<ReturnType<typeof mountSuspended>>
beforeEach(async () => {
  localStorage.clear()
  isConnected.value = false
  deviceInfo.value = null
  w = await mountSuspended(PhoneNfcSetting)
})
afterEach(() => { w.unmount() })

it('★ 既定はオフ。拡張が無くてもオンにでき、読み取り機の様子と再起動の直後の注意を出す', async () => {
  const box = w.find('[data-testid="phone-nfc-enabled"]')
  const state = () => w.find('[data-testid="phone-nfc-state"]')
  expect((box.element as HTMLInputElement).checked).toBe(false)
  expect(state().exists()).toBe(false)
  await box.setValue(true)
  expect(loadPhoneNfcEnabled()).toBe(true)
  expect(state().text()).toContain('つながっていません')
  expect(w.text()).toContain('一度ロックを解除してからかざしてください')
  isConnected.value = true
  deviceInfo.value = { caps: ['CANCEL'] }
  await nextTick()
  expect(state().text()).toContain('対応していません')
  deviceInfo.value = { caps: ['HCE'] }
  await nextTick()
  expect(state().text()).toContain('使えます')
  await box.setValue(false)
  expect(loadPhoneNfcEnabled()).toBe(false)
  expect(state().exists()).toBe(false)
})
