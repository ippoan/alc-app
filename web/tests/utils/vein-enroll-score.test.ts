import { describe, it, expect, vi, beforeEach } from 'vitest'
import { betterVeinEnrollJudge, judgeVeinEnrollRecord, rebuildVeinEnrollRecord, veinEnrollCompareText, veinEnrollJudgeEnough, veinEnrollJudgeLog, veinEnrollCoarse, composeVeinEnrollRecord, median, passesStrictLine, screenVeinEnrollOthers, veinEnrollOutliers, veinEnrollVerify, VeinEnrollScorer, VEIN_ENROLL_OUTLIER_MARGIN, VEIN_ENROLL_STRICT_COARSE_MAX, VEIN_ENROLL_STRICT_S2_MIN, type VeinEnrollCoarse, type VeinEnrollOther, type VeinEnrollRemoved, type VeinEnrollShot, type VeinEnrollVerify } from '~/utils/vein-enroll-score'

// 採点の判断は印で決める偽の 1:1 (記録の 1 バイト目 = だれの指か。同じ印どうしだけ線 A を越える)
const wasm = vi.hoisted(() => ({
  verifyShot: vi.fn(),
  coarse: vi.fn(() => 0),
  charas: vi.fn(),
  create: vi.fn(),
}))
vi.mock('~/vendor/vein-match/vein_match_wasm', () => ({
  chara_verify_shot: wasm.verifyShot,
  coarse_score: wasm.coarse,
  template_charas: wasm.charas,
  create_template_b64: wasm.create,
}))
vi.mock('~/utils/vein-match', () => ({ loadVeinWasm: vi.fn(async () => {}) }))

const shot = (id: number, tag: number): VeinEnrollShot => ({ id, record: new Uint8Array([tag]) })
const other = (slot: number | null, tag: number): VeinEnrollOther => ({ slot, record: new Uint8Array([tag]) })
/** 比べやすいよう、相手の印と点数は外す */
const strip = (rs: VeinEnrollRemoved[]) => rs.map(({ id, reason, slot }) => ({ id, reason, slot }))
const calls: string[] = []
const bySame: VeinEnrollVerify = (enroll, s) => {
  calls.push(`${enroll[0]}>${s[0]}`)
  return { matched: true, scores: enroll[0] === s[0] ? [80, 80, 90] : [10, 10, 10] }
}

