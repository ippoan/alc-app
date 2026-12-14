// 顔認証のとき利用者に「いま何をすればよいか」を 1 つだけ示す (Refs ippoan/alc-app#975)

import type { EyePhase } from '~/utils/eye-close-challenge'

/** 顔検出の信頼度の下限 */
export const FACE_MIN_SCORE = 0.5
/** 顔の大きさ (px, 正規化後の box の長辺) の下限・上限 */
export const FACE_SIZE_MIN = 400
export const FACE_SIZE_MAX = 450

export interface FaceGuideInput {
  cameraReady: boolean
  modelLoading: boolean
  faceCount: number
  score: number
  size: number
  /** human の gesture 名 ('facing center' 等)。無ければ null */
  facing: string | null
  /** 「目を閉じて → 開けて」の段 (eye-close-challenge) */
  eyePhase: EyePhase
  hasDescriptor: boolean
}

export type FaceGuideTone = 'wait' | 'act' | 'ok'

export interface FaceGuide {
  text: string
  tone: FaceGuideTone
}

/** 上から順に見て、最初に満たしていない条件の案内を返す */
export function faceGuide(i: FaceGuideInput): FaceGuide {
  if (!i.cameraReady || i.modelLoading) return { text: '準備しています…', tone: 'wait' }
  if (i.faceCount === 0) return { text: 'カメラに顔を映してください', tone: 'act' }
  if (i.faceCount > 1) return { text: '1 人だけ映ってください', tone: 'act' }
  // 目を閉じて → 開けての間は位置の案内を出さない (目を閉じると検出の値が揺れるため。Refs ippoan/alc-app#1015)
  if (i.eyePhase === 'close') return { text: '目を閉じてください', tone: 'act' }
  if (i.eyePhase === 'open') return { text: '目を開けてください', tone: 'ok' }
  if (i.score < FACE_MIN_SCORE) return { text: '顔をはっきり映してください', tone: 'act' }
  if (i.size < FACE_SIZE_MIN) return { text: 'もう少し近づいてください', tone: 'act' }
  if (i.size > FACE_SIZE_MAX) return { text: '少し離れてください', tone: 'act' }
  if (i.facing !== 'facing center') return { text: 'まっすぐ正面を見てください', tone: 'act' }
  // 特徴量を待つ間も、目の案内より先にこれを出す
  if (i.eyePhase === 'collect') return { text: 'そのまま正面を見ていてください', tone: 'wait' }
  if (!i.hasDescriptor) return { text: 'そのまま動かないでください', tone: 'wait' }
  return { text: 'OK そのままで', tone: 'ok' }
}
