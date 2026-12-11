import { describe, it, expect } from 'vitest'
import {
  NOTE_BODY_MAX,
  NOTE_TAGS_MAX,
  NOTE_TAG_LEN_MAX,
  approvalKindLabel,
  approvalText,
  entryCountText,
  fleetGenerationView,
  nativeMarkOf,
  generationHeadText,
  generationNote,
  genLabel,
  isNewerThanServing,
  latestNoteText,
  liveNotes,
  noteInputError,
  onSpotGenerationOf,
  originLabel,
  parseNoteTags,
  pendingOf,
  revokeReasonLabel,
  rollbackTarget,
  servingOf,
  statusLabel,
  wouldLeaveNoApproved,
} from '~/utils/vein-generations'

// 世代の見せ方 (Refs ippoan/alc-app#745)。端末・人はすべて合成値
const g = (n: number, o: Record<string, unknown> = {}) => ({
  id: `g${n}`, generation: n, status: 'approved', origin: 'register', approval_kind: 'auto', registered_device_id: 'dev-1',
  created_at: '2026-12-10T01:00:00Z', approved_at: '2026-12-10T01:05:00Z', revoked_at: null, revoke_reason: null, content_version: 'v',
  entry_count: 6, served_count: 6, record_hash: 'h', trim: null, serving: false, note_count: 0, ...o,
}) as never
const label = (id: string | null) => (id ? `端末-${id}` : '不明')

describe('世代の言い方', () => {
  it('番号・状態・承認の方法・できた経緯・取り消した理由。知らない値はそのまま、無ければ空', () => {
    expect(genLabel(3)).toBe('g3')
    expect(['pending', 'approved', 'revoked', 'x'].map(statusLabel)).toEqual(['承認待ち', '承認済み', '取り消し', 'x'])
    expect(['auto', 'strict_line', 'admin', 'manager', 'migrated', 'y'].map(approvalKindLabel)).toEqual(['自動承認', '厳しい線を通った枚だけなので承認 (判定なし)', '管理者が承認', '運行管理者が承認', '移行', 'y'])
    expect(approvalKindLabel(null)).toBe('')
    expect(['register', 'add_finger', 'grow', 'migrated', 'z'].map(originLabel)).toEqual(['登録', 'この端末の指を足した', '覚えから育てた', '移行', 'z'])
    expect(['manual', 'rollback', 'replaced', 'w'].map(revokeReasonLabel)).toEqual(['手動で取り消し', '1 つ前に戻した', '同じ端末の新しい登録に置き換わった', 'w'])
    expect(revokeReasonLabel(null)).toBe('')
  })

  it('見出しと承認の行 (日本時間)。承認待ちは承認の行が空', () => {
    expect(generationHeadText(g(3), label)).toBe('g3 承認済み ・ 12/10 10:00 登録 ・ 端末-dev-1 ・ 登録')
    expect(generationHeadText(g(1, { registered_device_id: null, origin: 'migrated' }), label)).toBe('g1 承認済み ・ 12/10 10:00 登録 ・ 不明 ・ 移行')
    expect(approvalText(g(3))).toBe('自動承認 12/10 10:05')
    expect(approvalText(g(3, { approval_kind: null }))).toBe('12/10 10:05')
    expect(approvalText(g(4, { status: 'pending', approved_at: null, approval_kind: null }))).toBe('')
  })

  it('枚数: 元の枚数、印が効いていれば「元 → 配る枚数 (外し済み)」、数が分からなければ枚数不明', () => {
    expect(entryCountText(g(1))).toBe('6 枚')
    expect(entryCountText(g(1, { entry_count: null }))).toBe('枚数不明')
    expect(entryCountText(g(1, { trim: { id: 't', removed_indexes: [5, 0], created_at: 'x', created_by_user_id: null }, served_count: 4 }))).toBe('6 → 4 枚 (外し済み 1,6枚目)')
    expect(entryCountText(g(1, { trim: { id: 't', removed_indexes: [1], created_at: 'x', created_by_user_id: null }, served_count: null }))).toBe('6 → 5 枚 (外し済み 2枚目)')
  })
})

