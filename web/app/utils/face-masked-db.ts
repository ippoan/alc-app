/**
 * マスクありの顔の特徴量 (Refs ippoan/alc-app#1015)。**この端末の中だけ**に持つ試しの置き場。
 *
 * 顔認証 (`@vladmandic/human` の faceres) はマスクを想定していないので、1 人につきマスクありの顔をもう 1 つ持ち、
 * 本人確認の顔認証 (`useFaceAuth` の `verify(..., { includeMasked: true })`) はマスクなし・マスクありの
 * どちらかに合えば通す。
 *
 * マスクなしの顔 (`face-db.ts` の `alc-face-db`) とは**別の DB** にする — あちらの版を上げずに済み、
 * 同期 (`useFaceSync`)・サーバーへの保存 (`useFaceRegisterSave`) はこの DB を読まないので、
 * マスクありはサーバーに送られない。
 */
import { openIdb } from '~/utils/idb'

const DB_NAME = 'alc-face-masked-db'
const DB_VERSION = 1
const STORE_NAME = 'faces_masked'

interface MaskedFaceRecord {
  employeeId: string
  descriptor: Float32Array
  modelVersion: string
  updatedAt: number
}

function openDb(): Promise<IDBDatabase> {
  return openIdb(DB_NAME, DB_VERSION, (db) => {
    db.createObjectStore(STORE_NAME, { keyPath: 'employeeId' })
  })
}

export async function saveMaskedFaceDescriptor(employeeId: string, descriptor: number[], modelVersion: string): Promise<void> {
  const db = await openDb()
  const record: MaskedFaceRecord = { employeeId, descriptor: new Float32Array(descriptor), modelVersion, updatedAt: Date.now() }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    tx.objectStore(STORE_NAME).put(record)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}

/** マスクありの顔。無い・モデルの版が違うときは null */
export async function getMaskedFaceDescriptor(employeeId: string, modelVersion: string): Promise<number[] | null> {
  const db = await openDb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly')
    const request = tx.objectStore(STORE_NAME).get(employeeId)
    request.onsuccess = () => {
      const record = request.result as MaskedFaceRecord | undefined
      resolve(record && record.modelVersion === modelVersion ? Array.from(record.descriptor) : null)
    }
    request.onerror = () => reject(request.error)
  })
}

export async function deleteMaskedFaceDescriptor(employeeId: string): Promise<void> {
  const db = await openDb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    tx.objectStore(STORE_NAME).delete(employeeId)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}
