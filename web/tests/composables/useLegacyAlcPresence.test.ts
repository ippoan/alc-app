// このテナントに旧アルコール検知機の PC が在るか (Refs ippoan/alc-app#1114)
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { clearLegacyAlcPresence, LEGACY_ALC_PRESENT_KEY, useLegacyAlcPresence } from '~/composables/useLegacyAlcPresence'

const getLegacyAlcSource = vi.hoisted(() => vi.fn())
vi.mock('~/utils/api', () => ({ getLegacyAlcSource }))
const recovered = ref(0)
mockNuxtImport('useManagerDeviceToken', () => () => ({ managerJwtRecoveredCount: recovered }))

async function open() {
  let present!: Readonly<{ value: boolean }>
  const w = await mountSuspended({ setup() { present = useLegacyAlcPresence(); return () => null } })
  return { w, present }
}

beforeEach(() => {
  localStorage.clear()
  getLegacyAlcSource.mockReset()
})

describe('useLegacyAlcPresence', () => {
  it('★ 取れるまでは無い。取れたらその結果にし、この PC に覚える', async () => {
    localStorage.setItem(LEGACY_ALC_PRESENT_KEY, '1')
    let answer!: (v: unknown) => void
    getLegacyAlcSource.mockReturnValue(new Promise((r) => { answer = r }))
    const { w, present } = await open()
    expect(present.value).toBe(false)
    answer({ present: true })
    await flushPromises()
    expect(present.value).toBe(true)
    w.unmount()
    getLegacyAlcSource.mockResolvedValue({ present: false })
    const again = await open()
    await flushPromises()
    expect(again.present.value).toBe(false)
    expect(localStorage.getItem(LEGACY_ALC_PRESENT_KEY)).toBe('0')
    again.w.unmount()
  })

  it.each([['1', true], ['0', false], [null, false]])('★ 取れなければ前に分かった結果 (%s) を使う → %s。覚えは変えない', async (kept, expected) => {
    if (kept !== null) localStorage.setItem(LEGACY_ALC_PRESENT_KEY, kept)
    getLegacyAlcSource.mockRejectedValue(new Error('net'))
    const { w, present } = await open()
    await flushPromises()
    expect(present.value).toBe(expected)
    expect(localStorage.getItem(LEGACY_ALC_PRESENT_KEY)).toBe(kept)
    w.unmount()
  })

  it('席の鍵が後から取れたら聞き直す。覚えは消せる', async () => {
    getLegacyAlcSource.mockRejectedValueOnce(new Error('no key')).mockResolvedValue({ present: true })
    const { w, present } = await open()
    await flushPromises()
    expect(present.value).toBe(false)
    recovered.value += 1
    await flushPromises()
    expect(present.value).toBe(true)
    w.unmount()
    clearLegacyAlcPresence()
    expect(localStorage.getItem(LEGACY_ALC_PRESENT_KEY)).toBeNull()
  })
})
