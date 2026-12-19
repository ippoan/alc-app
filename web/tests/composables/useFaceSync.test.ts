import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

// Mock api module
const mockGetFaceData = vi.fn()
const mockUpdateEmployeeFace = vi.fn()
const mockGetEmployeeById = vi.fn()
vi.mock('~/utils/api', () => ({
  getFaceData: (...args: any[]) => mockGetFaceData(...args),
  updateEmployeeFace: (...args: any[]) => mockUpdateEmployeeFace(...args),
  getEmployeeById: (...args: any[]) => mockGetEmployeeById(...args),
}))

// Mock face-db module
const mockGetAllDescriptorsWithTimestamp = vi.fn()
const mockBulkSaveFaceDescriptors = vi.fn()
vi.mock('~/utils/face-db', () => ({
  getAllDescriptorsWithTimestamp: (...args: any[]) => mockGetAllDescriptorsWithTimestamp(...args),
  bulkSaveFaceDescriptors: (...args: any[]) => mockBulkSaveFaceDescriptors(...args),
}))

import { withSetup } from '../helpers/with-setup'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'

// Mock useAuth (Nuxt auto-import)
const { useAuthMock } = vi.hoisted(() => ({
  useAuthMock: vi.fn(() => ({
    deviceTenantId: { value: 'test-tenant' },
    accessToken: { value: 'test-token' },
  })),
}))
mockNuxtImport('useAuth', () => useAuthMock)

// useFaceSync must be imported AFTER mocks are set up
let useFaceSync: typeof import('~/composables/useFaceSync').useFaceSync

const UUID_1 = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
const UUID_2 = '11111111-2222-3333-4444-555555555555'

