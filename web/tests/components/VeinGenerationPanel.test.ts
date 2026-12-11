import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import VeinGenerationPanel from '~/components/VeinGenerationPanel.vue'

// 人ごとのタブの世代の一覧 (Refs ippoan/alc-app#745)。端末・人はすべて合成値
const g = (n: number, o: Record<string, unknown> = {}) => ({
  id: `g${n}`, generation: n, status: 'approved', origin: 'register', approval_kind: 'auto', registered_device_id: 'dev-1',
  created_at: '2026-12-10T01:00:00Z', approved_at: '2026-12-10T01:05:00Z', revoked_at: null, revoke_reason: null, content_version: 'v',
  entry_count: 6, served_count: 6, record_hash: 'h', trim: null, serving: false, note_count: 0, ...o,
}) as never
const note = (id: string, body: string, o: Record<string, unknown> = {}) => ({ id, generation_id: 'g3', employee_id: 'e', generation: 3, body, tags: [], author_user_id: 'u', created_at: '2026-12-11T01:10:00Z', retracted_at: null, retracted_by_user_id: null, ...o }) as never

const GENS = [
  g(4, { status: 'pending', approval_kind: null, approved_at: null, registered_device_id: 'dev-2' }),
  g(3, { serving: true, note_count: 2 }),
  g(2),
  g(1, { status: 'revoked', revoked_at: '2026-12-10T05:00:00Z', revoke_reason: 'rollback' }),
]
const label = (id: string | null) => (id ? `端末-${id}` : '不明')

async function mountPanel(props: Record<string, unknown> = {}) {
  return mountSuspended(VeinGenerationPanel, { props: { name: '試験 太郎', generations: GENS, notes: {}, deviceLabel: label, busy: false, ...props } })
}
const find = (w: Awaited<ReturnType<typeof mountPanel>>, id: string) => w.find(`[data-testid="${id}"]`)

