import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useSignalingToken } from '~/composables/useSignalingToken'

const h = vi.hoisted(() => ({ kiosk: vi.fn(), manager: vi.fn(), bp: vi.fn(), refresh: vi.fn() }))
const accessToken = ref<string | null>(null)
const isBpStation = ref(false)
mockNuxtImport('useAuth', () => () => ({ accessToken, refreshAccessToken: h.refresh }))
// mockNuxtImport は元の module を読み込んでから差し替える。useDeviceToken → … → useActiveRooms → useSignalingToken
// と import が一周しているので、読み込み順によっては useSignalingToken が差し替え前の本物をつかむ。元を読まずに置き換える
vi.mock('~/composables/useDeviceToken', () => ({
  useDeviceToken: () => ({ getDeviceJwt: h.kiosk }),
  isKioskTerminal: () => false,
}))
mockNuxtImport('useManagerDeviceToken', () => () => ({ getManagerJwt: h.manager }))
mockNuxtImport('useBpStationDeviceToken', () => () => ({ getBpStationJwt: h.bp }))
mockNuxtImport('useBpStationMode', () => () => ({ isBpStation }))

const jwt = (payload: object) => `h.${btoa(JSON.stringify(payload))}.s`
const LOGIN = jwt({ exp: Date.now() / 1000 + 3600 })
const EXPIRED = jwt({ exp: Date.now() / 1000 + 10 })

describe('useSignalingToken', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    accessToken.value = null
    isBpStation.value = false
    h.kiosk.mockResolvedValue('kiosk.jwt')
    h.manager.mockResolvedValue('manager.jwt')
    h.bp.mockResolvedValue('bp.jwt')
  })

  it('loginToken: ログインしていない・まもなく切れる鍵は null。期限の読めない鍵はそのまま', () => {
    const { loginToken } = useSignalingToken()
    expect(loginToken()).toBeNull()
    accessToken.value = EXPIRED
    expect(loginToken()).toBeNull()
    accessToken.value = LOGIN
    expect(loginToken()).toBe(LOGIN)
    accessToken.value = jwt({})
    expect(loginToken()).toBe(accessToken.value)
  })

  it('★ 受ける側: ログイン → 席の鍵 → キオスクの鍵', async () => {
    const { getSignalingToken } = useSignalingToken()
    accessToken.value = LOGIN
    expect(await getSignalingToken('admin')).toBe(LOGIN)
    accessToken.value = null
    expect(await getSignalingToken('admin')).toBe('manager.jwt')
    h.manager.mockRejectedValue(new Error('x'))
    expect(await getSignalingToken('admin')).toBe('kiosk.jwt')
    expect(h.bp).not.toHaveBeenCalled()
  })

  it('★ かける側: 端末の鍵を先に使う (測定台の鍵は測定台でだけ試す)', async () => {
    const { getSignalingToken } = useSignalingToken()
    accessToken.value = LOGIN
    expect(await getSignalingToken('device')).toBe('kiosk.jwt')
    expect(h.bp).not.toHaveBeenCalled()
    isBpStation.value = true
    expect(await getSignalingToken('device')).toBe('bp.jwt')
    isBpStation.value = false
    h.kiosk.mockResolvedValue(null)
    h.manager.mockResolvedValue(null)
    expect(await getSignalingToken('device')).toBe(LOGIN)
  })

  it('★ 端末の鍵が無く、ログインが期限切れなら更新して使う。どれも無ければ null', async () => {
    const { getSignalingToken } = useSignalingToken()
    h.kiosk.mockResolvedValue(null)
    h.manager.mockResolvedValue(null)
    expect(await getSignalingToken('admin')).toBeNull()
    expect(h.refresh).not.toHaveBeenCalled()
    accessToken.value = EXPIRED
    h.refresh.mockImplementationOnce(async () => { accessToken.value = LOGIN })
    expect(await getSignalingToken('admin')).toBe(LOGIN)
    accessToken.value = EXPIRED
    h.refresh.mockRejectedValueOnce(new Error('expired'))
    expect(await getSignalingToken('admin')).toBeNull()
  })
})
