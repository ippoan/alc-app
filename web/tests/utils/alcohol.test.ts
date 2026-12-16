import { describe, it, expect } from 'vitest'
import { readAlcohol, alcoholResultFromDevice, toAlcoholReading, alcoholResultLabel, alcoholResultClass, alcoholTone, punchTenkoOf, punchTimeSourceOf, MEASUREMENT_STALE_AFTER_MS, measurementInterruptedLabel } from '~/utils/alcohol'

describe('alcoholResultFromDevice', () => {
  it('normal で値 > 0 → over', () => {
    expect(alcoholResultFromDevice('normal', 0.19)).toBe('over')
    expect(alcoholResultFromDevice('normal', 0.001)).toBe('over')
  })

  it('normal で値 0 → normal', () => {
    expect(alcoholResultFromDevice('normal', 0)).toBe('normal')
  })

  it('NaN は検知にしない → normal', () => {
    expect(alcoholResultFromDevice('normal', Number.NaN)).toBe('normal')
  })

  it('over・error はそのまま', () => {
    expect(alcoholResultFromDevice('over', 0.5)).toBe('over')
    expect(alcoholResultFromDevice('over', 0)).toBe('over')
    expect(alcoholResultFromDevice('error', 0)).toBe('error')
    expect(alcoholResultFromDevice('error', 0.2)).toBe('error')
  })
})

describe('readAlcohol', () => {
  it('機体の payload を読む — 正常 (normal) でも値が 0 より上なら over (検知) に倒す', () => {
    expect(readAlcohol({ type: 'alcohol', value: 0.15, unit: 'mg/L', result: 'normal', use_count: 42 }))
      .toEqual({ value: 0.15, result: 'over', useCount: 42 })
    expect(readAlcohol({ value: 0.19, result: 'normal' })?.result).toBe('over')
  })

  it('正常 (normal) で値 0 は normal のまま', () => {
    expect(readAlcohol({ value: 0, result: 'normal', use_count: 1 }))
      .toEqual({ value: 0, result: 'normal', useCount: 1 })
  })

  it('値が無い正常 (normal) は normal のまま', () => {
    expect(readAlcohol({ result: 'normal' }))
      .toEqual({ value: null, result: 'normal', useCount: null })
  })

  it('超過 (over) も読む', () => {
    expect(readAlcohol({ value: 0.5, result: 'over', use_count: 1 }))
      .toEqual({ value: 0.5, result: 'over', useCount: 1 })
  })

  it('吹込不良 (error) — value は 0.000 固定でもそのまま返す (呼び出し側が result で判定する)', () => {
    expect(readAlcohol({ value: 0, result: 'error', use_count: 3 }))
      .toEqual({ value: 0, result: 'error', useCount: 3 })
  })

  it('use_count が無い → useCount は null', () => {
    expect(readAlcohol({ value: 0, result: 'normal' }))
      .toEqual({ value: 0, result: 'normal', useCount: null })
  })

  it('value も result も無い → null', () => {
    expect(readAlcohol({ use_count: 1 })).toBeNull()
  })

  it('payload が object でない → null', () => {
    expect(readAlcohol('not an object')).toBeNull()
    expect(readAlcohol(123)).toBeNull()
    expect(readAlcohol(null)).toBeNull()
    expect(readAlcohol(undefined)).toBeNull()
  })

  it('value / result の型が違う → null 扱い (壊れた行を測定値として拾わない)', () => {
    expect(readAlcohol({ value: 'not a number', result: 123 })).toBeNull()
  })
})

describe('toAlcoholReading', () => {
  it('readAlcohol の戻りから AlcoholReading を組む', () => {
    const reading = toAlcoholReading({ value: 0.15, result: 'normal', useCount: 42 })
    expect(reading).not.toBeNull()
    expect(reading!.value).toBe(0.15)
    expect(reading!.unit).toBe('mg/L')
    expect(reading!.result).toBe('normal')
    expect(reading!.useCount).toBe(42)
    expect(reading!.measuredAt).toBeInstanceOf(Date)
  })

  it('吹込不良 (error) — value 欠落は 0 に倒す', () => {
    const reading = toAlcoholReading({ value: null, result: 'error', useCount: 3 })
    expect(reading).toEqual(expect.objectContaining({ value: 0, result: 'error', useCount: 3 }))
  })

  it('use_count 欠落 (useCount: null) は 0 に倒す', () => {
    const reading = toAlcoholReading({ value: 0.1, result: 'normal', useCount: null })
    expect(reading!.useCount).toBe(0)
  })

  it('result が無い (null) → null', () => {
    expect(toAlcoholReading(null)).toBeNull()
    expect(toAlcoholReading({ value: 0.1, result: null, useCount: 1 })).toBeNull()
  })
})