describe('VeinEnrollScorer', () => {
  it('★ judge: 本人の他の枚と線を越える枚は ok、相手が居ない枚は pending、決める段で相手に越えない枚は ng', () => {
    const scorer = new VeinEnrollScorer([], 'A', bySame)
    const [a, b, c] = [shot(1, 1), shot(2, 1), shot(3, 2)]
    // 1 枚だけ: 比べる相手が居ない
    expect(scorer.judge([a], true)).toEqual([{ id: 1, self: 'pending', other: null }])
    // 決める前は、合わない枚も ng にしない
    expect(scorer.judge([a, b, c], false).map(v => v.self)).toEqual(['ok', 'ok', 'pending'])
    expect(scorer.judge([a, b, c], true).map(v => v.self)).toEqual(['ok', 'ok', 'ng'])
  })

  it('★ 判定したい枚を撮影、相手の枚を登録データとして比べる (サーバーの向き)。同じ組は 1 回だけ計算する', () => {
    calls.length = 0
    const scorer = new VeinEnrollScorer([], 'A', bySame)
    const kept = [shot(1, 1), shot(2, 2)]
    scorer.judge(kept, true)
    scorer.judge(kept, true)
    expect(calls).toEqual(['2>1', '1>2'])
  })

  it('★ prune: 他の人に線を越える枚は、決める前でも抜く。相手が居ない枠は ? になる', () => {
    const scorer = new VeinEnrollScorer([other(10, 7), other(null, 8)], 'A', bySame)
    const r = scorer.prune([shot(1, 1), shot(2, 7), shot(3, 1), shot(4, 8)], false)
    expect(r.kept.map(s => s.id)).toEqual([1, 3])
    expect(strip(r.removed)).toEqual([{ id: 2, reason: 'other', slot: 10 }, { id: 4, reason: 'other', slot: '?' }])
  })

  it('★ prune: 決める段では、本人の他の枚のどれとも合わない枚を抜く。抜いて相手が無くなった枚も続けて抜く', () => {
    // 1 と 2 は合う。3 は 4 とだけ合う (が 4 は他人の記録に似ていて先に抜かれる) → 3 は相手が無くなって抜かれる
    const scorer = new VeinEnrollScorer([other(11, 3)], 'A', bySame)
    const shots = [shot(1, 1), shot(2, 1), shot(3, 4), shot(4, 4), shot(5, 3)]
    const r = scorer.prune(shots, true)
    // 5 (印 3) は他の人 (印 3) に似ている。3, 4 (印 4) は互いに合うので残る
    expect(r.kept.map(s => s.id)).toEqual([1, 2, 3, 4])
    expect(strip(r.removed)).toEqual([{ id: 5, reason: 'other', slot: 11 }])

    // 本人の他の枚が 1 枚も合わない (印が全部ちがう) → 全部抜く。相手が無くなった 1 枚は pending で残らず、全員 ng で一度に抜く
    const scorer2 = new VeinEnrollScorer([], 'A', bySame)
    const r2 = scorer2.prune([shot(1, 1), shot(2, 2), shot(3, 3)], true)
    expect(r2.kept).toEqual([])
    expect(r2.removed.map(x => `${x.id}:${x.reason}`)).toEqual(['1:self', '2:self', '3:self'])
  })

  it('★ prune: 抜くと他の枚の相手が減る — 抜いた後で再計算して、悪い枚が無くなるまで繰り返す', () => {
    // 3 は 1 とだけ合う。1 は 3 とだけ合う (1,3 は印 1)。2 は印 2 で、4 も印 2 (2 と 4 が合う)。
    // 他の人の記録 (印 2) に 4 が似ているので 4 を先に抜く → 2 は相手が居なくなり self で抜かれる。1 と 3 は残る
    const scorer = new VeinEnrollScorer([other(12, 2)], 'A', bySame)
    const r = scorer.prune([shot(1, 1), shot(2, 2), shot(3, 1), shot(4, 2)], true)
    expect(r.kept.map(s => s.id)).toEqual([1, 3])
    // 2 も 4 も印 2 = 他の人に似ているので、最初の段で両方 other
    expect(strip(r.removed)).toEqual([{ id: 2, reason: 'other', slot: 12 }, { id: 4, reason: 'other', slot: 12 }])
  })

  it('抜いた枚で次の悪い枚が決まる (self が 2 段で出る)', () => {
    // 点数表: 1 は 2 とだけ合い、2 は 1 とだけ合う、3 はだれとも合わない → まず 3 が ng。残った 1・2 は合うので終わる
    const table: Record<string, boolean> = { '1>2': true, '2>1': true }
    const verify: VeinEnrollVerify = (e, s) => ({ matched: true, scores: table[`${e[0]}>${s[0]}`] ? [80, 80, 90] : [0, 0, 0] })
    const scorer = new VeinEnrollScorer([], 'A', verify)
    const r = scorer.prune([shot(1, 1), shot(2, 2), shot(3, 3)], true)
    expect(r.kept.map(s => s.id)).toEqual([1, 2])
    expect(strip(r.removed)).toEqual([{ id: 3, reason: 'self' }])

    // 3 が 2 にだけ合い、2 は 1 にだけ合い、1 は 2 にだけ合う: 2 段目でも悪い枚は無い
    // 4 は 3 にだけ合い、3 は 4 にだけ合う、1・2 は合わない: 4 つとも相手が居る → 抜かない
    const t2: Record<string, boolean> = { '1>2': true, '2>1': true, '3>4': true, '4>3': true }
    const scorer2 = new VeinEnrollScorer([], 'A', (e, s) => ({ matched: true, scores: t2[`${e[0]}>${s[0]}`] ? [80, 80, 90] : [0, 0, 0] }))
    expect(scorer2.prune([shot(1, 1), shot(2, 2), shot(3, 3), shot(4, 4)], true).removed).toEqual([])

    // 連鎖: 5 と 6 は互いにだけ合う。他の人の記録 (印 66) に 6 が似ている → 6 が先に抜かれ、5 は相手が無くなって次の段で抜かれる
    const pairs: Record<string, boolean> = { '5>6': true, '6>5': true, '66>6': true }
    const scorer3 = new VeinEnrollScorer([other(null, 66)], 'A', (e, s) => ({ matched: true, scores: (e[0] === s[0] || pairs[`${e[0]}>${s[0]}`]) ? [80, 80, 90] : [0, 0, 0] }))
    const r3 = scorer3.prune([shot(1, 1), shot(2, 1), shot(5, 5), shot(6, 6)], true)
    expect(strip(r3.removed)).toEqual([{ id: 6, reason: 'other', slot: '?' }, { id: 5, reason: 'self' }])
    expect(r3.kept.map(s => s.id)).toEqual([1, 2])
  })

  it('読めない (null) ・matched でない・線を越えない点数は、越えない扱い。線 C は A より緩い', () => {
    const verify: VeinEnrollVerify = (e, s) => {
      if (e[0] === 9 || s[0] === 9) return null
      if (e[0] === 8) return { matched: false, scores: [90, 90, 90] }
      return { matched: true, scores: [50, 50, 80] }
    }
    const kept = [shot(1, 1), shot(2, 1), shot(3, 9), shot(4, 8)]
    expect(new VeinEnrollScorer([], 'A', verify).judge(kept, true).map(v => v.self)).toEqual(['ng', 'ng', 'ng', 'ng'])
    // 線 C では (50, 50, 80) を越える。読めない枚 (印 9) と、相手が matched でない枚 (印 8 の登録データ) は C でも越えない
    expect(new VeinEnrollScorer([], 'C', verify).judge(kept, true).map(v => v.self)).toEqual(['ok', 'ok', 'ng', 'ok'])
  })
})

