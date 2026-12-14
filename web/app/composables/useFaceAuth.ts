import type { FaceAuthResult } from '~/types'
import { saveFaceDescriptor, getFaceDescriptor, getAllDescriptors } from '~/utils/face-db'
import { saveMaskedFaceDescriptor, getMaskedFaceDescriptor, deleteMaskedFaceDescriptor } from '~/utils/face-masked-db'
import { FACE_MODEL_VERSION } from '~/composables/useFaceDetection'

const THRESHOLD = 0.55

function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0, normA = 0, normB = 0
  // @ts-ignore -- array index access within bounds
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; normA += a[i] * a[i]; normB += b[i] * b[i] }
  return normA > 0 && normB > 0 ? dot / (Math.sqrt(normA) * Math.sqrt(normB)) : 0
}

export interface FaceVerifyOptions {
  /**
   * この端末に登録したマスクありの顔 (`face-masked-db`) にも当てる (Refs ippoan/alc-app#1015)。
   * マスクなし・マスクありの大きい方を一致度にする。マスクなしが無ければ今どおり noTemplate (マスクありだけでは通さない)
   */
  includeMasked?: boolean
}

export function useFaceAuth() {
  const { load, detect } = useFaceDetection()

  /** 渡された特徴量、無ければ今の映像から取った特徴量。顔が無ければ null */
  async function embeddingOf(video: HTMLVideoElement, precomputedEmbedding?: number[]): Promise<number[] | null> {
    if (precomputedEmbedding) return precomputedEmbedding
    await load()
    const result = await detect(video)
    if (result.face.length === 0) return null
    const emb = result.face[0].embedding
    if (!emb || emb.length === 0) return null
    return emb
  }

  async function register(employeeId: string, video: HTMLVideoElement, precomputedEmbedding?: number[]): Promise<boolean> {
    const embedding = await embeddingOf(video, precomputedEmbedding)
    if (!embedding) return false

    await saveFaceDescriptor(employeeId, embedding, 'approved', FACE_MODEL_VERSION)
    const saved = await getFaceDescriptor(employeeId, FACE_MODEL_VERSION)
    if (!saved || saved.length === 0) {
      console.error('[FaceAuth] register: save verification failed')
      return false
    }
    // マスクなしを取り直したら、前の顔で撮ったマスクありは捨てる
    await deleteMaskedFaceDescriptor(employeeId)
    return true
  }

  /** マスクありの顔をこの端末にだけ保存する (サーバーへは送らない。Refs ippoan/alc-app#1015) */
  async function registerMasked(employeeId: string, video: HTMLVideoElement, precomputedEmbedding?: number[]): Promise<boolean> {
    const embedding = await embeddingOf(video, precomputedEmbedding)
    if (!embedding) return false
    await saveMaskedFaceDescriptor(employeeId, embedding, FACE_MODEL_VERSION)
    return true
  }

  async function verify(employeeId: string, video: HTMLVideoElement, precomputedEmbedding?: number[], opts?: FaceVerifyOptions): Promise<FaceAuthResult> {
    await load()

    const stored = await getFaceDescriptor(employeeId, FACE_MODEL_VERSION)
    if (!stored) {
      console.warn(`[FaceAuth] verify: no stored embedding for ${employeeId.slice(0, 8)} (modelVersion=${FACE_MODEL_VERSION})`)
      return { verified: false, similarity: 0, noTemplate: true }
    }

    let embArr: number[]
    if (precomputedEmbedding) {
      embArr = precomputedEmbedding
    } else {
      const result = await detect(video)
      if (result.face.length === 0) return { verified: false, similarity: 0 }
      const embedding = result.face[0].embedding
      if (!embedding || embedding.length === 0) return { verified: false, similarity: 0 }
      embArr = Array.isArray(embedding) ? embedding : Array.from(embedding as any)
    }

    let similarity = cosineSimilarity(embArr, stored)
    let detail: Pick<FaceAuthResult, 'unmasked' | 'masked'> = {}
    if (opts?.includeMasked) {
      const masked = await getMaskedFaceDescriptor(employeeId, FACE_MODEL_VERSION)
      const maskedSim = masked ? cosineSimilarity(embArr, masked) : null
      const hit = maskedSim !== null && maskedSim > similarity ? 'masked' : 'unmasked'
      console.log(`[FaceAuth] verify: unmasked=${similarity.toFixed(4)} masked=${maskedSim === null ? '-' : maskedSim.toFixed(4)} hit=${hit}`)
      detail = { unmasked: similarity, masked: maskedSim }
      if (hit === 'masked') similarity = maskedSim!
    }
    else {
      console.log(`[FaceAuth] verify: similarity=${similarity.toFixed(4)}`)
    }

    return {
      verified: similarity >= THRESHOLD,
      similarity,
      ...detail,
    }
  }

  async function identify(video: HTMLVideoElement): Promise<{ employeeId: string; similarity: number } | null> {
    await load()

    const all = await getAllDescriptors(FACE_MODEL_VERSION)
    if (all.length === 0) return null

    const result = await detect(video)
    if (result.face.length === 0) return null

    const embedding = result.face[0].embedding
    if (!embedding || embedding.length === 0) return null

    const embArr = Array.isArray(embedding) ? embedding : Array.from(embedding as any) as number[]
    let bestIdx = -1, bestSim = 0
    for (let i = 0; i < all.length; i++) {
      // @ts-ignore -- array index access within bounds
      const sim = cosineSimilarity(embArr, all[i].descriptor)
      if (sim > bestSim) { bestSim = sim; bestIdx = i }
    }

    if (bestIdx < 0 || bestSim < THRESHOLD) return null

    return {
      // @ts-ignore -- bestIdx is valid index checked above
      employeeId: all[bestIdx].employeeId,
      similarity: bestSim,
    }
  }

  return {
    register,
    registerMasked,
    verify,
    identify,
  }
}