describe('alcoholTone', () => {
  it('normal は値 0 で緑、0 より上で赤 (検知)', () => {
    expect(alcoholTone('normal', 0)).toBe('green')
    expect(alcoholTone('normal', 0.01)).toBe('red')
  })

  it('over は赤、error は黄、未知の値は赤', () => {
    expect(alcoholTone('over', 0.5)).toBe('red')
    expect(alcoholTone('error', 0)).toBe('yellow')
    expect(alcoholTone('unknown', 0)).toBe('red')
  })

  it('遠隔点呼の pass は normal と同じ (値 0 で緑、0 より上で赤)、fail は赤', () => {
    expect(alcoholTone('pass', 0)).toBe('green')
    expect(alcoholTone('pass', 0.01)).toBe('red')
    expect(alcoholTone('fail', 0)).toBe('red')
  })
})

describe('alcoholResultLabel', () => {
  it('normal は値 0 なら「正常」、0 より上なら「検知」', () => {
    expect(alcoholResultLabel('normal', 0)).toBe('正常')
    expect(alcoholResultLabel('normal', 0.12)).toBe('検知')
  })

  it('over / error は値によらず固定 (over は「検知」)', () => {
    expect(alcoholResultLabel('over', 0.5)).toBe('検知')
    expect(alcoholResultLabel('error', 0)).toBe('測定エラー')
  })

  it('未知の値はそのまま返す', () => {
    expect(alcoholResultLabel('unknown', 0)).toBe('unknown')
  })

  it('遠隔点呼の pass は値 0 なら「正常」、0 より上なら「検知」。fail は「検知」', () => {
    expect(alcoholResultLabel('pass', 0)).toBe('正常')
    expect(alcoholResultLabel('pass', 0.01)).toBe('検知')
    expect(alcoholResultLabel('fail', 0.2)).toBe('検知')
  })
})

describe('alcoholResultClass', () => {
  it('normal は値 0 で緑、0 より上で赤', () => {
    expect(alcoholResultClass('normal', 0)).toBe('bg-green-100 text-green-800')
    expect(alcoholResultClass('normal', 0.01)).toBe('bg-red-100 text-red-800')
  })

  it('error は黄、over は赤', () => {
    expect(alcoholResultClass('error', 0)).toBe('bg-yellow-100 text-yellow-800')
    expect(alcoholResultClass('over', 0.5)).toBe('bg-red-100 text-red-800')
  })

  it('未知の値は赤', () => {
    expect(alcoholResultClass('unknown', 0)).toBe('bg-red-100 text-red-800')
  })

  it('遠隔点呼の pass は値 0 で緑・0 より上で赤、fail は赤', () => {
    expect(alcoholResultClass('pass', 0)).toBe('bg-green-100 text-green-800')
    expect(alcoholResultClass('pass', 0.01)).toBe('bg-red-100 text-red-800')
    expect(alcoholResultClass('fail', 0)).toBe('bg-red-100 text-red-800')
  })
})

describe('punchTimeSourceOf (打刻日時の出どころ)', () => {
  it('端末の時計は「端末」、受信の時刻は「受信」。返さない backend では出さない', () => {
    expect(punchTimeSourceOf({ punched_at_source: 'device' })?.label).toBe('端末')
    expect(punchTimeSourceOf({ punched_at_source: 'received' })).toEqual({
      label: '受信',
      title: 'サーバが受け取った時刻 (画面からの打刻、または端末の時計が合う前の打刻)',
    })
    expect(punchTimeSourceOf({ punched_at_source: null })).toBeNull()
    expect(punchTimeSourceOf({})).toBeNull()
  })
})

