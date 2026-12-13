import { describe, it, expect } from 'vitest'
import {
  EYE_BASELINE_FRAMES, EYE_CLOSE_RATIO, EYE_CLOSE_TIMEOUT_MS, EYE_REOPEN_RATIO, EYE_REOPEN_RECUE_MS, EYE_STREAK_FRAMES, EYE_UNGATED_RESET_MS,
  initialEyeChallenge, stepEyeChallenge, type EyeChallengeState, type EyeCue,
} from '~/utils/eye-close-challenge'

// 「目を閉じて → 合図で開けて」(Refs ippoan/alc-app#975)。目の開き具合は合成値 (開 0.30 / 閉 0.12)

const OPEN = 0.30
const CLOSED = 0.12
const DT = 250 // 約 4fps

/** 開き具合を順に流し、最後の状態と出た合図を返す。gated は既定 true、時刻は DT ずつ進む */
function run(opens: Array<number | { open: number, gated?: boolean, t?: number }>, start: { state?: EyeChallengeState, t?: number } = {}) {
  let state = start.state ?? initialEyeChallenge()
  let t = start.t ?? 0
  const cues: EyeCue[] = []
  for (const o of opens) {
    const f = typeof o === 'number' ? { open: o } : o
    t = f.t ?? t + DT
    const r = stepEyeChallenge(state, { open: f.open, gated: f.gated ?? true, t })
    state = r.state
    if (r.cue) cues.push(r.cue)
  }
  return { state, cues, t }
}

const repeat = (v: number, n: number) => Array.from({ length: n }, () => v)