describe('他の人に似ている厳しい線 (verified かつ s2 >= 76 かつ粗い比較 <= 30)', () => {
  const OTHER = other(11, 7)
  /** 登録データ (他の人) と撮影の点数・粗い比較を決めて scorer を作る */
  function scorerWith(scores: [number, number, number], coarse: number | null, matched = true) {
    return new VeinEnrollScorer([{ ...OTHER, emp: 'abcd1234' }], 'A', () => ({ matched, scores }), () => coarse)
  }

  it('★ s2 は 75 では他の人にしない (参考の NEAR)、76 で他の人にする', () => {
    const near = scorerWith([60, 60, 75], 0)
    expect(near.prune([shot(1, 1)], false).removed).toEqual([])
    expect(near.nearOthers(1)).toEqual([{ slot: 11, emp: 'abcd1234', scores: [60, 60, 75], coarse: 0 }])
    // 完全な乗務員 id は相手の印として持ち回る (登録の結果のメール用。ログには書かない)
    const withId = new VeinEnrollScorer([{ ...OTHER, emp: 'abcd1234', employeeId: 'abcd1234-full' }], 'A', () => ({ matched: true, scores: [60, 60, 75] }), () => 0)
    withId.judge([shot(1, 1)], false)
    expect(withId.nearOthers(1)[0]?.employeeId).toBe('abcd1234-full')
    const withIdHit = new VeinEnrollScorer([{ ...OTHER, emp: 'abcd1234', employeeId: 'abcd1234-full' }], 'A', () => ({ matched: true, scores: [60, 60, 76] }), () => 0)
    expect(withIdHit.prune([shot(1, 1)], false).removed[0]?.employeeId).toBe('abcd1234-full')
    const hit = scorerWith([60, 60, 76], 0)
    expect(hit.prune([shot(1, 1)], false).removed).toEqual([{ id: 1, reason: 'other', slot: 11, emp: 'abcd1234', scores: [60, 60, 76], coarse: 0 }])
    // 厳しい線を越えた枚は NEAR にしない
    expect(hit.nearOthers(1)).toEqual([])
  })

  it('★ 粗い比較は 30 で他の人にする、31 では他の人にしない (NEAR)。出せなければ他の人にしない', () => {
    expect(scorerWith([80, 80, 90], 30).prune([shot(1, 1)], false).removed).toHaveLength(1)
    const s31 = scorerWith([80, 80, 90], 31)
    expect(s31.prune([shot(1, 1)], false).removed).toEqual([])
    expect(s31.nearOthers(1)).toHaveLength(1)
    const none = scorerWith([80, 80, 90], null)
    expect(none.prune([shot(1, 1)], false).removed).toEqual([])
    expect(none.nearOthers(1)).toEqual([{ slot: 11, emp: 'abcd1234', scores: [80, 80, 90], coarse: null }])
  })

  it('厳しい線を越えた人が何人も居ても、抜く理由に出すのは最初の 1 人', () => {
    const two = new VeinEnrollScorer([{ ...other(11, 7), emp: 'aaaaaaaa' }, { ...other(12, 8), emp: 'bbbbbbbb' }], 'A', () => ({ matched: true, scores: [80, 80, 90] }), () => 0)
    expect(two.prune([shot(1, 1)], false).removed[0]).toMatchObject({ slot: 11, emp: 'aaaaaaaa' })
  })

  it('規則 A を越えず、s2 だけ 76 以上で粗い比較が遠い相手は、他の人にも NEAR にもしない', () => {
    const far = scorerWith([40, 40, 80], 31)
    expect(far.prune([shot(1, 1)], false).removed).toEqual([])
    expect(far.nearOthers(1)).toEqual([])
  })

  it('verified でない・規則も厳しい線も越えない相手は何にもしない。印の無い相手は ? で出る', () => {
    expect(scorerWith([80, 80, 90], 0, false).prune([shot(1, 1)], false).removed).toEqual([])
    const low = scorerWith([10, 10, 10], 0)
    low.prune([shot(1, 1)], false)
    expect(low.nearOthers(1)).toEqual([])
    const anon = new VeinEnrollScorer([other(null, 7)], 'A', () => ({ matched: true, scores: [80, 80, 90] }), () => 0)
    expect(anon.prune([shot(1, 1)], false).removed[0]).toMatchObject({ slot: '?', emp: '?' })
    expect(anon.nearOthers(99)).toEqual([])
  })

  it('本人の線 (C) は厳しい線に影響しない: 規則 C だけ越える点数で s2 が 76 未満なら NEAR', () => {
    // (49, 61, 75): A (55/55/75) は越えず、C は越える (49+61+150-150 = 110)。どちらも s2 < 76 なので他の人にはならない
    const c = new VeinEnrollScorer([other(11, 7)], 'C', () => ({ matched: true, scores: [49, 61, 75] }), () => 0)
    expect(c.prune([shot(1, 1)], false).removed).toEqual([])
    expect(c.nearOthers(1)).toHaveLength(1)
    const a = new VeinEnrollScorer([other(11, 7)], 'A', () => ({ matched: true, scores: [49, 61, 75] }), () => 0)
    a.prune([shot(1, 1)], false)
    expect(a.nearOthers(1)).toEqual([])
  })
})