describe('punchTenkoOf (打刻に結ばれた点呼、Refs ippoan/alc-app#436)', () => {
  const MID = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'

  it('結ばれていない行 (measurement_id が null / 欠落) は null', () => {
    expect(punchTenkoOf({ measurement_id: null })).toBeNull()
    expect(punchTenkoOf({})).toBeNull()
  })

  it('値 0 の正常は緑の「正常」、値は 0.0 mg/L (0 だけ 1 桁)', () => {
    expect(punchTenkoOf({ measurement_id: MID, alcohol_level: 0, result: 'normal', tenko_recorded: true })).toEqual({
      typeLabel: null,
      methodLabel: '点呼',
      statusLabel: null,
      statusCls: null,
      alcohol: { label: '正常', cls: 'bg-green-100 text-green-800', value: '0.0 mg/L' },
    })
  })

  it('0 より上は赤の「検知」', () => {
    expect(punchTenkoOf({ measurement_id: MID, alcohol_level: 0.05, result: 'normal' })).toEqual({
      typeLabel: null,
      methodLabel: '点呼',
      statusLabel: null,
      statusCls: null,
      alcohol: { label: '検知', cls: 'bg-red-100 text-red-800', value: '0.050 mg/L' },
    })
  })

  it('吹込不良 (error) は値を出さない', () => {
    expect(punchTenkoOf({ measurement_id: MID, alcohol_level: 0, result: 'error' })?.alcohol).toEqual({
      label: '測定エラー',
      cls: 'bg-yellow-100 text-yellow-800',
      value: null,
    })
  })

  it('結果が無い (測定中) なら alcohol は null。確定待ちは tenko_recorded が false のときだけ', () => {
    expect(punchTenkoOf({ measurement_id: MID, alcohol_level: null, result: null, tenko_recorded: false })).toEqual({
      typeLabel: null,
      methodLabel: '点呼',
      statusLabel: '確定待ち',
      statusCls: 'text-gray-500',
      alcohol: null,
    })
  })

  it('tenko_recorded が null / 欠落 (サーバがまだ返さない) なら確定待ちと言わない', () => {
    expect(punchTenkoOf({ measurement_id: MID, tenko_recorded: null })?.statusLabel).toBeNull()
    expect(punchTenkoOf({ measurement_id: MID })?.statusLabel).toBeNull()
  })

  it('区分は tenko_method から、末尾の「点呼」を外す (IT点呼 を対面で確定した回は「対面」)', () => {
    const label = (tenko_method: string, manager_judgment_method: string | null = null) =>
      punchTenkoOf({ measurement_id: MID, tenko_method, manager_judgment_method })?.methodLabel
    expect(label('IT点呼')).toBe('IT')
    expect(label('IT点呼', 'it')).toBe('IT')
    expect(label('IT点呼', 'in_person')).toBe('対面')
    expect(label('遠隔点呼')).toBe('遠隔')
    expect(label('自動点呼')).toBe('自動')
    expect(label('通常点呼')).toBe('通常')
  })

  it('状態は tenko_status から: 済は出さず、判定待ち・中止・点呼中 (途中)。状態があれば tenko_recorded は見ない', () => {
    const status = (tenko_status: string) =>
      punchTenkoOf({ measurement_id: MID, tenko_status, tenko_recorded: true })?.statusLabel
    expect(status('completed')).toBeNull()
    expect(status('judgment_pending')).toBe('判定待ち')
    expect(status('cancelled')).toBe('中止')
    expect(status('interrupted')).toBe('中止')
    expect(status('alcohol_testing')).toBe('点呼中')
  })

  it('種別は pre_operation → 業前、post_operation → 業後、それ以外・無しは null', () => {
    const type = (tenko_type?: string | null) => punchTenkoOf({ measurement_id: MID, tenko_type })?.typeLabel
    expect(type('pre_operation')).toBe('業前')
    expect(type('post_operation')).toBe('業後')
    expect(type('normal')).toBeNull()
    expect(type(null)).toBeNull()
    expect(type()).toBeNull()
  })

  it('0 より上の値は 3 桁のまま (0.0 に丸めない)', () => {
    expect(punchTenkoOf({ measurement_id: MID, alcohol_level: 0.04, result: 'normal' })?.alcohol?.value).toBe('0.040 mg/L')
  })

  it('添え書きの色: 中止は赤いバッジ、それ以外の添え書きは灰、添え書きが無ければ null', () => {
    const cls = (p: Parameters<typeof punchTenkoOf>[0]) => punchTenkoOf({ measurement_id: MID, ...p })?.statusCls
    expect(cls({ tenko_status: 'cancelled' })).toBe('rounded font-medium bg-red-100 text-red-800')
    expect(cls({ tenko_status: 'interrupted' })).toBe('rounded font-medium bg-red-100 text-red-800')
    expect(cls({ tenko_status: 'judgment_pending' })).toBe('text-gray-500')
    expect(cls({ tenko_status: 'alcohol_testing' })).toBe('text-gray-500')
    expect(cls({ measurement_status: 'interrupted', measurement_interrupt_reason: 'cancel' })).toBe('text-gray-500')
    expect(cls({ measurement_status: 'started', punched_at: new Date().toISOString() })).toBe('text-gray-500')
    expect(cls({ tenko_status: 'completed' })).toBeNull()
    expect(cls({ tenko_recorded: true })).toBeNull()
  })

  it('判定はあるが値が無い行は値を出さない (色は値 0 として決める)', () => {
    expect(punchTenkoOf({ measurement_id: MID, result: 'over' })?.alcohol).toEqual({
      label: '検知',
      cls: 'bg-red-100 text-red-800',
      value: null,
    })
  })
})

