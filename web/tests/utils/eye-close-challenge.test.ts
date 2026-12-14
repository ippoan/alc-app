import { describe, it, expect } from 'vitest'
import {
  EYE_CLOSE_RATIO,
  EYE_REOPEN_RATIO,
  EYE_REOPEN_RECUE_MS,
  eyeAspectRatio,
  initialEyeChallenge,
  stepEyeChallenge,
  type EyeChallengeState,
  type EyeCue,
  type EyeFrame,
} from '~/utils/eye-close-challenge'

/**
 * 「目を閉じて → 開けて」(Refs ippoan/alc-app#975, #1015)。開いた目 1 枚 → 閉じた目 1 枚 → 開いた目 1 枚で済ませ、
 * 閉じて・開けての間は顔を見失っても・顔が 2 つ映っても・時間がたってもやり直さない
 */

const REF = 0.3
function f(o: Partial<EyeFrame> & { t: number }): EyeFrame {
  return { open: REF, gated: true, present: true, ...o }
}

/** フレームを順に流し、最後の状態と出た合図を返す */
function run(frames: EyeFrame[], from: EyeChallengeState = initialEyeChallenge()) {
  let state = from
  const cues: EyeCue[] = []
  for (const frame of frames) {
    const r = stepEyeChallenge(state, frame)
    state = r.state
    if (r.cue) cues.push(r.cue)
  }
  return { state, cues }
}

describe('stepEyeChallenge', () => {
  it('★ 開 1 → 閉 1 → 開 1 で done。合図は close・open が 1 回ずつ', () => {
    const { state, cues } = run([
      f({ t: 0 }),
      f({ t: 100, open: REF * 0.5 }),
      f({ t: 200, open: REF }),
    ])
    expect(state.phase).toBe('done')
    expect(state.ref).toBe(REF)
    expect(cues).toEqual(['close', 'open'])
  })

  it('collect: gated でない開眼・目が取れないフレームでは基準を取らない', () => {
    const { state, cues } = run([
      f({ t: 0, gated: false }),
      f({ t: 10, open: Number.NaN }),
      f({ t: 20, open: 0 }),
    ])
    expect(state).toEqual(initialEyeChallenge())
    expect(cues).toEqual([])
    const next = stepEyeChallenge(state, f({ t: 30 }))
    expect(next.state).toMatchObject({ phase: 'close', ref: REF, cuedAt: 30, lastRatio: 1 })
    expect(next.cue).toBe('close')
  })

  it('★ 顔なし・顔 2 つ・NaN が 60 秒続いても段と ref を保つ (close・open とも)', () => {
    const lost = (t0: number) => Array.from({ length: 600 }, (_, i) => {
      const t = t0 + i * 100
      return i % 3 === 0 ? f({ t, present: false, gated: false, open: Number.NaN })
        : i % 3 === 1 ? f({ t, present: false, gated: false, open: REF * 0.5 })
          : f({ t, open: Number.NaN })
    })
    const close = run([f({ t: 0 }), ...lost(100)])
    expect(close.state.phase).toBe('close')
    expect(close.state.ref).toBe(REF)
    // 戻ってきた閉じた目 1 枚で進む
    const open = run([f({ t: 60_200, open: REF * 0.5 }), ...lost(60_300)], close.state)
    expect(open.state.phase).toBe('open')
    expect(open.state.ref).toBe(REF)
    expect(run([f({ t: 200_000 })], open.state).state.phase).toBe('done')
  })

  it('★ 顔が 2 つのフレームの目では進まない', () => {
    const { state } = run([
      f({ t: 0 }),
      f({ t: 100, present: false, open: REF * 0.1 }),
    ])
    expect(state.phase).toBe('close')
    const open = run([f({ t: 200, open: REF * 0.5 }), f({ t: 300, present: false, open: REF })], state)
    expect(open.state.phase).toBe('open')
  })

  it('閉じ具合が EYE_CLOSE_RATIO 以上なら閉じたことにしない。基準は上げない', () => {
    const { state } = run([
      f({ t: 0 }),
      f({ t: 100, open: REF * EYE_CLOSE_RATIO }),
      f({ t: 200, open: REF * 2 }),
    ])
    expect(state.phase).toBe('close')
    expect(state.ref).toBe(REF)
    expect(state.lastRatio).toBe(2)
  })

  it('★ r が 0.8〜0.85 の間では open が終わらない', () => {
    const { state } = run([
      f({ t: 0 }),
      f({ t: 100, open: REF * 0.5 }),
      f({ t: 200, open: REF * 0.82 }),
      f({ t: 300, open: REF * (EYE_REOPEN_RATIO - 0.01) }),
    ])
    expect(state.phase).toBe('open')
  })

  it('★ 3 秒ごとに言い直すが段は変わらない (close・open とも。顔が無いフレームでも)', () => {
    const close = run([
      f({ t: 0 }),
      f({ t: EYE_REOPEN_RECUE_MS - 1 }),
      f({ t: EYE_REOPEN_RECUE_MS, present: false, open: Number.NaN }),
      f({ t: EYE_REOPEN_RECUE_MS * 2 }),
    ])
    expect(close.cues).toEqual(['close', 'close', 'close'])
    expect(close.state.phase).toBe('close')
    expect(close.state.cuedAt).toBe(EYE_REOPEN_RECUE_MS * 2)

    const t0 = 10_000
    const open = run([
      f({ t: t0, open: REF * 0.5 }),
      f({ t: t0 + EYE_REOPEN_RECUE_MS, open: REF * 0.5 }),
      f({ t: t0 + EYE_REOPEN_RECUE_MS * 3 }),
    ], close.state)
    expect(open.cues).toEqual(['open', 'open'])
    expect(open.state.phase).toBe('done')
  })

  it('done の後は何が来ても変わらない', () => {
    const { state } = run([f({ t: 0 }), f({ t: 1, open: REF * 0.5 }), f({ t: 2 })])
    const after = stepEyeChallenge(state, f({ t: 99_999, open: REF * 0.1, present: false }))
    expect(after.state).toBe(state)
    expect(after.cue).toBeUndefined()
  })
})

