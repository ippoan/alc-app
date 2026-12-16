import { describe, it, expect, vi, beforeEach } from 'vitest'
import { useManagerAuth } from '~/composables/useManagerAuth'

describe('useManagerAuth', () => {
  beforeEach(() => {
    delete (window as any).Android
    // useState のステートをリセット
    const { setManagerId } = useManagerAuth()
    setManagerId(null)
  })

  it('初期値は null', () => {
    const { authenticatedManagerId } = useManagerAuth()
    expect(authenticatedManagerId.value).toBeNull()
  })

  it('setManagerId で値がセットされる', () => {
    const { authenticatedManagerId, setManagerId } = useManagerAuth()
    setManagerId('mgr-001')
    expect(authenticatedManagerId.value).toBe('mgr-001')
  })

  it('setManagerId(null) でクリア', () => {
    const { authenticatedManagerId, setManagerId } = useManagerAuth()
    setManagerId('mgr-001')
    setManagerId(null)
    expect(authenticatedManagerId.value).toBeNull()
  })

  it('setManagerId(null) は Android bridge を呼ばない', () => {
    const mockSetManagerId = vi.fn()
    ;(window as any).Android = { setManagerId: mockSetManagerId }

    const { setManagerId } = useManagerAuth()
    setManagerId(null)
    expect(mockSetManagerId).not.toHaveBeenCalled()
  })

  it('Android bridge があれば setManagerId を呼ぶ', () => {
    const mockSetManagerId = vi.fn()
    ;(window as any).Android = { setManagerId: mockSetManagerId }

    const { setManagerId } = useManagerAuth()
    setManagerId('mgr-002')
    expect(mockSetManagerId).toHaveBeenCalledWith('mgr-002')
  })

  it('loadFromDevice で Android から復元', () => {
    ;(window as any).Android = { getManagerId: () => 'restored-mgr' }

    const { authenticatedManagerId, loadFromDevice } = useManagerAuth()
    loadFromDevice()
    expect(authenticatedManagerId.value).toBe('restored-mgr')
  })

  it('loadFromDevice で Android がなくてもエラーにならない', () => {
    const { loadFromDevice } = useManagerAuth()
    loadFromDevice() // no error
  })

  it('loadFromDevice で getManagerId が null なら変更なし', () => {
    Object.defineProperty(window, 'Android', {
      value: { getManagerId: () => null },
      writable: true,
      configurable: true,
    })

    const { authenticatedManagerId, loadFromDevice } = useManagerAuth()
    loadFromDevice()
    expect(authenticatedManagerId.value).toBeNull()
  })

  describe('verifiedManager (生体で確かめた運行管理者)', () => {
    it('初期値は null。setVerifiedManager で id と氏名を控え、id も端末に控える', () => {
      const mockSetManagerId = vi.fn()
      ;(window as any).Android = { setManagerId: mockSetManagerId }
      const { verifiedManager, authenticatedManagerId, setVerifiedManager } = useManagerAuth()
      expect(verifiedManager.value).toBeNull()
      setVerifiedManager({ id: 'mgr-v', name: '運行 一郎', role: ['manager'] } as { id: string, name: string })
      expect(verifiedManager.value).toEqual({ id: 'mgr-v', name: '運行 一郎' })
      expect(authenticatedManagerId.value).toBe('mgr-v')
      expect(mockSetManagerId).toHaveBeenCalledWith('mgr-v')
    })

    it('setManagerId で別の id (端末の last_login など) や null に変わると消える。同じ id なら残す', () => {
      const { verifiedManager, setManagerId, setVerifiedManager } = useManagerAuth()
      setVerifiedManager({ id: 'mgr-v', name: '運行 一郎' })
      setManagerId('mgr-v')
      expect(verifiedManager.value).toEqual({ id: 'mgr-v', name: '運行 一郎' })
      setManagerId('mgr-other')
      expect(verifiedManager.value).toBeNull()
      setVerifiedManager({ id: 'mgr-v', name: '運行 一郎' })
      setManagerId(null)
      expect(verifiedManager.value).toBeNull()
    })

    it('loadFromDevice (Android に残った前回の id) では入らない。別の id が戻ったら消え、同じ id なら残す', () => {
      const { verifiedManager, loadFromDevice, setVerifiedManager } = useManagerAuth()
      ;(window as any).Android = { getManagerId: () => 'mgr-device' }
      loadFromDevice()
      expect(verifiedManager.value).toBeNull()
      setVerifiedManager({ id: 'mgr-device', name: '運行 二郎' })
      loadFromDevice()
      expect(verifiedManager.value).toEqual({ id: 'mgr-device', name: '運行 二郎' })
      setVerifiedManager({ id: 'mgr-v', name: '運行 一郎' })
      loadFromDevice()
      expect(verifiedManager.value).toBeNull()
    })
  })
})
