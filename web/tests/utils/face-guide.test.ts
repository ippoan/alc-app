import { describe, it, expect } from 'vitest'
import { faceGuide, FACE_MIN_SCORE, FACE_SIZE_MIN, FACE_SIZE_MAX, type FaceGuideInput } from '~/utils/face-guide'

const ok: FaceGuideInput = {
  cameraReady: true,
  modelLoading: false,
  faceCount: 1,
  score: 0.9,
  size: 420,
  facing: 'facing center',
  eyePhase: 'done',
  hasDescriptor: true,
}

describe('faceGuide — 最初に満たしていない条件の案内を 1 つだけ返す (Refs ippoan/alc-app#975)', () => {
  it('しきい値は FaceAuth の従来値', () => {
    expect([FACE_MIN_SCORE, FACE_SIZE_MIN, FACE_SIZE_MAX]).toEqual([0.5, 400, 450])
  })

  it('カメラ未準備は準備中', () => {
    expect(faceGuide({ ...ok, cameraReady: false })).toEqual({ text: '準備しています…', tone: 'wait' })
  })

  it('モデル読み込み中は準備中', () => {
    expect(faceGuide({ ...ok, modelLoading: true })).toEqual({ text: '準備しています…', tone: 'wait' })
  })

  it('顔が無い', () => {
    expect(faceGuide({ ...ok, faceCount: 0 })).toEqual({ text: 'カメラに顔を映してください', tone: 'act' })
  })

  it('2 人以上', () => {
    expect(faceGuide({ ...ok, faceCount: 2 })).toEqual({ text: '1 人だけ映ってください', tone: 'act' })
  })

  it('信頼度が低い', () => {
    expect(faceGuide({ ...ok, score: 0.49 })).toEqual({ text: '顔をはっきり映してください', tone: 'act' })
  })

  it('遠い', () => {
    expect(faceGuide({ ...ok, size: 399 })).toEqual({ text: 'もう少し近づいてください', tone: 'act' })
  })

  it('近い', () => {
    expect(faceGuide({ ...ok, size: 451 })).toEqual({ text: '少し離れてください', tone: 'act' })
  })

  it('正面を向いていない (向き不明も含む)', () => {
    expect(faceGuide({ ...ok, facing: 'facing left' })).toEqual({ text: 'まっすぐ正面を見てください', tone: 'act' })
    expect(faceGuide({ ...ok, facing: null })).toEqual({ text: 'まっすぐ正面を見てください', tone: 'act' })
  })

  it('目の開き具合の基準を測っている', () => {
    expect(faceGuide({ ...ok, eyePhase: 'collect' }))
      .toEqual({ text: 'そのまま正面を見ていてください', tone: 'wait' })
  })

  it('目を閉じる段', () => {
    expect(faceGuide({ ...ok, eyePhase: 'close' })).toEqual({ text: '目を閉じてください', tone: 'act' })
  })

  it('目を開ける段は緑', () => {
    expect(faceGuide({ ...ok, eyePhase: 'open' })).toEqual({ text: '目を開けてください', tone: 'ok' })
  })

  it('★ 目を閉じて・開けての間は、位置が外れていても目の案内を出す (Refs ippoan/alc-app#1015)', () => {
    const shaky = { score: 0.1, size: 300, facing: 'facing left', hasDescriptor: false }
    expect(faceGuide({ ...ok, ...shaky, eyePhase: 'close' })).toEqual({ text: '目を閉じてください', tone: 'act' })
    expect(faceGuide({ ...ok, ...shaky, size: 500, eyePhase: 'open' })).toEqual({ text: '目を開けてください', tone: 'ok' })
    // 顔の数の案内は先に出す
    expect(faceGuide({ ...ok, faceCount: 2, eyePhase: 'close' }).text).toBe('1 人だけ映ってください')
  })

  it('基準を測る間は特徴量待ちでも「正面を見ていて」', () => {
    expect(faceGuide({ ...ok, eyePhase: 'collect', hasDescriptor: false }).text).toBe('そのまま正面を見ていてください')
  })

  it('特徴量待ち', () => {
    expect(faceGuide({ ...ok, hasDescriptor: false })).toEqual({ text: 'そのまま動かないでください', tone: 'wait' })
  })

  it('全部満たせば OK', () => {
    expect(faceGuide(ok)).toEqual({ text: 'OK そのままで', tone: 'ok' })
  })

  it('境界 400・450 ちょうどは OK、信頼度 0.5 ちょうども OK', () => {
    expect(faceGuide({ ...ok, size: 400 }).tone).toBe('ok')
    expect(faceGuide({ ...ok, size: 450 }).tone).toBe('ok')
    expect(faceGuide({ ...ok, score: 0.5 }).tone).toBe('ok')
  })
})