describe('配っている世代・承認待ち・1 つ前に戻す', () => {
  const gens = [g(4, { status: 'pending', approval_kind: null, approved_at: null, registered_device_id: 'dev-2' }), g(3, { serving: true }), g(2), g(1, { status: 'revoked', revoke_reason: 'rollback' })]

  it('配っている世代 (serving)・承認待ちの世代・配っている世代より新しいか', () => {
    expect(servingOf(gens)!.generation).toBe(3)
    expect(servingOf([g(1, { status: 'pending' })])).toBeNull()
    expect(pendingOf(gens).map(x => x.generation)).toEqual([4])
    expect(isNewerThanServing(gens[0]!, servingOf(gens))).toBe(true)
    expect(isNewerThanServing(g(2, { status: 'pending' }), servingOf(gens))).toBe(false)
    expect(isNewerThanServing(g(1, { status: 'pending' }), null)).toBe(true)
  })

  it('世代の補足: 承認待ちは使う端末と承認後の姿 / 古いと配られない / 配信中 / 履歴は空 / 取り消しは理由', () => {
    const serving = servingOf(gens)
    expect(generationNote(gens[0]!, serving, label)).toBe('端末-dev-2 だけが使っています (承認すると、この世代を配る端末が g4 になります)')
    expect(generationNote(g(2, { status: 'pending' }), serving, label)).toBe('最新の承認済みの世代 (g3) より古いので、承認しても配られません')
    expect(generationNote(gens[1]!, serving, label)).toBe('全体の最新として配っています')
    expect(generationNote(gens[2]!, serving, label)).toBe('')
    expect(generationNote(gens[3]!, serving, label)).toBe('1 つ前に戻した')
  })

  it('1 つ前に戻す: 承認済みが 2 つ以上のときだけ (取り消す世代・戻し先)。最後の 1 つの取り消しは allow_empty の対象', () => {
    expect(rollbackTarget(gens)).toEqual({ revoke: gens[1], to: gens[2] })
    expect(rollbackTarget([gens[0]!, gens[1]!])).toBeNull()
    expect(rollbackTarget([])).toBeNull()
    expect(wouldLeaveNoApproved([gens[0]!, gens[1]!], gens[1]!)).toBe(true)
    expect(wouldLeaveNoApproved(gens, gens[1]!)).toBe(false)
    expect(wouldLeaveNoApproved(gens, gens[0]!)).toBe(false)
  })
})

describe('備考', () => {
  const note = (body: string, retracted_at: string | null = null) => ({ id: body, body, tags: [], created_at: 'x', retracted_at }) as never

  it('タグ: 読点・カンマ・空白で区切り、空と重複を除く', () => {
    expect(parseNoteTags('中指, 光、 中指  暗い')).toEqual(['中指', '光', '暗い'])
    expect(parseNoteTags('  ')).toEqual([])
  })

  it('入力の検査: 空・長すぎる本文・タグの数と長さ (サーバーと同じ上限)。通れば null', () => {
    expect(noteInputError('  ', [])).toBe('備考を書いてください')
    expect(noteInputError('あ'.repeat(NOTE_BODY_MAX + 1), [])).toBe('備考は 1000 文字までです')
    expect(noteInputError('あ'.repeat(NOTE_BODY_MAX), [])).toBeNull()
    expect(noteInputError('x', Array.from({ length: NOTE_TAGS_MAX + 1 }, (_, i) => `t${i}`))).toBe('タグは 10 個までです')
    expect(noteInputError('x', ['a'.repeat(NOTE_TAG_LEN_MAX + 1)])).toBe('タグは 1 つ 32 文字までです')
    expect(noteInputError('x', ['a'.repeat(NOTE_TAG_LEN_MAX)])).toBeNull()
  })

  it('取り下げていない備考と、最新の 1 行 (改行はそろえ、長ければ 40 字で切る)', () => {
    expect(liveNotes(undefined)).toEqual([])
    expect(liveNotes([note('a'), note('b', 'x')]).map(n => n.body)).toEqual(['a'])
    expect(latestNoteText(undefined)).toBeNull()
    expect(latestNoteText([note('a', 'x')])).toBeNull()
    expect(latestNoteText([note('古い'), note('新しい\n備考'), note('取り下げ', 'x')])).toBe('新しい 備考')
    expect(latestNoteText([note('あ'.repeat(41))])).toBe(`${'あ'.repeat(40)}…`)
    expect(latestNoteText([note('あ'.repeat(40))])).toBe('あ'.repeat(40))
  })
})