describe('veinEnrollCoarse', () => {
  it('wasm の粗い比較をそのまま返し、出せなければ null', () => {
    wasm.coarse.mockReturnValueOnce(12)
    expect(veinEnrollCoarse(new Uint8Array([1]), new Uint8Array([2]))).toBe(12)
    wasm.coarse.mockReturnValueOnce(undefined as unknown as number)
    expect(veinEnrollCoarse(new Uint8Array([1]), new Uint8Array([2]))).toBeNull()
  })
})

describe('veinEnrollVerify (本物の口を wasm へつなぐ)', () => {
  it('点数と matched を返し、結果の領域は解放する。読めなければ null', () => {
    const free = vi.fn()
    wasm.verifyShot.mockReturnValueOnce({ matched: true, score0: 60, score1: 61, score2: 80, free })
    expect(veinEnrollVerify(new Uint8Array([1]), new Uint8Array([2]))).toEqual({ matched: true, scores: [60, 61, 80] })
    expect(free).toHaveBeenCalledTimes(1)
    wasm.verifyShot.mockReturnValueOnce(undefined)
    expect(veinEnrollVerify(new Uint8Array([1]), new Uint8Array([2]))).toBeNull()
  })
})

describe('composeVeinEnrollRecord', () => {
  it('★ 各枚の先頭の特徴量 (0x448 バイト) を 16 進にして組み直す', async () => {
    wasm.charas.mockImplementation((r: Uint8Array) => new Uint8Array(0x448 * 2).fill(r[0]!))
    wasm.create.mockReturnValue(btoa(String.fromCharCode(1, 2, 3)))
    const out = await composeVeinEnrollRecord([shot(1, 0xAB), shot(2, 0x0C)])
    expect(out).toEqual(new Uint8Array([1, 2, 3]))
    const [hexes, group] = wasm.create.mock.calls.at(-1)!
    expect(group).toBe(0)
    expect(hexes).toHaveLength(2)
    expect(hexes[0]).toBe('ab'.repeat(0x448))
    expect(hexes[1]).toBe('0c'.repeat(0x448))
  })

  it('読めない枚・短すぎる特徴量は投げる', async () => {
    wasm.charas.mockReturnValueOnce(undefined)
    await expect(composeVeinEnrollRecord([shot(1, 1)])).rejects.toThrow('撮った指の記録を読めませんでした')
    wasm.charas.mockReturnValueOnce(new Uint8Array(10))
    await expect(composeVeinEnrollRecord([shot(1, 1)])).rejects.toThrow('撮った指の記録を読めませんでした')
  })
})