describe('VeinGenerationPanel', () => {
  it('★ 新しい順に世代を出す: 番号と配信中・状態・承認の方法・登録した端末と時刻・枚数・補足・取り消しの時刻', async () => {
    const w = await mountPanel()
    const gens = w.findAll('[data-testid="vgp-gen"]')
    expect(gens.map(x => x.find('[data-testid="vgp-badge"]').text())).toEqual(['g4', 'g3 配信中', 'g2', 'g1'])
    expect(gens[0]!.find('[data-testid="vgp-head"]').text()).toBe('g4 承認待ち ・ 12/10 10:00 登録 ・ 端末-dev-2 ・ 登録')
    expect(gens[0]!.find('[data-testid="vgp-approval"]').exists()).toBe(false)
    expect(gens[0]!.find('[data-testid="vgp-note"]').text()).toBe('端末-dev-2 だけが使っています (承認すると、この世代を配る端末が g4 になります)')
    expect(gens[1]!.find('[data-testid="vgp-approval"]').text()).toBe('自動承認 12/10 10:05')
    expect(gens[1]!.find('[data-testid="vgp-count"]').text()).toBe('6 枚')
    expect(gens[1]!.find('[data-testid="vgp-note"]').text()).toBe('全体の最新として配っています')
    expect(gens[2]!.find('[data-testid="vgp-note"]').exists()).toBe(false)
    expect(gens[3]!.find('[data-testid="vgp-revoked"]').text()).toBe('12/10 14:00 に取り消し')
    expect(gens[3]!.find('[data-testid="vgp-note"]').text()).toBe('1 つ前に戻した')
    expect(gens[0]!.find('[data-testid="vgp-revoked"]').exists()).toBe(false)
  })

  it('★ 状態ごとのボタン: 承認待ち = 承認する・取り消す / 承認済み = 取り消す / 取り消し = 承認し直す (取り消しに「取り消す」は無い)。備考を書くは全部に', async () => {
    const w = await mountPanel()
    const gens = w.findAll('[data-testid="vgp-gen"]')
    const names = (i: number) => ['vgp-approve', 'vgp-reapprove', 'vgp-revoke', 'vgp-note-open'].filter(t => gens[i]!.find(`[data-testid="${t}"]`).exists())
    expect(names(0)).toEqual(['vgp-approve', 'vgp-revoke', 'vgp-note-open'])
    expect(names(1)).toEqual(['vgp-revoke', 'vgp-note-open'])
    expect(names(3)).toEqual(['vgp-reapprove', 'vgp-note-open'])
    expect(w.find<HTMLButtonElement>('[data-testid="vgp-approve"]').element.disabled).toBe(false)
    expect((await mountPanel({ busy: true })).find<HTMLButtonElement>('[data-testid="vgp-approve"]').element.disabled).toBe(true)
  })

  it('★ 承認は確認なしで送る。取り消しは確認 (配っている世代なら 1 つ前に書き直される旨) の後に送り、やめるで送らない', async () => {
    const w = await mountPanel()
    await w.findAll('[data-testid="vgp-approve"]')[0]!.trigger('click')
    expect(w.emitted('approve')![0]![0]).toMatchObject({ id: 'g4' })
    // 配っている世代 (g3) の取り消し
    await w.findAll('[data-testid="vgp-revoke"]')[1]!.trigger('click')
    expect(find(w, 'vgp-confirm').text()).toContain('g3 を取り消します (その世代を配っていた端末が 1 つ前の承認済みの世代に書き直されます)')
    await find(w, 'vgp-confirm-cancel').trigger('click')
    expect(find(w, 'vgp-confirm').exists()).toBe(false)
    expect(w.emitted('revoke')).toBeUndefined()
    await w.findAll('[data-testid="vgp-revoke"]')[1]!.trigger('click')
    await find(w, 'vgp-confirm-ok').trigger('click')
    expect(w.emitted('revoke')![0]).toEqual([expect.objectContaining({ id: 'g3' }), false])
    // 承認待ち (g4) の取り消しは「配っている」の注記なし
    await w.findAll('[data-testid="vgp-revoke"]')[0]!.trigger('click')
    expect(find(w, 'vgp-confirm').text()).toContain('g4 を取り消します取り消すやめる')
  })

  it('★ 承認済みの最後の世代の取り消しは警告を出し、allow_empty を付けて送る', async () => {
    const w = await mountPanel({ generations: [g(2, { serving: true })] })
    await find(w, 'vgp-revoke').trigger('click')
    expect(find(w, 'vgp-confirm').text()).toContain('承認済みの最後の世代です。取り消すと全端末から 試験 太郎 さんの指静脈が消え')
    await find(w, 'vgp-confirm-ok').trigger('click')
    expect(w.emitted('revoke')![0]).toEqual([expect.objectContaining({ id: 'g2' }), true])
  })

  it('★ 取り消した世代の承認し直しは確認を出す (配っている世代より古ければ配られない旨)。承認すると emit する', async () => {
    const w = await mountPanel()
    await find(w, 'vgp-reapprove').trigger('click')
    expect(find(w, 'vgp-confirm').text()).toContain('g1 を承認し直します (g3 より古いので、承認しても配られません)')
    expect(find(w, 'vgp-confirm-ok').text()).toBe('承認し直す')
    await find(w, 'vgp-confirm-ok').trigger('click')
    expect(w.emitted('approve')![0]![0]).toMatchObject({ id: 'g1' })
    // 配っている世代が無い (全部取り消し) ときは注記なし
    const none = await mountPanel({ generations: [g(1, { status: 'revoked', revoke_reason: 'manual' })] })
    await find(none, 'vgp-reapprove').trigger('click')
    expect(find(none, 'vgp-confirm').text()).toContain('g1 を承認し直します承認し直すやめる')
  })

  it('★ 1 つ前に戻す: 承認済みが 2 つ以上のときだけ出し、戻し先の番号を見せ、確認の後に emit する', async () => {
    const w = await mountPanel()
    expect(find(w, 'vgp-rollback').text()).toBe('1 つ前 (g2) に戻す')
    await find(w, 'vgp-rollback').trigger('click')
    expect(find(w, 'vgp-rollback-confirm').text()).toContain('g3 を取り消し、g2 に戻します')
    await find(w, 'vgp-rollback-cancel').trigger('click')
    expect(find(w, 'vgp-rollback-confirm').exists()).toBe(false)
    expect(w.emitted('rollback')).toBeUndefined()
    await find(w, 'vgp-rollback').trigger('click')
    await find(w, 'vgp-rollback-ok').trigger('click')
    expect(w.emitted('rollback')).toHaveLength(1)
    const single = await mountPanel({ generations: [g(2, { serving: true })] })
    expect(find(single, 'vgp-rollback').exists()).toBe(false)
  })

  it('世代が無ければ「世代がありません」', async () => {
    expect(find(await mountPanel({ generations: [] }), 'vgp-none').text()).toBe('世代がありません')
  })

  it('★ 備考: 件数と最新の 1 行を出し、開くと全件 (タグ・時刻・取り下げ済みは打ち消し)。取り下げは emit', async () => {
    const notes = { g3: [note('n1', '光が通りにくい指', { tags: ['光', '中指'] }), note('n2', '書き間違い', { retracted_at: '2026-12-11T01:12:00Z' }), note('n3', '薬指で登録')] }
    const w = await mountPanel({ notes })
    expect(find(w, 'vgp-notes-summary').text()).toContain('備考 2 件')
    expect(find(w, 'vgp-notes-latest').text()).toBe(': 薬指で登録')
    expect(find(w, 'vgp-notes-list').exists()).toBe(false)
    await find(w, 'vgp-notes-toggle').trigger('click')
    const items = w.findAll('[data-testid="vgp-note-item"]')
    expect(items).toHaveLength(3)
    expect(items[0]!.text()).toContain('[光 / 中指]')
    expect(items[0]!.text()).toContain('12/11 10:10 管理者')
    expect(items[1]!.find('[data-testid="vgp-note-retracted"]').text()).toBe('(取り下げ済み 12/11 10:12)')
    expect(items[1]!.find('[data-testid="vgp-note-retract"]').exists()).toBe(false)
    await items[0]!.find('[data-testid="vgp-note-retract"]').trigger('click')
    expect(w.emitted('retractNote')![0]![0]).toMatchObject({ id: 'n1' })
    expect(find(w, 'vgp-notes-toggle').text()).toBe('閉じる')
    await find(w, 'vgp-notes-toggle').trigger('click')
    expect(find(w, 'vgp-notes-list').exists()).toBe(false)
    // 備考が無い世代には件数の行を出さない
    expect(w.findAll('[data-testid="vgp-gen"]')[0]!.find('[data-testid="vgp-notes-summary"]').exists()).toBe(false)
  })

  it('備考が取れていない世代 (件数だけ分かる) を開いても、一覧は空のまま壊れない', async () => {
    const w = await mountPanel({ generations: [g(3, { serving: true, note_count: 1 })], notes: {} })
    expect(find(w, 'vgp-notes-latest').exists()).toBe(false)
    await find(w, 'vgp-notes-toggle').trigger('click')
    expect(w.findAll('[data-testid="vgp-note-item"]')).toHaveLength(0)
  })

  it('★ 備考を書く: 入力を検査してから emit (本文・タグ)。空は理由を出して送らない。送ったら閉じて空にする (端末には出ない旨の案内)', async () => {
    const w = await mountPanel()
    const first = w.findAll('[data-testid="vgp-gen"]')[0]!
    await first.find('[data-testid="vgp-note-open"]').trigger('click')
    expect(first.find('[data-testid="vgp-note-form"]').text()).toContain('端末には出ません')
    await first.find('[data-testid="vgp-note-send"]').trigger('click')
    expect(first.find('[data-testid="vgp-note-error"]').text()).toBe('備考を書いてください')
    expect(w.emitted('addNote')).toBeUndefined()
    await first.find('[data-testid="vgp-note-body"]').setValue('  中指は写らないので薬指で登録  ')
    await first.find('[data-testid="vgp-note-tags"]').setValue('中指、薬指')
    await first.find('[data-testid="vgp-note-send"]').trigger('click')
    expect(w.emitted('addNote')![0]).toEqual([expect.objectContaining({ id: 'g4' }), '中指は写らないので薬指で登録', ['中指', '薬指']])
    expect(first.find('[data-testid="vgp-note-form"]').exists()).toBe(false)
    await first.find('[data-testid="vgp-note-open"]').trigger('click')
    expect((first.find('[data-testid="vgp-note-body"]').element as HTMLTextAreaElement).value).toBe('')
    await first.find('[data-testid="vgp-note-open"]').trigger('click')
    expect(first.find('[data-testid="vgp-note-form"]').exists()).toBe(false)
  })
})
