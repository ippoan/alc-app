// 旧アルコール検知機の PC が在ることを知らせる (Refs ippoan/alc-app#1114)
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { saveLegacyAlcDirs } from '~/utils/legacy-alc-source'
import { LEGACY_ALC_TOLD_KEY, REPORT_INTERVAL_MS, RETRY_MS, useLegacyAlcSourceReport } from '~/composables/useLegacyAlcSourceReport'

const reportLegacyAlcSource = vi.hoisted(() => vi.fn())
vi.mock('~/utils/api', () => ({ reportLegacyAlcSource }))
vi.mock('~/utils/alc-cam-extension', () => ({ askExtension: async () => ({ kind: 'absent' }), knownExtensionVersion: () => null }))

const DIR = 'X:\\sample'
const sent = () => reportLegacyAlcSource.mock.calls.map(c => c[0])
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
const told = () => localStorage.getItem(LEGACY_ALC_TOLD_KEY)
let unmount: () => void

async function start(connected = true) {
  const isConnected = ref(connected)
  const w = await mountSuspended({ setup() { useLegacyAlcSourceReport(isConnected); return () => null } })
  unmount = () => w.unmount()
  await tick()
  return isConnected
}

beforeEach(async () => {
  localStorage.clear()
  await saveLegacyAlcDirs(['', ''])
  reportLegacyAlcSource.mockReset().mockResolvedValue(undefined)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.useFakeTimers()
})
afterEach(() => {
  unmount()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('useLegacyAlcSourceReport', () => {
  it('★ フォルダの無い PC は何も知らせない', async () => {
    const isConnected = await start()
    isConnected.value = false
    await tick()
    isConnected.value = true
    await tick()
    expect(sent()).toEqual([])
  })

  it('★ 設定済みの PC はつながったら知らせる。つながり直しでは 1 日 1 回まで', async () => {
    await saveLegacyAlcDirs([DIR, ''])
    const isConnected = await start(false)
    expect(sent()).toEqual([])
    const reconnect = async () => {
      isConnected.value = false
      await tick()
      isConnected.value = true
      await tick()
    }
    await reconnect()
    expect(sent()).toEqual([true])
    expect(told()).toBe('1')
    await reconnect()
    expect(sent()).toEqual([true])
    await tick(REPORT_INTERVAL_MS)
    await reconnect()
    expect(sent()).toEqual([true, true])
  })

  it('★ 保存するたびに知らせ、両方空にしたら「やめた」を 1 回だけ知らせる', async () => {
    const isConnected = await start()
    await saveLegacyAlcDirs([DIR, ''])
    await tick()
    await saveLegacyAlcDirs([DIR, 'Y:\\other'])
    await tick()
    expect(sent()).toEqual([true, true])
    await saveLegacyAlcDirs(['', ''])
    await tick()
    expect(sent()).toEqual([true, true, false])
    expect(told()).toBeNull()
    isConnected.value = false
    await tick()
    isConnected.value = true
    await tick()
    expect(sent()).toHaveLength(3)
  })

  it('★ 失敗したら 1 分後に試し直す。画面を離れたらやめる', async () => {
    await saveLegacyAlcDirs([DIR, ''])
    reportLegacyAlcSource.mockRejectedValue(new Error('net'))
    await start()
    expect(told()).toBeNull()
    await tick(RETRY_MS)
    expect(sent()).toEqual([true, true])
    unmount()
    await tick(RETRY_MS * 3)
    expect(sent()).toHaveLength(2)
  })

  it('★ 「やめた」を送れなければ覚えを残し、次に開いたときに知らせる', async () => {
    await saveLegacyAlcDirs([DIR, ''])
    await start()
    reportLegacyAlcSource.mockRejectedValue(new Error('net'))
    await saveLegacyAlcDirs(['', ''])
    await tick()
    expect(told()).toBe('1')
    unmount()
    reportLegacyAlcSource.mockReset().mockResolvedValue(undefined)
    await start()
    expect(sent()).toEqual([false])
    expect(told()).toBeNull()
  })

  it('★ 送っている間に設定が変わったら、終わってから今の設定で送り直す (順番が入れ替わらない)', async () => {
    let done!: () => void
    reportLegacyAlcSource.mockReturnValueOnce(new Promise<void>((r) => { done = r }))
    await start()
    await saveLegacyAlcDirs([DIR, ''])
    await tick()
    await saveLegacyAlcDirs(['', ''])
    await tick()
    expect(sent()).toEqual([true])
    done()
    await tick()
    expect(sent()).toEqual([true, false])
    expect(told()).toBeNull()
  })
})