describe('screenVeinEnrollOthers', () => {
  it('★ 記録の中で合わない本が 3 本以上の人は外す。2 本以下・読めない記録・1 本入りは残す', () => {
    // 本ごとに印を持つ記録: 印の並びで 1 本入り記録の印を決める (同じ印の本どうしだけ合う)
    const books: Record<number, number[]> = { 1: [5, 5, 5, 5], 2: [5, 5, 5, 6], 3: [5, 6, 7, 8], 4: [5, 6, 7] }
    wasm.charas.mockImplementation((r: Uint8Array) => r[0] === 9 ? undefined : new Uint8Array((books[r[0]!] ?? [r[0]!]).flatMap(t => Array(0x448).fill(t))))
    wasm.create.mockImplementation((hexes: string[]) => btoa(String.fromCharCode(Number.parseInt(hexes[0]!.slice(0, 2), 16))))
    const verify: VeinEnrollVerify = (e, c) => ({ matched: e[0] === c[0], scores: [0, 0, 0] })
    const people = [1, 2, 3, 4, 9, 7].map(tag => other(tag, tag))
    const r = screenVeinEnrollOthers(people, verify)
    // 1: 合わない 0 / 2: 6 の 1 本だけ / 3: 4 本とも / 4: 3 本とも / 9: 読めない / 7: 1 本入り (相手が無く 1 本)
    expect(r.kept.map(o => o.slot)).toEqual([1, 2, 9, 7])
    expect(r.skipped).toBe(2)
  })
})

describe('passesStrictLine (サーバーの passes と同じ厳しい線)', () => {
  const r = (matched: boolean, s2: number) => ({ matched, scores: [80, 80, s2] as [number, number, number] })
  it('★ verified かつ s2 >= 76 かつ粗い比較 <= 30。s2 が届かなければ粗い比較を出さない', () => {
    expect(VEIN_ENROLL_STRICT_S2_MIN).toBe(76)
    expect(VEIN_ENROLL_STRICT_COARSE_MAX).toBe(30)
    const coarse = vi.fn(() => 30)
    expect(passesStrictLine(r(true, 76), coarse)).toBe(true)
    expect(passesStrictLine(r(true, 76), () => 31)).toBe(false)
    expect(passesStrictLine(r(true, 76), () => null)).toBe(false)
    coarse.mockClear()
    expect(passesStrictLine(r(true, 75), coarse)).toBe(false)
    expect(passesStrictLine(r(false, 90), coarse)).toBe(false)
    expect(passesStrictLine(null, coarse)).toBe(false)
    expect(coarse).not.toHaveBeenCalled()
  })
})

describe('median', () => {
  it('空は null、奇数は真ん中、偶数は真ん中 2 つの平均。並べ替えて取る (元は変えない)', () => {
    expect(median([])).toBeNull()
    const xs = [50, 10, 30]
    expect(median(xs)).toBe(30)
    expect(xs).toEqual([50, 10, 30])
    expect(median([40, 10])).toBe(25)
  })
})

describe('veinEnrollOutliers (照合の中央値が他の枚の中央値の中央値より 20 以上大きい枚)', () => {
  it('★ 実例: 1 枚だけ中央値 72、他は 33〜50 → その枚だけ。差の大きい順', () => {
    expect(VEIN_ENROLL_OUTLIER_MARGIN).toBe(20)
    const meds = new Map<number, number | null>([[1, 33], [2, 40], [3, 45], [4, 50], [5, 72], [6, 38]])
    expect(veinEnrollOutliers(meds)).toEqual([{ id: 5, median: 72, excess: 32 }])
    // 2 枚外れる: 差の大きい順
    const two = new Map<number, number | null>([[1, 30], [2, 30], [3, 30], [4, 55], [5, 80], [6, 30]])
    expect(veinEnrollOutliers(two).map(o => o.id)).toEqual([5, 4])
  })
  it('差がちょうど 20 は外れる、19 は外れない。測れない枚 (null) は外れる枚にも比べる相手にもしない。相手が居なければ外れない', () => {
    expect(veinEnrollOutliers(new Map([[1, 30], [2, 30], [3, 50]]))).toEqual([{ id: 3, median: 50, excess: 20 }])
    expect(veinEnrollOutliers(new Map([[1, 30], [2, 30], [3, 49]]))).toEqual([])
    expect(veinEnrollOutliers(new Map<number, number | null>([[1, 30], [2, null], [3, 30], [4, 90]])).map(o => o.id)).toEqual([4])
    expect(veinEnrollOutliers(new Map<number, number | null>([[1, 90], [2, null]]))).toEqual([])
  })
})