describe('useFaceSync', () => {
  beforeEach(async () => {
    mockGetFaceData.mockReset()
    mockUpdateEmployeeFace.mockReset()
    mockGetEmployeeById.mockReset()
    mockGetAllDescriptorsWithTimestamp.mockReset()
    mockBulkSaveFaceDescriptors.mockReset()
    // **同期の間引きは localStorage に刻まれる。** 消さないと 2 件目以降の
    // test が「さっき同期したばかり」と判断されて何もしない
    localStorage.clear()

    // Re-import to reset globalSyncing module state
    vi.resetModules()
    const mod = await import('~/composables/useFaceSync')
    useFaceSync = mod.useFaceSync
  })

  it('should download when server data is newer than local', async () => {
    mockGetFaceData.mockResolvedValue([
      { id: UUID_1, face_embedding: [0.1, 0.2], face_embedding_at: '2026-03-05T10:00:00Z' },
    ])
    mockGetAllDescriptorsWithTimestamp.mockResolvedValue([
      { employeeId: UUID_1, descriptor: new Float32Array([0.0, 0.0]), updatedAt: new Date('2026-03-04T10:00:00Z').getTime() },
    ])
    mockBulkSaveFaceDescriptors.mockResolvedValue(undefined)

    const { sync } = useFaceSync()
    await sync()

    expect(mockBulkSaveFaceDescriptors).toHaveBeenCalledWith([
      { employeeId: UUID_1, descriptor: [0.1, 0.2], updatedAt: new Date('2026-03-05T10:00:00Z').getTime() },
    ])
    // Should NOT upload since server already has data
    expect(mockUpdateEmployeeFace).not.toHaveBeenCalled()
  })

  it('★ downloadOnly は取るだけで、端末にだけある顔を上げず、間引きの時刻も刻まない', async () => {
    mockGetFaceData.mockResolvedValue([
      { id: UUID_1, face_embedding: [0.1, 0.2], face_embedding_at: '2026-03-05T10:00:00Z' },
    ])
    mockGetAllDescriptorsWithTimestamp.mockResolvedValue([
      { employeeId: UUID_2, descriptor: new Float32Array([0.5]), updatedAt: 1 },
    ])
    const { sync } = useFaceSync()
    await sync({ force: true, scope: 'manager-device', downloadOnly: true })
    expect(mockGetFaceData).toHaveBeenCalledWith('manager-device')
    expect(mockBulkSaveFaceDescriptors).toHaveBeenCalledTimes(1)
    expect(mockUpdateEmployeeFace).not.toHaveBeenCalled()
    // 続くふつうの同期は間引かれずに上げる
    await sync()
    expect(mockUpdateEmployeeFace).toHaveBeenCalledTimes(1)
  })

  it('★ auto: false はマウント時に同期しない', async () => {
    const [, app] = withSetup(() => useFaceSync({ auto: false }))
    await new Promise(r => setTimeout(r, 0))
    expect(mockGetFaceData).not.toHaveBeenCalled()
    app.unmount()
  })

  it('should not upload when server already has approved data', async () => {
    mockGetFaceData.mockResolvedValue([
      { id: UUID_1, face_embedding: [0.1, 0.2], face_embedding_at: '2026-03-04T10:00:00Z' },
    ])
    // Local has same timestamp → no download, but serverMap.has(empId) → no upload either
    mockGetAllDescriptorsWithTimestamp.mockResolvedValue([
      { employeeId: UUID_1, descriptor: new Float32Array([0.1, 0.2]), updatedAt: new Date('2026-03-04T10:00:00Z').getTime() },
    ])

    const { sync } = useFaceSync()
    await sync()

    expect(mockBulkSaveFaceDescriptors).not.toHaveBeenCalled()
    expect(mockUpdateEmployeeFace).not.toHaveBeenCalled()
  })

  it('should upload when local data exists but server has none', async () => {
    mockGetFaceData.mockResolvedValue([])
    mockGetAllDescriptorsWithTimestamp.mockResolvedValue([
      { employeeId: UUID_1, descriptor: new Float32Array([0.5, 0.6]), updatedAt: Date.now() },
    ])
    mockUpdateEmployeeFace.mockResolvedValue(undefined)

    const { sync } = useFaceSync()
    await sync()

    expect(mockUpdateEmployeeFace).toHaveBeenCalledTimes(1)
    const [id, photo, desc] = mockUpdateEmployeeFace.mock.calls[0]
    expect(id).toBe(UUID_1)
    expect(photo).toBeUndefined()
    expect(desc[0]).toBeCloseTo(0.5)
    expect(desc[1]).toBeCloseTo(0.6)
  })

  it('should download new entry when local has no record', async () => {
    mockGetFaceData.mockResolvedValue([
      { id: UUID_1, face_embedding: [0.1, 0.2], face_embedding_at: '2026-03-05T10:00:00Z', face_model_version: 'v1' },
    ])
    mockGetAllDescriptorsWithTimestamp.mockResolvedValue([])
    mockBulkSaveFaceDescriptors.mockResolvedValue(undefined)

    const { sync } = useFaceSync()
    await sync()

    expect(mockBulkSaveFaceDescriptors).toHaveBeenCalledWith([
      expect.objectContaining({ employeeId: UUID_1, modelVersion: 'v1' }),
    ])
  })

  it('should skip upload for non-UUID employee IDs', async () => {
    mockGetFaceData.mockResolvedValue([])
    mockGetAllDescriptorsWithTimestamp.mockResolvedValue([
      { employeeId: 'not-a-uuid', descriptor: new Float32Array([0.1]), updatedAt: Date.now() },
    ])

    const { sync } = useFaceSync()
    await sync()

    expect(mockUpdateEmployeeFace).not.toHaveBeenCalled()
  })

  it('should prevent concurrent sync calls via globalSyncing guard', async () => {
    // Make getFaceData slow so we can test concurrency
    let resolveFirst: () => void
    const firstCallPromise = new Promise<void>(r => { resolveFirst = r })
    mockGetFaceData
      .mockImplementationOnce(() => firstCallPromise.then(() => []))
      .mockResolvedValueOnce([])
    mockGetAllDescriptorsWithTimestamp.mockResolvedValue([])

    const { sync } = useFaceSync()

    // Start two syncs concurrently
    const p1 = sync()
    const p2 = sync() // Should be blocked by globalSyncing

    // Resolve the first call
    resolveFirst!()
    await Promise.all([p1, p2])

    // getFaceData should only be called once (second sync was blocked)
    expect(mockGetFaceData).toHaveBeenCalledTimes(1)
  })

  it('should handle sync errors gracefully', async () => {
    mockGetFaceData.mockRejectedValue(new Error('network error'))

    const { sync, syncError } = useFaceSync()
    await sync()

    expect(syncError.value).toBe('network error')
  })

  it('should handle non-Error sync errors', async () => {
    mockGetFaceData.mockRejectedValue('unknown')

    const { sync, syncError } = useFaceSync()
    await sync()

    expect(syncError.value).toBe('顔データ同期エラー')
  })

  it('onMounted で認証済みなら sync が呼ばれる', async () => {
    mockGetFaceData.mockResolvedValue([])
    mockGetAllDescriptorsWithTimestamp.mockResolvedValue([])
    useAuthMock.mockReturnValue({
      deviceTenantId: { value: 'tenant-001' },
      accessToken: { value: 'token-001' },
    })

    const [result, app] = withSetup(() => useFaceSync())

    await vi.waitFor(() => {
      expect(mockGetFaceData).toHaveBeenCalled()
    })

    app.unmount()
  })

  it('onMounted で認証未準備なら sync がスキップされる', async () => {
    useAuthMock.mockReturnValue({
      deviceTenantId: { value: null },
      accessToken: { value: null },
    })

    const [result, app] = withSetup(() => useFaceSync())

    // sync は呼ばれないはず
    await new Promise(r => setTimeout(r, 50))
    expect(mockGetFaceData).not.toHaveBeenCalled()

    app.unmount()
  })

  it('should handle upload failure gracefully', async () => {
    mockGetFaceData.mockResolvedValue([])
    mockGetAllDescriptorsWithTimestamp.mockResolvedValue([
      { employeeId: UUID_1, descriptor: new Float32Array([0.5, 0.6]), updatedAt: Date.now() },
    ])
    mockUpdateEmployeeFace.mockRejectedValue(new Error('upload failed'))

    const { sync, syncError } = useFaceSync()
    await sync()

    // upload 失敗は個別 catch されるので syncError にはならない
    expect(syncError.value).toBeNull()
    expect(mockUpdateEmployeeFace).toHaveBeenCalledTimes(1)
  })

  it('should download new entries and upload only entries not on server', async () => {
    // Server has UUID_1, local has UUID_1 (older) + UUID_2 (server doesn't have)
    mockGetFaceData.mockResolvedValue([
      { id: UUID_1, face_embedding: [0.9, 0.8], face_embedding_at: '2026-03-05T10:00:00Z' },
    ])
    mockGetAllDescriptorsWithTimestamp.mockResolvedValue([
      { employeeId: UUID_1, descriptor: new Float32Array([0.1, 0.2]), updatedAt: new Date('2026-03-01T00:00:00Z').getTime() },
      { employeeId: UUID_2, descriptor: new Float32Array([0.3, 0.4]), updatedAt: Date.now() },
    ])
    mockBulkSaveFaceDescriptors.mockResolvedValue(undefined)
    mockUpdateEmployeeFace.mockResolvedValue(undefined)

    const { sync } = useFaceSync()
    await sync()

    // UUID_1 should be downloaded (server is newer)
    expect(mockBulkSaveFaceDescriptors).toHaveBeenCalledWith([
      expect.objectContaining({ employeeId: UUID_1, descriptor: [0.9, 0.8] }),
    ])
    // UUID_2 should be uploaded (not on server)
    expect(mockUpdateEmployeeFace).toHaveBeenCalledTimes(1)
    const [id, photo, desc] = mockUpdateEmployeeFace.mock.calls[0]
    expect(id).toBe(UUID_2)
    expect(photo).toBeUndefined()
    expect(desc[0]).toBeCloseTo(0.3)
    expect(desc[1]).toBeCloseTo(0.4)
  })

  // -------------------------------------------------------------------------
  // 全件ダウンロードの間引き (Refs ippoan/rust-alc-api#644)
  //
  // getFaceData() は承認済み**全社員ぶん**の embedding を返す。カードをかざす
  // たびに待っていたため、読み取りから choice まで実測 1.5〜6.2 秒かかっていた。
  // -------------------------------------------------------------------------

  it('★ 直前に同期していれば何も取りに行かない (全件ダウンロードの間引き)', async () => {
    mockGetFaceData.mockResolvedValue([])
    mockGetAllDescriptorsWithTimestamp.mockResolvedValue([])

    const { sync } = useFaceSync()
    await sync()
    expect(mockGetFaceData).toHaveBeenCalledTimes(1)

    // 2 回目は間引かれる
    await sync()
    await sync()
    expect(mockGetFaceData).toHaveBeenCalledTimes(1)
  })

  it('★ force を付けた呼び出しは間引かれない (管理者の入口はここを使う)', async () => {
    mockGetFaceData.mockResolvedValue([])
    mockGetAllDescriptorsWithTimestamp.mockResolvedValue([])

    const { sync } = useFaceSync()
    await sync()
    await sync({ force: true })

    expect(mockGetFaceData).toHaveBeenCalledTimes(2)
  })

  it('★ scope を渡すとその鍵で顔データを取る。渡さなければ api の既定 (測定台の鍵) のまま', async () => {
    mockGetFaceData.mockResolvedValue([])
    mockGetAllDescriptorsWithTimestamp.mockResolvedValue([])

    const { sync } = useFaceSync()
    await sync({ force: true, scope: 'manager-device' })
    await sync({ force: true })

    expect(mockGetFaceData.mock.calls).toEqual([['manager-device'], [undefined]])
  })

  it('★ force の呼び出しは、走っている同期 (席の同期) の終わりを待ってから自分の同期を走らせる。force でなければ待たずに戻る', async () => {
    let releaseSeat!: (v: unknown[]) => void
    mockGetAllDescriptorsWithTimestamp
      .mockImplementationOnce(() => new Promise((r) => { releaseSeat = r }))
      .mockResolvedValue([])
    mockGetFaceData.mockResolvedValue([])

    const seat = useFaceSync({ seat: () => true })
    const option = useFaceSync()
    const seatRun = seat.sync({ force: true })
    let forced = false
    const forcedRun = option.sync({ force: true, scope: 'manager-device' }).then(() => { forced = true })
    // force でない呼び出しは待たない (取りに行かない)
    await option.sync()
    await Promise.resolve()
    expect(mockGetFaceData).not.toHaveBeenCalled()
    expect(forced).toBe(false)

    releaseSeat([])
    await Promise.all([seatRun, forcedRun])
    expect(mockGetFaceData).toHaveBeenCalledTimes(1)
    expect(mockGetFaceData).toHaveBeenCalledWith('manager-device')
  })

  it('★ 間引きはリロードを跨ぐ (localStorage に刻む)', async () => {
    mockGetFaceData.mockResolvedValue([])
    mockGetAllDescriptorsWithTimestamp.mockResolvedValue([])

    const first = useFaceSync()
    await first.sync()
    expect(mockGetFaceData).toHaveBeenCalledTimes(1)

    // module 状態を捨てる = リロード相当。localStorage は残る
    vi.resetModules()
    const mod = await import('~/composables/useFaceSync')
    await mod.useFaceSync().sync()

    expect(mockGetFaceData).toHaveBeenCalledTimes(1)
  })

  it('★ 間引く間隔を過ぎれば取りに行く', async () => {
    mockGetFaceData.mockResolvedValue([])
    mockGetAllDescriptorsWithTimestamp.mockResolvedValue([])

    const { sync } = useFaceSync()
    await sync()
    expect(mockGetFaceData).toHaveBeenCalledTimes(1)

    // 6 分前に同期したことにする (下限は 5 分)
    localStorage.setItem('alc.faceSync.lastSyncAt', String(Date.now() - 6 * 60 * 1000))
    await sync()

    expect(mockGetFaceData).toHaveBeenCalledTimes(2)
  })

  it('★ 失敗した同期は刻まない (次の呼び出しでやり直せる)', async () => {
    mockGetFaceData.mockRejectedValueOnce(new Error('offline'))
    const { sync, syncError } = useFaceSync()
    await sync()
    expect(syncError.value).toBe('offline')

    // 失敗を刻んでいたらここが間引かれて 1 回のままになる
    mockGetFaceData.mockResolvedValue([])
    mockGetAllDescriptorsWithTimestamp.mockResolvedValue([])
    await sync()

    expect(mockGetFaceData).toHaveBeenCalledTimes(2)
  })

  it('★ 刻まれた値が未来なら同期する (負の経過時間で永久に間引かれない)', async () => {
    // PC の時計が進んでいた / ずれて直った、で起こりうる。素通しすると
    // Date.now() - at が負になり「下限間隔より小さい」を永久に満たす
    localStorage.setItem('alc.faceSync.lastSyncAt', String(Date.now() + 60 * 60 * 1000))
    mockGetFaceData.mockResolvedValue([])
    mockGetAllDescriptorsWithTimestamp.mockResolvedValue([])

    await useFaceSync().sync()

    expect(mockGetFaceData).toHaveBeenCalledTimes(1)
  })

  it('刻まれた値が 0 以下なら「未同期」に倒す', async () => {
    localStorage.setItem('alc.faceSync.lastSyncAt', '-1')
    mockGetFaceData.mockResolvedValue([])
    mockGetAllDescriptorsWithTimestamp.mockResolvedValue([])

    await useFaceSync().sync()

    expect(mockGetFaceData).toHaveBeenCalledTimes(1)
  })

  it('刻まれた値が数値でなければ「未同期」に倒す (取りに行く側 = 安全側)', async () => {
    localStorage.setItem('alc.faceSync.lastSyncAt', 'broken')
    mockGetFaceData.mockResolvedValue([])
    mockGetAllDescriptorsWithTimestamp.mockResolvedValue([])

    await useFaceSync().sync()

    expect(mockGetFaceData).toHaveBeenCalledTimes(1)
  })

  it('localStorage が読めない環境でも同期できる (private window 等)', async () => {
    const getItem = vi.spyOn(localStorage, 'getItem').mockImplementation(() => {
      throw new Error('denied')
    })
    mockGetFaceData.mockResolvedValue([])
    mockGetAllDescriptorsWithTimestamp.mockResolvedValue([])

    await useFaceSync().sync()

    expect(mockGetFaceData).toHaveBeenCalledTimes(1)
    getItem.mockRestore()
  })

  it('localStorage が書けない環境でも同期は成立する (握り潰す)', async () => {
    const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    mockGetFaceData.mockResolvedValue([])
    mockGetAllDescriptorsWithTimestamp.mockResolvedValue([])

    const { sync, syncError } = useFaceSync()
    await sync()

    expect(mockGetFaceData).toHaveBeenCalledTimes(1)
    expect(syncError.value).toBeNull()
    setItem.mockRestore()
  })

  describe('運行管理者席 (seat): 端末にだけある顔を席の鍵で上げる', () => {
    const DAY = 24 * 60 * 60 * 1000

    it('★ 全員の顔は取りに行かず、サーバーに顔が無い人だけ席の鍵で PUT する', async () => {
      const { FACE_MODEL_VERSION } = await import('~/composables/useFaceDetection')
      const now = Date.now()
      mockGetAllDescriptorsWithTimestamp.mockResolvedValue([
        { employeeId: UUID_1, descriptor: new Float32Array([0.5, 0.25]), updatedAt: now - DAY, modelVersion: FACE_MODEL_VERSION },
        { employeeId: UUID_2, descriptor: new Float32Array([0.1]), updatedAt: now - 2 * DAY, modelVersion: FACE_MODEL_VERSION },
      ])
      mockGetEmployeeById.mockImplementation(async (id: string) => (id === UUID_1 ? { id, face_embedding_at: null } : { id, face_embedding_at: '2026-12-01T00:00:00Z' }))
      mockUpdateEmployeeFace.mockResolvedValue({})

      const { sync, lastSyncAt } = useFaceSync({ seat: () => true })
      await sync()

      expect(mockGetFaceData).not.toHaveBeenCalled()
      expect(mockGetEmployeeById.mock.calls).toEqual([[UUID_1, 'manager-device'], [UUID_2, 'manager-device']])
      expect(mockUpdateEmployeeFace).toHaveBeenCalledTimes(1)
      expect(mockUpdateEmployeeFace).toHaveBeenCalledWith(UUID_1, undefined, [0.5, 0.25], FACE_MODEL_VERSION, 'manager-device')
      expect(lastSyncAt.value).not.toBeNull()
    })

    it('★ 確かめるのは現行モデル・UUID・30 日以内の顔を新しい順に 20 人まで。1 人の失敗は残りを止めない', async () => {
      const { FACE_MODEL_VERSION } = await import('~/composables/useFaceDetection')
      const { SEAT_FACE_UPLOAD_MAX } = await import('~/composables/useFaceSync')
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const now = Date.now()
      const recent = Array.from({ length: SEAT_FACE_UPLOAD_MAX + 1 }, (_, i) => ({
        employeeId: `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`,
        descriptor: new Float32Array([i]),
        updatedAt: now - (i + 1) * 1000,
        modelVersion: FACE_MODEL_VERSION,
      }))
      mockGetAllDescriptorsWithTimestamp.mockResolvedValue([
        { employeeId: 'not-a-uuid', descriptor: new Float32Array([1]), updatedAt: now, modelVersion: FACE_MODEL_VERSION },
        { employeeId: UUID_1, descriptor: new Float32Array([1]), updatedAt: now, modelVersion: 'old-model' },
        { employeeId: UUID_2, descriptor: new Float32Array([1]), updatedAt: now - 31 * DAY, modelVersion: FACE_MODEL_VERSION },
        ...[...recent].reverse(),
      ])
      mockGetEmployeeById.mockImplementation(async (id: string) => {
        if (id === recent[0]!.employeeId) throw new Error('HTTP 401')
        return { id, face_embedding_at: null }
      })
      mockUpdateEmployeeFace.mockResolvedValue({})

      const { sync } = useFaceSync({ seat: () => true })
      await sync()

      const asked = mockGetEmployeeById.mock.calls.map(c => c[0])
      expect(asked).toEqual(recent.slice(0, SEAT_FACE_UPLOAD_MAX).map(r => r.employeeId))
      expect(mockUpdateEmployeeFace).toHaveBeenCalledTimes(SEAT_FACE_UPLOAD_MAX - 1)
    })

    it('seat が偽なら今までどおり全員の顔で同期する', async () => {
      mockGetFaceData.mockResolvedValue([])
      mockGetAllDescriptorsWithTimestamp.mockResolvedValue([])
      const { sync } = useFaceSync({ seat: () => false })
      await sync()
      expect(mockGetFaceData).toHaveBeenCalledTimes(1)
      expect(mockGetEmployeeById).not.toHaveBeenCalled()
    })
  })

  describe('運行管理者席 (seat): 画面を開いたときの起動とやり直し', () => {
    afterEach(() => {
      vi.useRealTimers()
    })

    it('★ 認証未準備 (テナントも管理者ログインも無い) でも、席の画面なら席の鍵で確かめに行く', async () => {
      const { FACE_MODEL_VERSION } = await import('~/composables/useFaceDetection')
      useAuthMock.mockReturnValue({ deviceTenantId: { value: null }, accessToken: { value: null } })
      // 5 分の間引きの中でも走る (force)
      localStorage.setItem('alc.faceSync.lastSyncAt', String(Date.now()))
      mockGetAllDescriptorsWithTimestamp.mockResolvedValue([
        { employeeId: UUID_1, descriptor: new Float32Array([0.5]), updatedAt: Date.now(), modelVersion: FACE_MODEL_VERSION },
      ])
      mockGetEmployeeById.mockResolvedValue({ id: UUID_1, face_embedding_at: null })
      mockUpdateEmployeeFace.mockResolvedValue({})
      const info = vi.spyOn(console, 'info').mockImplementation(() => {})

      const [, app] = withSetup(() => useFaceSync({ seat: () => true }))
      await new Promise(r => setTimeout(r, 0))
      await new Promise(r => setTimeout(r, 0))

      expect(mockGetFaceData).not.toHaveBeenCalled()
      expect(mockUpdateEmployeeFace).toHaveBeenCalledWith(UUID_1, undefined, [0.5], FACE_MODEL_VERSION, 'manager-device')
      expect(info).toHaveBeenCalledWith('[FaceSync:seat] 端末の顔 1 人を確かめた: 上げた 1 人・確かめられなかった 0 人')
      app.unmount()
    })

    it('★ 席の鍵がまだ取れず確かめきれなければ 1 分ごとにやり直し、確かめ終えたら止める。外したら止める', async () => {
      vi.useFakeTimers()
      const { FACE_MODEL_VERSION } = await import('~/composables/useFaceDetection')
      const { SEAT_FACE_SYNC_RETRY_MS } = await import('~/composables/useFaceSync')
      vi.spyOn(console, 'info').mockImplementation(() => {})
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      mockGetAllDescriptorsWithTimestamp.mockResolvedValue([
        { employeeId: UUID_1, descriptor: new Float32Array([0.5]), updatedAt: Date.now(), modelVersion: FACE_MODEL_VERSION },
      ])
      mockGetEmployeeById
        .mockRejectedValueOnce(new Error('この席の端末を確認できませんでした'))
        .mockRejectedValueOnce('boom')
        .mockResolvedValue({ id: UUID_1, face_embedding_at: '2026-12-14T00:00:00Z' })

      const [result, app] = withSetup(() => useFaceSync({ seat: () => true }))
      await vi.advanceTimersByTimeAsync(0)
      expect(mockGetEmployeeById).toHaveBeenCalledTimes(1)
      expect(warn).toHaveBeenCalledWith(`[FaceSync:seat] ${UUID_1.slice(0, 8)} を席の鍵で確かめられませんでした: この席の端末を確認できませんでした`)
      expect(result.lastSyncAt.value).toBeNull()

      await vi.advanceTimersByTimeAsync(SEAT_FACE_SYNC_RETRY_MS)
      expect(mockGetEmployeeById).toHaveBeenCalledTimes(2)
      expect(warn).toHaveBeenLastCalledWith(`[FaceSync:seat] ${UUID_1.slice(0, 8)} を席の鍵で確かめられませんでした: boom`)

      await vi.advanceTimersByTimeAsync(SEAT_FACE_SYNC_RETRY_MS)
      expect(mockGetEmployeeById).toHaveBeenCalledTimes(3)
      expect(mockUpdateEmployeeFace).not.toHaveBeenCalled()
      expect(result.lastSyncAt.value).not.toBeNull()

      // 確かめ終えたので、次の刻みで止まり、もう確かめない
      await vi.advanceTimersByTimeAsync(SEAT_FACE_SYNC_RETRY_MS * 3)
      expect(mockGetEmployeeById).toHaveBeenCalledTimes(3)
      app.unmount()
    })

    it('外すと、確かめきれていなくてもやり直しを止める', async () => {
      vi.useFakeTimers()
      const { SEAT_FACE_SYNC_RETRY_MS } = await import('~/composables/useFaceSync')
      vi.spyOn(console, 'info').mockImplementation(() => {})
      mockGetAllDescriptorsWithTimestamp.mockRejectedValue(new Error('idb'))
      vi.spyOn(console, 'error').mockImplementation(() => {})

      const [, app] = withSetup(() => useFaceSync({ seat: () => true }))
      await vi.advanceTimersByTimeAsync(0)
      expect(mockGetAllDescriptorsWithTimestamp).toHaveBeenCalledTimes(1)
      app.unmount()
      await vi.advanceTimersByTimeAsync(SEAT_FACE_SYNC_RETRY_MS * 2)
      expect(mockGetAllDescriptorsWithTimestamp).toHaveBeenCalledTimes(1)
    })
  })
})