describe('その場で撮った記録の判定 (onSpotGenerationOf)', () => {
  const gens = [g(3, { record_hash: 'h3', registered_device_id: 'dev-1' }), g(2, { record_hash: 'h2', registered_device_id: 'alarm:0123456789abcdef' }), g(1, { record_hash: 'h1', registered_device_id: 'dev-9' })]
  const d = (state: string, record_hash: string | null, device_id = 'dev-1', generation = 3) => ({ device_id, generation, sync: { state, record_hash } }) as never

  it('古い (stale) 報告の hash が、その端末で登録した別の世代の hash と同じなら、その世代の番号', () => {
    expect(onSpotGenerationOf(d('stale', 'h2', 'alarm-0123456789abcdef'), gens)).toBe(2)
  })

  it('当たらない: 他の端末の世代・配っている世代と同じ・知らない hash・報告なし・済み・世代の一覧なし', () => {
    expect(onSpotGenerationOf(d('stale', 'h1'), gens)).toBeNull()
    expect(onSpotGenerationOf(d('stale', 'h3'), gens)).toBeNull()
    expect(onSpotGenerationOf(d('stale', 'zz'), gens)).toBeNull()
    expect(onSpotGenerationOf(d('stale', null), gens)).toBeNull()
    expect(onSpotGenerationOf(d('synced', 'h2', 'alarm-0123456789abcdef'), gens)).toBeNull()
    expect(onSpotGenerationOf(d('stale', 'h2'), undefined)).toBeNull()
  })
})

describe('端末の指静脈のタブの枠の世代 (fleetGenerationView)', () => {
  it('世代なし (古い報告) は空。承認待ち・配っている世代が分からないときは番号だけ。同じなら ok、違えば その場の記録は「N」・そうでなければ ⚠', () => {
    expect(fleetGenerationView({ approved: true }, 3)).toEqual({ text: '', tone: 'none' })
    expect(fleetGenerationView({ approved: false, generation: 4 }, 3)).toEqual({ text: 'g4', tone: 'none' })
    expect(fleetGenerationView({ approved: true, generation: 4 }, undefined)).toEqual({ text: 'g4', tone: 'none' })
    expect(fleetGenerationView({ approved: true, generation: 3 }, 3)).toEqual({ text: 'g3', tone: 'ok' })
    expect(fleetGenerationView({ approved: true, generation: 2, native: true }, 3)).toEqual({ text: 'g2N (配っているのは g3。その場で撮った記録を使用中)', tone: 'on-spot' })
    expect(fleetGenerationView({ approved: true, generation: 2 }, 3)).toEqual({ text: 'g2 ⚠ 配っているのは g3', tone: 'warn' })
  })
})

describe('N の判定 (nativeMarkOf、端末の報告の native の印を優先)', () => {
  const gens = [g(3, { record_hash: 'h3', registered_device_id: 'dev-1' }), g(2, { record_hash: 'h2', registered_device_id: 'dev-1' })]
  const d = (state: string, record_hash: string | null, generation = 3) => ({ device_id: 'dev-1', generation, sync: { state, record_hash } }) as never

  it('印あり: そろっていても N (世代なし)。食い違い (stale) なら端末が持つ世代、世代の報告が無ければ hash で補う', () => {
    expect(nativeMarkOf(d('synced', 'h3'), gens, { native: true, generation: 3 })).toEqual({ native: true, generation: null })
    expect(nativeMarkOf(d('stale', 'zz'), gens, { native: true, generation: 2 })).toEqual({ native: true, generation: 2 })
    expect(nativeMarkOf(d('stale', 'h2'), gens, { native: true })).toEqual({ native: true, generation: 2 })
    expect(nativeMarkOf(d('stale', 'zz'), gens, { native: true })).toEqual({ native: true, generation: null })
    expect(nativeMarkOf(d('stale', 'zz'), gens, { native: true, generation: 3 })).toEqual({ native: true, generation: null })
  })

  it('印なし: 報告 hash が登録した世代と同じときだけ N (食い違い)。そうでなければ N でない', () => {
    expect(nativeMarkOf(d('stale', 'h2'), gens, undefined)).toEqual({ native: true, generation: 2 })
    expect(nativeMarkOf(d('stale', 'zz'), gens, { generation: 3 })).toEqual({ native: false, generation: null })
    expect(nativeMarkOf(d('synced', 'h3'), gens, undefined)).toEqual({ native: false, generation: null })
  })

  it('端末の指静脈のタブ: そろっている native は g9N (緑)', () => {
    expect(fleetGenerationView({ approved: true, generation: 9, native: true }, 9)).toEqual({ text: 'g9N', tone: 'ok' })
  })
})
