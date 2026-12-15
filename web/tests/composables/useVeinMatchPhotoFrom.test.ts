import { describe, it, expect, vi, beforeEach } from 'vitest'
import { nextTick, ref } from 'vue'
import { useVeinMatchPhotoFrom } from '~/composables/useVeinMatchPhotoFrom'
import { withSetup } from '../helpers/with-setup'

/** 起きているカメラを指静脈の照合の写真の出どころにする (Refs yhonda-ohishi-alc/alc-app#676) */

const vm = vi.hoisted(() => ({ setVeinMatchPhotoSource: vi.fn() }))
vi.mock('~/utils/vein-module', () => vm)

beforeEach(() => vm.setVeinMatchPhotoSource.mockReset())

describe('useVeinMatchPhotoFrom', () => {
  it('★ 起きている間だけ登録し、止まったら・外れたら外す', async () => {
    const isActive = ref(false)
    const takeSnapshotAsync = vi.fn(async () => null)
    const [, app] = withSetup(() => useVeinMatchPhotoFrom({ isActive, takeSnapshotAsync }))
    expect(vm.setVeinMatchPhotoSource).toHaveBeenLastCalledWith(null)
    isActive.value = true
    await nextTick()
    expect(vm.setVeinMatchPhotoSource).toHaveBeenLastCalledWith(takeSnapshotAsync)
    isActive.value = false
    await nextTick()
    expect(vm.setVeinMatchPhotoSource).toHaveBeenLastCalledWith(null)
    isActive.value = true
    await nextTick()
    app.unmount()
    expect(vm.setVeinMatchPhotoSource).toHaveBeenLastCalledWith(null)
  })
})