describe('照合の撮影での差し替え (Refs ippoan/alc-app-s3#390)', () => {
  /** 粗い比較: `<記録の枚の印>><撮影の印>` → 点数 (無ければ 0。null は出せない) */
  const coarseBy = (table: Record<string, number | null>) => {
    const fn = vi.fn<VeinEnrollCoarse>((e, s) => {
      const v = table[`${e[0]}>${s[0]}`]
      return v === undefined ? 0 : v
    })
    return fn
  }

  it('★ checkMedians: 記録の各枚を登録データ、照合の撮影を撮影にして粗い比較の中央値。同じ組は 1 回だけ計算する。照合の撮影が無ければ null', () => {
    const coarse = coarseBy({ '4>1': 80, '4>2': 60, '4>3': null })
    const scorer = new VeinEnrollScorer([], 'A', bySame, coarse)
    const kept = [shot(1, 1), shot(2, 4)]
    const checks = [shot(7, 1), shot(8, 2), shot(9, 3)]
    expect([...scorer.checkMedians(kept, checks)]).toEqual([[1, 0], [2, 70]])
    expect(coarse.mock.calls.map(([e, s]) => `${e[0]}>${s[0]}`)).toEqual(['1>1', '1>2', '1>3', '4>1', '4>2', '4>3'])
    coarse.mockClear()
    scorer.checkMedians(kept, checks)
    expect(coarse).not.toHaveBeenCalled()
    expect([...scorer.checkMedians(kept, [])]).toEqual([[1, null], [2, null]])
  })

  it('★ swapCandidate: 他の人に厳しい線で当たる撮影 (other)・残す枚と登録用の線で合わない撮影 (loose)・入れても外れる撮影 (out) は使わない', () => {
    // 他の人の記録 (印 3) は印 3 の撮影に厳しい線で当たる。印 5 は本人 (印 1) とゆるい線で合うが、照合の撮影から外れる
    const verify: VeinEnrollVerify = (e, s) => {
      const pair = `${e[0]}>${s[0]}`
      if (e[0] === s[0] || ['1>3', '1>5'].includes(pair)) return { matched: true, scores: [80, 80, 90] }
      return { matched: false, scores: [10, 10, 10] }
    }
    const coarse = coarseBy({ '4>3': 80, '4>2': 80, '5>3': 70, '5>2': 70 })
    const scorer = new VeinEnrollScorer([other(10, 3)], 'A', verify, coarse)
    const kept = [1, 2, 3, 4, 6].map(id => shot(id, 1)).concat([shot(5, 4)])
    // 照合の撮影: 7 = 他の人に当たる (印 3)、8 = 本人と合わない (印 2)、9 = 入れても外れる (印 5)
    const checks = [shot(7, 3), shot(8, 2), shot(9, 5)]
    const r = scorer.swapCandidate(kept, 5, checks)
    expect(r.chosen).toBeNull()
    expect(r.rejected).toEqual([
      { id: 7, reason: 'other', median: null },
      { id: 8, reason: 'loose', median: null },
      { id: 9, reason: 'out', median: 70 },
    ])
    expect(scorer.othersHit(checks[0]!)).toMatchObject({ id: 7, reason: 'other', slot: 10 })
    expect(scorer.othersHit(checks[1]!)).toBeNull()
  })

  it('★ swapCandidate: 合う候補が複数なら、入れた後の中央値が小さいもの。候補以外の照合の撮影が無ければ測れないので使わない', () => {
    const coarse = coarseBy({ '4>1': 80, '6>1': 15 })
    const scorer = new VeinEnrollScorer([], 'A', (e, s) => ({ matched: true, scores: (e[0] === 4 || s[0] === 4) ? [10, 10, 10] : [80, 80, 90] }), coarse)
    const kept = [1, 2, 3, 4, 6].map(id => shot(id, 1)).concat([shot(5, 4)])
    // 7 (印 6): 他の照合の撮影 (印 1) との中央値 15。8 (印 1): 0 → 8 を選ぶ
    const r = scorer.swapCandidate(kept, 5, [shot(7, 6), shot(8, 1), shot(9, 1)])
    expect(r.chosen?.shot.id).toBe(8)
    expect(r.chosen?.median).toBe(0)
    expect(r.rejected).toEqual([])
    // 照合の撮影が 1 枚だけ: その 1 枚を入れると測る撮影が無い
    expect(scorer.swapCandidate(kept, 5, [shot(10, 1)])).toEqual({ chosen: null, rejected: [{ id: 10, reason: 'out', median: null }] })
  })
})

