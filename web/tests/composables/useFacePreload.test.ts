import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { nextTick, ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { withSetup } from '../helpers/with-setup'
import { FACE_PRELOAD_IDLE_MS, FACE_PRELOAD_INTERVAL_MS, FACE_PRELOAD_RETRY_MS, useFacePreload, type FacePreloadMode } from '~/composables/useFacePreload'

const sync = vi.fn(async (_opts?: unknown) => {})
const syncError = ref<string | null>(null)
const syncConfig = vi.fn()
mockNuxtImport('useFaceSync', () => (config?: unknown) => {
  syncConfig(config)
  return { sync, syncError }
})

const isReady = ref(false)
const isLoading = ref(false)
const error = ref<string | null>(null)
const load = vi.fn(async () => {})
const terminateAll = vi.fn()
mockNuxtImport('useFaceDetection', () => () => ({ isReady, isLoading, error, load, terminateAll }))

describe('useFacePreload', () => {
  const busy = ref(false)
  const mode = ref<FacePreloadMode>('seat')
  let unmount: (() => void) | null = null
  const mount = () => {
    const [, app] = withSetup(() => useFacePreload(() => mode.value, () => busy.value))
    unmount = () => app.unmount()
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    load.mockImplementation(async () => { isReady.value = true })
    busy.value = isReady.value = isLoading.value = false
    mode.value = 'seat'
    error.value = syncError.value = null
  })
  afterEach(() => {
    unmount?.()
    unmount = null
    vi.useRealTimers()
  })

  it('★ 開いたら顔データを席の鍵で取るだけ取り、30 分ごとに取り直す', async () => {
    mount()
    expect(syncConfig).toHaveBeenCalledWith({ auto: false })
    expect(sync.mock.calls).toEqual([[{ force: true, scope: 'manager-device', downloadOnly: true }]])
    await vi.advanceTimersByTimeAsync(FACE_PRELOAD_INTERVAL_MS - 1)
    expect(sync).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(sync).toHaveBeenCalledTimes(2)
  })

  it('★ 顔データが取れなければ 1 分後にやり直す', async () => {
    syncError.value = '席の鍵がまだ無い'
    mount()
    await vi.advanceTimersByTimeAsync(FACE_PRELOAD_RETRY_MS)
    expect(sync).toHaveBeenCalledTimes(2)
  })

  it('★ 空いていればモデルを読み、顔認証で捨てられたら、空いてから読み直す', async () => {
    mount()
    await vi.advanceTimersByTimeAsync(FACE_PRELOAD_IDLE_MS)
    expect(load).toHaveBeenCalledTimes(1)
    // 着信 → 顔認証が終わって Worker が捨てられた → 通話中は読まない
    busy.value = true
    await nextTick()
    isReady.value = false
    await vi.advanceTimersByTimeAsync(FACE_PRELOAD_RETRY_MS)
    expect(load).toHaveBeenCalledTimes(1)
    busy.value = false
    await vi.advanceTimersByTimeAsync(FACE_PRELOAD_IDLE_MS)
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('★ 読む前に着信が来たら読み始めない', async () => {
    mount()
    await vi.advanceTimersByTimeAsync(FACE_PRELOAD_IDLE_MS - 1)
    busy.value = true
    await vi.advanceTimersByTimeAsync(FACE_PRELOAD_IDLE_MS)
    expect(load).not.toHaveBeenCalled()
  })

  it('★ モデルが読めなければ 1 分後にやり直す', async () => {
    load.mockImplementationOnce(async () => {
      isLoading.value = true
      await Promise.resolve()
      error.value = '読めない'
      isLoading.value = false
      throw new Error('読めない')
    })
    mount()
    await vi.advanceTimersByTimeAsync(FACE_PRELOAD_IDLE_MS)
    expect(load).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(FACE_PRELOAD_RETRY_MS)
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('★ 閉じたらやり直しを止めてモデルを捨てる (顔データを取っている途中でも)', async () => {
    let done!: () => void
    sync.mockImplementationOnce(() => new Promise<void>((r) => { done = r }))
    mount()
    unmount!()
    unmount = null
    done()
    await vi.advanceTimersByTimeAsync(FACE_PRELOAD_INTERVAL_MS)
    expect(sync).toHaveBeenCalledTimes(1)
    expect(load).not.toHaveBeenCalled()
    expect(terminateAll).toHaveBeenCalledTimes(1)
  })

  it('★ 取り終えた後に閉じたら、次の取り直しもしない', async () => {
    mount()
    await vi.advanceTimersByTimeAsync(FACE_PRELOAD_IDLE_MS)
    unmount!()
    unmount = null
    await vi.advanceTimersByTimeAsync(FACE_PRELOAD_INTERVAL_MS)
    expect(sync).toHaveBeenCalledTimes(1)
  })

  it('★ 運行者の点呼の画面では既定の鍵で取り、対象外の画面では何も読まない', async () => {
    mode.value = null
    mount()
    await vi.advanceTimersByTimeAsync(FACE_PRELOAD_RETRY_MS)
    expect(sync).not.toHaveBeenCalled()
    expect(load).not.toHaveBeenCalled()
    mode.value = 'kiosk'
    await vi.advanceTimersByTimeAsync(FACE_PRELOAD_IDLE_MS)
    expect(sync.mock.calls).toEqual([[{ force: true, downloadOnly: true }]])
    expect(load).toHaveBeenCalledTimes(1)
    // 対象外の画面へ移ったら捨てて、取り直しも止める
    mode.value = null
    await vi.advanceTimersByTimeAsync(FACE_PRELOAD_INTERVAL_MS)
    expect(terminateAll).toHaveBeenCalledTimes(1)
    expect(sync).toHaveBeenCalledTimes(1)
    unmount!()
    unmount = null
    expect(terminateAll).toHaveBeenCalledTimes(1)
  })
})
