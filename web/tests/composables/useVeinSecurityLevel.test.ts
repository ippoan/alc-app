import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'
import type { EffectScope } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { parseVeinSecuritySetting, readVeinSecuritySetting, veinAuthLevel, veinEnrollLevel } from '~/utils/vein-security-level'

// 指静脈モジュールの照合の厳しさを端末設定に合わせる (Refs ippoan/alc-app-s3#352)
const connected = ref(false)
const security = vi.fn(async (level?: number) => level ?? 1)
mockNuxtImport('useVeinSerial', () => () => ({ isConnected: connected, security }))

const KEY = 'alc-vein-security-level'

describe('parseVeinSecuritySetting', () => {
  it('0〜2 は数、keep / enroll2 はそのまま、それ以外は既定の enroll2', () => {
    expect(parseVeinSecuritySetting('0')).toBe(0)
    expect(parseVeinSecuritySetting('2')).toBe(2)
    expect(parseVeinSecuritySetting('keep')).toBe('keep')
    expect(parseVeinSecuritySetting('enroll2')).toBe('enroll2')
    for (const v of ['3', '', null, undefined, '01']) expect(parseVeinSecuritySetting(v)).toBe('enroll2')
  })

  it('localStorage が使えなければ既定の enroll2', () => {
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    expect(readVeinSecuritySetting()).toBe('enroll2')
    get.mockRestore()
  })

  it('★ 認証のときの値と、登録の間だけの値 (Refs ippoan/alc-app#745)', () => {
    expect(veinAuthLevel('enroll2')).toBe(1)
    expect(veinAuthLevel('keep')).toBeNull()
    expect(veinAuthLevel(0)).toBe(0)
    expect(veinEnrollLevel('enroll2')).toBe(2)
    for (const v of ['keep', 0, 1, 2] as const) expect(veinEnrollLevel(v)).toBeNull()
  })
})

describe('useVeinSecurityLevel', () => {
  let useVeinSecurityLevel: typeof import('~/composables/useVeinSecurityLevel').useVeinSecurityLevel
  // start() の watch は試験ごとに片付ける (前の試験の watch が connected の変化で動かないように)
  let scope: EffectScope
  const start = (s: ReturnType<typeof useVeinSecurityLevel>) => scope.run(() => s.start())
  afterEach(() => scope.stop())
  beforeEach(async () => {
    scope = effectScope()
    localStorage.clear()
    connected.value = false
    security.mockReset()
    security.mockImplementation(async (level?: number) => level ?? 1)
    vi.resetModules()
    useVeinSecurityLevel = (await import('~/composables/useVeinSecurityLevel')).useVeinSecurityLevel
  })

  it('★ 未設定は enroll2: つながったら 1 に合わせる (モジュールが 2 なら 1 を書く)', async () => {
    security.mockImplementation(async (level?: number) => level ?? 2)
    const s = useVeinSecurityLevel()
    start(s)
    expect(s.setting.value).toBe('enroll2')
    connected.value = true
    await nextTick()
    await vi.waitFor(() => expect(s.moduleLevel.value).toBe(1))
    expect(security.mock.calls).toEqual([[], [1]])
  })

  it('keep: つながったら読むだけで書かない', async () => {
    localStorage.setItem(KEY, 'keep')
    const s = useVeinSecurityLevel()
    start(s)
    expect(s.setting.value).toBe('keep')
    connected.value = true
    await nextTick()
    await vi.waitFor(() => expect(s.moduleLevel.value).toBe(1))
    expect(security).toHaveBeenCalledTimes(1)
    expect(security).toHaveBeenCalledWith()
    connected.value = false
    await nextTick()
    expect(s.moduleLevel.value).toBeNull()
  })

  it('★ 設定が 0 なら、つながったときモジュールが 1 なら 0 を書く。同じなら書かない', async () => {
    localStorage.setItem(KEY, '0')
    const s = useVeinSecurityLevel()
    start(s)
    connected.value = true
    await nextTick()
    await vi.waitFor(() => expect(s.moduleLevel.value).toBe(0))
    expect(security.mock.calls).toEqual([[], [0]])
    security.mockClear()
    security.mockImplementation(async () => 0)
    expect(await s.apply()).toBe(0)
    expect(security.mock.calls).toEqual([[]])
  })

  it('設定を変えると保存し、つながっていればその場で書く。つながっていなければ送らない', async () => {
    const s = useVeinSecurityLevel()
    s.setSetting(2)
    expect(localStorage.getItem(KEY)).toBe('2')
    expect(security).not.toHaveBeenCalled()
    connected.value = true
    s.setSetting(0)
    await vi.waitFor(() => expect(s.moduleLevel.value).toBe(0))
    expect(security.mock.calls).toEqual([[], [0]])
  })

  it('古いファーム・失敗は null で黙って続ける', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    security.mockRejectedValue(new Error('VEIN: CAPTURE|SAY が必要です'))
    connected.value = true
    expect(await useVeinSecurityLevel().apply()).toBeNull()
  })

  describe('★ 登録の間だけ厳しくする (duringEnroll、Refs ippoan/alc-app#745)', () => {
    it('enroll2 でつながっていれば、2 を書いてから登録し、終わったら 1 に戻す', async () => {
      connected.value = true
      const s = useVeinSecurityLevel()
      const order: string[] = []
      security.mockImplementation(async (level?: number) => { order.push(`security ${level ?? 'read'}`); return level ?? 2 })
      expect(await s.duringEnroll(async () => { order.push('run'); return 'ok' })).toBe('ok')
      expect(order).toEqual(['security 2', 'run', 'security read', 'security 1'])
      expect(s.moduleLevel.value).toBe(1)
    })

    it('登録が失敗しても 1 に戻し、失敗はそのまま投げる', async () => {
      connected.value = true
      security.mockImplementation(async (level?: number) => level ?? 2)
      const s = useVeinSecurityLevel()
      await expect(s.duringEnroll(async () => { throw new Error('RC=0A') })).rejects.toThrow('RC=0A')
      expect(security.mock.calls).toEqual([[2], [], [1]])
    })

    it('2 を書けない (古いファーム) ときは今の値のまま登録する', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      connected.value = true
      security.mockRejectedValueOnce(new Error('ERR VEIN'))
      const run = vi.fn(async () => 'ok')
      expect(await useVeinSecurityLevel().duringEnroll(run)).toBe('ok')
      expect(run).toHaveBeenCalledTimes(1)
    })

    it('keep・数の設定・つながっていないときは書かずにそのまま登録する', async () => {
      const run = vi.fn(async () => 'ok')
      expect(await useVeinSecurityLevel().duringEnroll(run)).toBe('ok')
      localStorage.setItem(KEY, '1')
      connected.value = true
      expect(await useVeinSecurityLevel().duringEnroll(run)).toBe('ok')
      expect(run).toHaveBeenCalledTimes(2)
      expect(security).not.toHaveBeenCalled()
    })
  })
})