describe('punchTenkoOf の測定の中断 (Refs ippoan/alc-app#857)', () => {
  const MID = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
  const PUNCHED = '2026-01-01T00:00:00Z'
  const T0 = new Date(PUNCHED).getTime()
  const label = (p: Parameters<typeof punchTenkoOf>[0], now = T0) => punchTenkoOf({ measurement_id: MID, ...p }, now)?.statusLabel

  it('点呼のセッションの状態が先 (測定が中断でも tenko_status の表示のまま。点呼の interrupted は「中止」)', () => {
    expect(label({ tenko_status: 'interrupted', measurement_status: 'interrupted', measurement_interrupt_reason: 'cancel' })).toBe('中止')
    expect(label({ tenko_status: 'completed', measurement_status: 'started', punched_at: PUNCHED }, T0 + MEASUREMENT_STALE_AFTER_MS * 2)).toBeNull()
  })

  it('測定が中断ならやめ方を添える (やめ方が無ければ「中断」だけ)', () => {
    expect(label({ measurement_status: 'interrupted', measurement_interrupt_reason: 'cancel', tenko_recorded: false })).toBe('中断 (キャンセル)')
    expect(label({ measurement_status: 'interrupted', measurement_interrupt_reason: 'left', tenko_recorded: false })).toBe('中断 (画面を離れた)')
    expect(label({ measurement_status: 'interrupted', measurement_interrupt_reason: null })).toBe('中断')
    expect(label({ measurement_status: 'interrupted' })).toBe('中断')
  })

  it('測定が始まったままなら、打刻から 10 分以内は「測定中」、過ぎたら「中断」', () => {
    const started = { measurement_status: 'started' as const, punched_at: PUNCHED, tenko_recorded: false }
    expect(label(started, T0)).toBe('測定中')
    expect(label(started, T0 + MEASUREMENT_STALE_AFTER_MS)).toBe('測定中')
    expect(label(started, T0 + MEASUREMENT_STALE_AFTER_MS + 1)).toBe('中断')
  })

  it('打刻の時刻が無い行は経過が測れないので「測定中」', () => {
    expect(label({ measurement_status: 'started' }, T0 + MEASUREMENT_STALE_AFTER_MS * 10)).toBe('測定中')
  })

  it('測定が完了・欄が欠落 (古い backend) なら今どおり (tenko_recorded が false のときだけ確定待ち)', () => {
    expect(label({ measurement_status: 'completed', tenko_recorded: false })).toBe('確定待ち')
    expect(label({ measurement_status: null, tenko_recorded: false })).toBe('確定待ち')
    expect(label({ tenko_recorded: false, punched_at: PUNCHED }, T0 + MEASUREMENT_STALE_AFTER_MS * 10)).toBe('確定待ち')
    expect(label({ measurement_status: 'completed', tenko_recorded: true })).toBeNull()
  })

  it('「今」を渡さなければ現在時刻で測る', () => {
    expect(punchTenkoOf({ measurement_id: MID, measurement_status: 'started', punched_at: new Date().toISOString() })?.statusLabel).toBe('測定中')
  })
})

describe('measurementInterruptedLabel (Refs ippoan/alc-app#857)', () => {
  it('やめ方ごとの語。無い・知らない値は「中断」だけ', () => {
    expect(measurementInterruptedLabel('cancel')).toBe('中断 (キャンセル)')
    expect(measurementInterruptedLabel('left')).toBe('中断 (画面を離れた)')
    expect(measurementInterruptedLabel(null)).toBe('中断')
    expect(measurementInterruptedLabel(undefined)).toBe('中断')
    expect(measurementInterruptedLabel('unknown')).toBe('中断')
  })
})