describe('eyeAspectRatio', () => {
  /** 目の幅 w・高さ h の 468 点 (両目とも同じ形) */
  function mesh(w: number, h: number) {
    const m: number[][] = Array.from({ length: 468 }, () => [0, 0, 0])
    for (const [p1, p2, p3, p4, p5, p6] of [[33, 160, 158, 133, 153, 144], [362, 385, 387, 263, 373, 380]] as const) {
      m[p1] = [0, 0]
      m[p4] = [w, 0]
      m[p2] = [w / 3, -h / 2]
      m[p3] = [(2 * w) / 3, -h / 2]
      m[p5] = [(2 * w) / 3, h / 2]
      m[p6] = [w / 3, h / 2]
    }
    return m
  }

  it('開いた目は閉じた目より大きい', () => {
    expect(eyeAspectRatio(mesh(30, 9))).toBeCloseTo(0.3)
    expect(eyeAspectRatio(mesh(30, 3))).toBeCloseTo(0.1)
    expect(eyeAspectRatio(mesh(30, 9))).toBeGreaterThan(eyeAspectRatio(mesh(30, 3)))
  })

  it('幅 0・メッシュが無い・短いと NaN', () => {
    expect(eyeAspectRatio(mesh(0, 3))).toBeNaN()
    expect(eyeAspectRatio(undefined)).toBeNaN()
    expect(eyeAspectRatio(null)).toBeNaN()
    expect(eyeAspectRatio(mesh(30, 9).slice(0, 387))).toBeNaN()
    expect(eyeAspectRatio(mesh(30, 9).slice(0, 388))).toBeCloseTo(0.3)
  })
})
