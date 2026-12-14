import { describe, it, expect, beforeEach } from 'vitest'
import { IDBFactory, IDBDatabase } from 'fake-indexeddb'
import {
  saveMaskedFaceDescriptor,
  getMaskedFaceDescriptor,
  deleteMaskedFaceDescriptor,
} from '~/utils/face-masked-db'
import { saveFaceDescriptor, getFaceDescriptor } from '~/utils/face-db'

/** マスクありの顔 (端末の中だけ。Refs ippoan/alc-app#1015)。社員はすべて合成値 */
describe('face-masked-db', () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory()
  })

  it('★ 保存して読み戻せる。同じ人は置き換わる', async () => {
    await saveMaskedFaceDescriptor('emp-1', [0.1, 0.2, 0.3], 'v1')
    const got = await getMaskedFaceDescriptor('emp-1', 'v1')
    expect(got).toHaveLength(3)
    expect(got![0]).toBeCloseTo(0.1)

    await saveMaskedFaceDescriptor('emp-1', [0.9, 0.8], 'v1')
    const again = await getMaskedFaceDescriptor('emp-1', 'v1')
    expect(again).toHaveLength(2)
    expect(again![0]).toBeCloseTo(0.9)
  })

  it('無い人・モデルの版が違うときは null', async () => {
    expect(await getMaskedFaceDescriptor('emp-none', 'v1')).toBeNull()
    await saveMaskedFaceDescriptor('emp-1', [0.1, 0.2], 'v1')
    expect(await getMaskedFaceDescriptor('emp-1', 'v2')).toBeNull()
  })

  it('★ 消すと null。居ない人を消しても成功する', async () => {
    await saveMaskedFaceDescriptor('emp-1', [0.1, 0.2], 'v1')
    await deleteMaskedFaceDescriptor('emp-1')
    await deleteMaskedFaceDescriptor('emp-none')
    expect(await getMaskedFaceDescriptor('emp-1', 'v1')).toBeNull()
  })

  it('★ マスクなしの顔 (alc-face-db) とは別の置き場: 互いに見えず、消しても相手は残る', async () => {
    await saveFaceDescriptor('emp-1', [0.5, 0.5], 'approved', 'v1')
    await saveMaskedFaceDescriptor('emp-1', [0.1, 0.2], 'v1')
    await deleteMaskedFaceDescriptor('emp-1')
    expect((await getFaceDescriptor('emp-1', 'v1'))![0]).toBeCloseTo(0.5)
    expect(await getMaskedFaceDescriptor('emp-1', 'v1')).toBeNull()
  })

  it('書き込み・消すの失敗は reject する', async () => {
    // keyPath (employeeId) が無い値は put が DataError を投げる → transaction が error
    await expect(saveMaskedFaceDescriptor(undefined as never, [0.1], 'v1')).rejects.toBeTruthy()
    const original = IDBDatabase.prototype.transaction
    IDBDatabase.prototype.transaction = function (...args: Parameters<typeof original>) {
      const tx = original.apply(this, args)
      queueMicrotask(() => (tx.onerror as ((e: Event) => void) | null)?.(new Event('error')))
      return tx
    }
    try {
      await expect(saveMaskedFaceDescriptor('emp-1', [0.1], 'v1')).rejects.toBeNull()
      await expect(deleteMaskedFaceDescriptor('emp-1')).rejects.toBeNull()
    }
    finally {
      IDBDatabase.prototype.transaction = original
    }
  })
})