describe('今の記録との比べ (Refs ippoan/alc-app-s3#390)', () => {
  const judge = (passes: number, worst: number | null, total = 3) => ({ passes, worst, total })

  it('★ judgeVeinEnrollRecord: 記録を登録データ、照合の撮影を撮影にして厳しい線で数え、一番悪い粗い比較を出す。測れない回があれば最悪 (null)', () => {
    // 印 1 = 合格 (粗い比較 20)、印 2 = s2 が届かない (粗い比較 10)、印 3 = 粗い比較が線を越える (35)、印 4 = 粗い比較が出せない
    const verify: VeinEnrollVerify = (_e, s) => ({ matched: true, scores: [80, 80, s[0] === 2 ? 70 : 90] })
    const coarse: VeinEnrollCoarse = (_e, s) => ({ 1: 20, 2: 10, 3: 35 } as Record<number, number>)[s[0]!] ?? null
    const record = new Uint8Array([0xDE])
    expect(judgeVeinEnrollRecord(record, [shot(1, 1), shot(2, 2), shot(3, 3)], verify, coarse)).toEqual({ passes: 1, worst: 35, total: 3 })
    expect(judgeVeinEnrollRecord(record, [shot(1, 1), shot(4, 4)], verify, coarse)).toEqual({ passes: 1, worst: null, total: 2 })
    expect(judgeVeinEnrollRecord(record, [], verify, coarse)).toEqual({ passes: 0, worst: null, total: 0 })
  })

  it('judgeVeinEnrollRecord の既定は本物の wasm (偽物) を使う', () => {
    wasm.verifyShot.mockReturnValueOnce({ matched: true, score0: 80, score1: 80, score2: 90, free: () => {} })
    wasm.coarse.mockReturnValueOnce(12)
    expect(judgeVeinEnrollRecord(new Uint8Array([1]), [shot(1, 1)])).toEqual({ passes: 1, worst: 12, total: 1 })
  })

  it('★ betterVeinEnrollJudge: 合格の回数が多い方、同数なら最悪の粗い比較が小さい方。測れない (null) 方は悪い。同じなら良くない', () => {
    expect(betterVeinEnrollJudge(judge(3, 40), judge(2, 10))).toBe(true)
    expect(betterVeinEnrollJudge(judge(2, 10), judge(3, 40))).toBe(false)
    expect(betterVeinEnrollJudge(judge(2, 20), judge(2, 25))).toBe(true)
    expect(betterVeinEnrollJudge(judge(2, 25), judge(2, 20))).toBe(false)
    expect(betterVeinEnrollJudge(judge(2, 25), judge(2, null))).toBe(true)
    expect(betterVeinEnrollJudge(judge(2, null), judge(2, 25))).toBe(false)
    expect(betterVeinEnrollJudge(judge(2, 20), judge(2, 20))).toBe(false)
  })

  it('★ veinEnrollJudgeEnough: 全部合格なら今の記録に関わらず足りる。そうでなければ今の記録より良いときだけ', () => {
    expect(veinEnrollJudgeEnough(judge(3, 30), judge(3, 10))).toBe(true)
    expect(veinEnrollJudgeEnough(judge(2, 10), judge(2, 20))).toBe(true)
    expect(veinEnrollJudgeEnough(judge(2, 20), judge(2, 20))).toBe(false)
    expect(veinEnrollJudgeEnough(judge(1, 10), judge(2, 40))).toBe(false)
  })

  it('ログと画面の形', () => {
    expect(veinEnrollJudgeLog(judge(8, 30, 10))).toBe('8/10:30')
    expect(veinEnrollJudgeLog(judge(0, null, 0))).toBe('0/0:-')
    expect(veinEnrollCompareText({ old: judge(2, 31), next: judge(3, null) })).toBe('照合: 今の記録 2/3 (最悪 31) → 新しい記録 3/3 (最悪 -)')
  })

  describe('rebuildVeinEnrollRecord', () => {
    // 組んだ記録は 0xDE の後に各枚の印が並ぶ。印 7 の枚が入ると照合が s2 70 で落ち、印 8 の枚が入ると粗い比較が 15 に下がる (他は 20)
    // 今の記録 (0xBB) は全部合格で粗い比較 28。本人の枚 (印 1) は 7・8 とゆるい線で合う。他の人 (印 5) は印 5 の撮影に当たる
    const verify: VeinEnrollVerify = (e, s) => {
      if (e[0] === 0xDE) return { matched: true, scores: [80, 80, e.includes(7) ? 70 : 90] }
      if (e[0] === 0xBB) return { matched: true, scores: [80, 80, 80] }
      const tags = [e[0], s[0]].sort().join(',')
      const same = e[0] === s[0] || tags === '1,7' || tags === '1,8'
      return { matched: same, scores: same ? [80, 80, 90] : [10, 10, 10] }
    }
    const coarse: VeinEnrollCoarse = e => e[0] === 0xDE ? (e.includes(8) ? 15 : 20) : e[0] === 0xBB ? 28 : 0
    const baseline = new Uint8Array([0xBB])
    const kept = [1, 2, 3, 4, 5].map(id => shot(id, 1)).concat([shot(6, 7)])
    beforeEach(() => {
      wasm.charas.mockImplementation((r: Uint8Array) => new Uint8Array(0x448).fill(r[0]!))
      wasm.create.mockImplementation((hexes: string[]) => btoa(String.fromCharCode(0xDE, ...hexes.map(h => Number.parseInt(h.slice(0, 2), 16)))))
    })

    it('★ 1 枚ずつ入れ替えて組み直し、足りる組のうち一番良いもの (候補を除いた照合の撮影で、今の記録も同じ撮影で測る)', async () => {
      const scorer = new VeinEnrollScorer([other(10, 5)], 'A', verify, coarse)
      // 候補: 7 (印 1) = 全部合格で 20、8 (印 8) = 全部合格で 15 (一番良い)、9 (印 1) = 20 (8 より良くない)
      const checks = [shot(7, 1), shot(8, 8), shot(9, 1)]
      const r = await rebuildVeinEnrollRecord(scorer, kept, checks, checks, baseline)
      expect(r).not.toBeNull()
      expect(r!.shot.id).toBe(8)
      expect(r!.replaced).toBe(6)
      expect(r!.kept.map(s => s.id)).toEqual([1, 2, 3, 4, 5, 8])
      expect(r!.record).toEqual(new Uint8Array([0xDE, 1, 1, 1, 1, 1, 8]))
      expect(r!.old).toEqual({ passes: 2, worst: 28, total: 2 })
      expect(r!.next).toEqual({ passes: 2, worst: 15, total: 2 })
    })

    it('★ 他の人に当たる候補・本人の枚と合わない候補は使わない。測る照合の撮影が残らない候補も使わない。足りる組が無ければ null', async () => {
      const scorer = new VeinEnrollScorer([other(10, 5)], 'A', verify, coarse)
      // 7 (印 5) = 他の人に当たる、8 (印 2) = 本人の枚と合わない
      const checks = [shot(7, 5), shot(8, 2)]
      expect(await rebuildVeinEnrollRecord(scorer, kept, checks, checks, baseline)).toBeNull()
      // 照合の撮影が 1 枚だけ: それを入れると測る撮影が無い
      expect(await rebuildVeinEnrollRecord(scorer, kept, [shot(9, 1)], [shot(9, 1)], baseline)).toBeNull()
      // 外した撮影 (照合の撮影でない候補) は照合の撮影すべてで測る
      const swapped = shot(10, 1)
      expect((await rebuildVeinEnrollRecord(scorer, kept, [swapped], [shot(9, 1)], baseline))?.shot).toBe(swapped)
    })
  })
})