describe('eye-close-challenge', () => {
  it('初期値 (実機で決め直す)', () => {
    expect([EYE_CLOSE_RATIO, EYE_REOPEN_RATIO, EYE_BASELINE_FRAMES, EYE_STREAK_FRAMES]).toEqual([0.8, 0.85, 5, 2])
    expect([EYE_CLOSE_TIMEOUT_MS, EYE_REOPEN_RECUE_MS, EYE_UNGATED_RESET_MS]).toEqual([8000, 3000, 1000])
  })

  it('★ 開 ×5 → 閉 ×2 → 開 ×2 で done。合図は close 1 回・open 1 回', () => {
    const { state, cues } = run([...repeat(OPEN, 5), CLOSED, CLOSED, OPEN, OPEN])
    expect(state.phase).toBe('done')
    expect(cues).toEqual(['close', 'open'])
  })

  it('基準が 5 枚そろうまでは collect、そろった瞬間に close の合図', () => {
    expect(run(repeat(OPEN, 4)).state.phase).toBe('collect')
    const r = run(repeat(OPEN, 5))
    expect(r.state.phase).toBe('close')
    expect(r.state.baseline).toBe(OPEN)
    expect(r.cues).toEqual(['close'])
  })

  it('閉じた 1 枚だけ (普通のまばたき) では open の段に進まない', () => {
    const { state, cues } = run([...repeat(OPEN, 5), CLOSED, OPEN, OPEN, CLOSED, OPEN])
    expect(state.phase).toBe('close')
    expect(cues).toEqual(['close'])
  })

  it('閉じたまま開けなければ 3 秒で open をもう一度言い、さらに 3 秒で collect に戻る', () => {
    const closed = run([...repeat(OPEN, 5), CLOSED, CLOSED])
    expect(closed.state.phase).toBe('open')
    const openAt = closed.t
    // 3 秒手前までは言い直さない
    const before = run([{ open: CLOSED, t: openAt + EYE_REOPEN_RECUE_MS - 1 }], { state: closed.state, t: openAt })
    expect(before.cues).toEqual([])
    const recue = run([{ open: CLOSED, t: openAt + EYE_REOPEN_RECUE_MS }], { state: closed.state, t: openAt })
    expect(recue.cues).toEqual(['open'])
    expect(recue.state.phase).toBe('open')
    // 言い直しは 1 回だけ
    const again = run([{ open: CLOSED, t: openAt + EYE_REOPEN_RECUE_MS + 500 }], { state: recue.state })
    expect(again.cues).toEqual([])
    const reset = run([{ open: CLOSED, t: openAt + EYE_REOPEN_RECUE_MS * 2 }], { state: recue.state })
    expect(reset.state).toEqual(initialEyeChallenge())
  })

  it('「閉じて」から 8 秒閉じなければ collect に戻る', () => {
    const c = run(repeat(OPEN, 5))
    const still = run([{ open: OPEN, t: c.t + EYE_CLOSE_TIMEOUT_MS - 1 }], { state: c.state })
    expect(still.state.phase).toBe('close')
    const reset = run([{ open: OPEN, t: c.t + EYE_CLOSE_TIMEOUT_MS }], { state: c.state })
    expect(reset.state).toEqual(initialEyeChallenge())
  })

  it('基準は中央値: 最初の 1 枚だけ低い・高いは吸収する', () => {
    expect(run([CLOSED, OPEN, OPEN, OPEN, OPEN]).state.baseline).toBe(OPEN)
    expect(run([0.9, OPEN, OPEN, OPEN, OPEN]).state.baseline).toBe(OPEN)
  })

  it('開いたまま ±5% の揺れが 50 枚続いても close の段のまま', () => {
    const jitter = Array.from({ length: 50 }, (_, i) => OPEN * (i % 2 ? 1.05 : 0.95))
    const { state, cues } = run([...repeat(OPEN, 5), ...jitter.map((open, i) => ({ open, t: 1250 + i * 100 }))])
    expect(state.phase).toBe('close')
    expect(cues).toEqual(['close'])
  })

  it('開き具合が閉じと開きの間 (しきい値の間) では open の段で数えない', () => {
    const { state } = run([...repeat(OPEN, 5), CLOSED, CLOSED, OPEN * 0.7, OPEN * 0.7])
    expect(state.phase).toBe('open')
    expect(state.streak).toBe(0)
  })

  it('顔の位置が外れたフレームの落ち込みは数えない。1 秒未満なら段を保つ', () => {
    const c = run(repeat(OPEN, 5))
    const { state } = run([{ open: CLOSED, gated: false }, { open: CLOSED, gated: false }, OPEN, CLOSED, OPEN], { state: c.state, t: c.t })
    expect(state.phase).toBe('close')
    expect(state.ungatedSince).toBeNull()
  })

  it('顔の位置が 1 秒以上外れたら collect に戻る (合図は出さない)', () => {
    const c = run([...repeat(OPEN, 5), CLOSED, CLOSED])
    const r = run([{ open: Number.NaN, gated: false, t: c.t + 100 }, { open: Number.NaN, gated: false, t: c.t + 100 + EYE_UNGATED_RESET_MS }], { state: c.state })
    expect(r.state).toEqual(initialEyeChallenge())
    expect(r.cues).toEqual([])
  })

  it('done の後は顔が外れても done のまま', () => {
    const d = run([...repeat(OPEN, 5), CLOSED, CLOSED, OPEN, OPEN])
    const r = run([{ open: 0, gated: false }, { open: 0, gated: false, t: d.t + 5000 }, CLOSED], { state: d.state, t: d.t })
    expect(r.state.phase).toBe('done')
    expect(r.cues).toEqual([])
  })

  it('NaN・0・Infinity のフレームは状態を変えない', () => {
    const c = run([...repeat(OPEN, 5), CLOSED])
    for (const open of [Number.NaN, 0, -1, Number.POSITIVE_INFINITY]) {
      expect(stepEyeChallenge(c.state, { open, gated: true, t: c.t + 10 }).state).toBe(c.state)
    }
    expect(stepEyeChallenge(initialEyeChallenge(), { open: Number.NaN, gated: true, t: 0 }).state.samples).toEqual([])
  })

  it('基準比 r を lastRatio に残す (ログ用)', () => {
    const { state } = run([...repeat(OPEN, 5), CLOSED])
    expect(state.lastRatio).toBeCloseTo(CLOSED / OPEN)
  })
})
