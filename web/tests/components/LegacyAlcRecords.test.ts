// 運行管理者の画面の「旧検知機」タブ (Refs ippoan/alc-app#1114)
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { ref } from 'vue'
import LegacyAlcRecords from '~/components/LegacyAlcRecords.vue'

const { answerLegacyAlcRead, extensionSendMessage, fetchLegacyAlcReplies, saveLegacyAlcDirs, saveLegacyAlcDir, pickLegacyAlcDir, getEmployees } = vi.hoisted(() => ({
  answerLegacyAlcRead: vi.fn(), extensionSendMessage: vi.fn(), fetchLegacyAlcReplies: vi.fn(), saveLegacyAlcDirs: vi.fn(), saveLegacyAlcDir: vi.fn(), pickLegacyAlcDir: vi.fn(), getEmployees: vi.fn(),
}))
/** 保存してあるフォルダ */
const savedDirs = ref(['', ''])
vi.mock('~/utils/alc-cam-extension', () => ({ extensionSendMessage }))
vi.mock('~/utils/api', async importOriginal => ({
  apiErrorMessage: (await importOriginal<typeof import('~/utils/api')>()).apiErrorMessage, getEmployees,
}))
vi.mock('~/utils/legacy-alc-request', () => ({ fetchLegacyAlcReplies }))
vi.mock('~/utils/legacy-alc-source', () => ({
  answerLegacyAlcRead, extensionStoppedMessage: (whose: string) => `${whose} の拡張が動いていません`, hasLegacyAlcDir: (d: string[]) => d.some(Boolean),
  LEGACY_ALC_DIR_LABELS: ['1 つ目のフォルダ', '2 つ目のフォルダ'], useLegacyAlcDirs: () => savedDirs, saveLegacyAlcDirs, saveLegacyAlcDir, pickLegacyAlcDir,
}))
const found = ref<boolean | null>(null)
mockNuxtImport('useCamExtension', () => () => ({ found }))

const row = (time: string, alcohol = '0.000', name = '見本太郎', code = '1001', kind = 'IT点呼', day = '2026/12/18') =>
  [`${day} ${time}`, code, name, '見本営業所', '業務前', alcohol, 'OK', '08:10', '点呼花子', '安全運転', kind]
const ok = (rows: string[][], over = {}) =>
  ({ done: true, ok: true, result: { rows, unreadable: 0, skipped: [], dropped: 0, read_at: '2026-12-18T23:10:00.000Z', ...over } })
const failed = { done: true, ok: false, reason: '拡張の更新を待ってください' }

async function mount() {
  const w = await mountSuspended(LegacyAlcRecords)
  await flushPromises()
  return w
}
type Wrapper = Awaited<ReturnType<typeof mount>>
const id = (name: string) => `[data-testid="legacy-alc-${name}"]`
async function reload(w: Wrapper) {
  await w.find(id('reload')).trigger('click')
  await flushPromises()
}

beforeEach(() => {
  vi.clearAllMocks()
  found.value = null
  fetchLegacyAlcReplies.mockResolvedValue([ok([])])
  getEmployees.mockResolvedValue([])
  savedDirs.value = ['', '']
  extensionSendMessage.mockReturnValue(() => {})
  answerLegacyAlcRead.mockResolvedValue(ok([]))
})

describe('記録の表', () => {
  it('★ 列を順に出し、0 より上と値なしは赤。読み取った時刻は日本時間', async () => {
    fetchLegacyAlcReplies.mockResolvedValue([ok([row('10:00'), row('09:00', '0.120'), row('08:00', '')])])
    const w = await mount()
    expect(w.findAll('th').map(t => t.text())).toEqual([
      '測定日時', '種別', '社員コード', '氏名', 'アルコール値', '営業所', '業務前/後', '判定', '点呼時刻', '点呼者', '指示事項',
    ])
    const rows = w.findAll(id('row')).map(r => r.findAll('td'))
    expect(rows[0]!.map(t => t.text())).toEqual([
      '2026/12/18 10:00', 'IT点呼', '1001', '見本太郎', '0.000', '見本営業所', '業務前', 'OK', '08:10', '点呼花子', '安全運転',
    ])
    expect(rows.map(r => [r[4]!.text(), r[4]!.classes().includes('text-red-600')]))
      .toEqual([['0.000', false], ['0.120', true], ['値なし', true]])
    expect(rows[1]!.filter(t => t.classes().includes('text-red-600'))).toHaveLength(1)
    expect(w.find(id('read-at')).text()).toBe('読み取った時刻: 2026-12-19 08:10:00')
    expect(w.find(id('note')).exists()).toBe(false)
    w.unmount()
  })

  it('★ 待っている間は読み込み中と出し、「更新」を押せなくする。タブを離れたら待つのをやめさせる', async () => {
    fetchLegacyAlcReplies.mockReturnValue(new Promise(() => {}))
    const w = await mount()
    expect(w.find(id('loading')).text()).toBe('旧検知機の PC から読み込んでいます')
    expect(w.find(id('reload')).attributes('disabled')).toBeDefined()
    expect(w.find(id('empty')).exists()).toBe(false)
    const isCancelled = fetchLegacyAlcReplies.mock.calls[0]![0] as () => boolean
    expect(isCancelled()).toBe(false)
    w.unmount()
    expect(isCancelled()).toBe(true)
  })

  it('途中でやめた結果 (null) は出さない', async () => {
    fetchLegacyAlcReplies.mockResolvedValue(null)
    const w = await mount()
    expect(w.find(id('empty')).exists()).toBe(false)
    expect(w.find(id('error')).exists()).toBe(false)
    w.unmount()
  })

  it('氏名・社員コードで絞り込む。記録が無いときと分けて出す', async () => {
    fetchLegacyAlcReplies.mockResolvedValue([ok([row('10:00'), row('09:00', '0.000', '試験次郎', '2002')])])
    const w = await mount()
    await w.find(id('query')).setValue('次郎')
    expect(w.findAll(id('row'))).toHaveLength(1)
    await w.find(id('query')).setValue('居ない')
    expect(w.find(id('empty')).text()).toBe('あてはまる記録はありません')
    w.unmount()

    fetchLegacyAlcReplies.mockResolvedValue([ok([])])
    const empty = await mount()
    expect(empty.find(id('empty')).text()).toBe('直近 7 日の記録はありません')
    empty.unmount()
  })

  it('★ 種別と測定日で絞り込む。点検は検知しても赤にしない', async () => {
    fetchLegacyAlcReplies.mockResolvedValue([ok([
      row('10:00'), row('09:00', '0.250', '', '99999999', '点検'), row('08:00', '0.000', '試験次郎', '2002', '対面', '2026/12/17'),
    ])])
    const w = await mount()
    const codes = () => w.findAll(id('row')).map(r => r.findAll('td')[2]!.text())
    expect(w.findAll(`${id('kind')} option`).map(o => o.text())).toEqual(['種別: 全部', 'IT点呼', '対面', '点検'])
    expect(w.findAll(`${id('date')} option`).map(o => o.text())).toEqual(['日付: 全部', '2026/12/18', '2026/12/17'])
    await w.find(id('kind')).setValue('点検')
    expect(codes()).toEqual(['99999999'])
    expect(w.find(id('row')).findAll('td')[4]!.text()).toBe('0.250')
    expect(w.find(id('row')).findAll('td')[4]!.classes()).not.toContain('text-red-600')
    await w.find(id('kind')).setValue('')
    await w.find(id('date')).setValue('2026/12/17')
    expect(codes()).toEqual(['2002'])
    // 選んでいた日が無くなったら全部に戻す
    fetchLegacyAlcReplies.mockResolvedValue([ok([row('10:00')])])
    await reload(w)
    expect(codes()).toEqual(['1001'])
    w.unmount()
  })

  it('★ 対面の行の氏名は社員の一覧から補う (席の鍵で 1 回だけ引く)。表は待たせず、引けなければコードだけで出す', async () => {
    const nameless = [row('10:00', '0.000', '', '2002', '対面')]
    fetchLegacyAlcReplies.mockResolvedValue([ok(nameless)])
    const name = (w: Wrapper) => w.find(id('row')).findAll('td')[3]!.text()
    getEmployees.mockRejectedValueOnce(new Error('net'))
    const w = await mount()
    expect(name(w)).toBe('')
    expect(w.find(id('error')).exists()).toBe(false)

    getEmployees.mockResolvedValue([{ code: ' 2002 ', name: '試験次郎', retire_date: '2026-12-01' }, { code: null, name: '番号なし' }])
    await reload(w)
    expect(name(w)).toBe('試験次郎')
    await w.find(id('query')).setValue('次郎')
    expect(w.findAll(id('row'))).toHaveLength(1)
    await reload(w)
    expect(getEmployees.mock.calls).toEqual([['manager-device'], ['manager-device']])
    w.unmount()
  })

  it('氏名が揃っていれば社員の一覧は引かない (点検だけの空欄でも)', async () => {
    fetchLegacyAlcReplies.mockResolvedValue([ok([row('10:00'), row('09:00', '0.250', '', '99999999', '点検')])])
    const w = await mount()
    expect(getEmployees).not.toHaveBeenCalled()
    w.unmount()
  })

  it('★ 古い画面の返事 (種別の無い 10 列) も今までどおり出す', async () => {
    fetchLegacyAlcReplies.mockResolvedValue([ok([row('10:00').slice(0, 10)])])
    const w = await mount()
    expect(w.find(id('row')).findAll('td').map(t => t.text()).slice(0, 4)).toEqual(['2026/12/18 10:00', 'IT点呼', '1001', '見本太郎'])
    await w.find(id('kind')).setValue('IT点呼')
    expect(w.findAll(id('row'))).toHaveLength(1)
    w.unmount()
  })

  it('★ 読めなかった行・ファイル・省いた記録を知らせる', async () => {
    fetchLegacyAlcReplies.mockResolvedValue([ok([row('10:00')], { unreadable: 1, skipped: ['32KB を超えています'], failures: ['2 つ目のフォルダ: 読めません'], dropped: 3 })])
    const w = await mount()
    expect(w.findAll(id('note')).map(n => n.text())).toEqual([
      '読めなかった行 1 件', '読めなかったファイルが 1 本あります (32KB を超えています)',
      '読めなかったフォルダがあります (2 つ目のフォルダ: 読めません)', '件数が多いため、古い記録 3 件を省いています',
    ])
    w.unmount()
  })

  it('★ 失敗はエラーを出し、前に取れた表は残す。取り直せたら消える', async () => {
    fetchLegacyAlcReplies.mockRejectedValueOnce(new Error('旧検知機の PC とつながりません'))
    const w = await mount()
    expect(w.find(id('error')).text()).toBe('旧検知機の PC とつながりません')
    expect(w.find(id('empty')).exists()).toBe(false)

    fetchLegacyAlcReplies.mockResolvedValueOnce([ok([row('10:00')])])
    await reload(w)
    expect(w.find(id('error')).exists()).toBe(false)

    for (const [fail, text] of [
      [() => fetchLegacyAlcReplies.mockResolvedValueOnce([failed]), '記録を読めませんでした: 拡張の更新を待ってください'],
      [() => fetchLegacyAlcReplies.mockRejectedValueOnce(Object.assign(new Error('API エラー'), { status: 500 })), '旧検知機の記録を取得できませんでした (500)'],
      // 見られない人には、サーバーの文をそのまま出す
      [() => fetchLegacyAlcReplies.mockRejectedValueOnce(Object.assign(new Error(`API エラー (403): ${JSON.stringify({ error: true, statusCode: 403, message: '運行管理者の LINE WORKS でログインし直してください' })}`), { status: 403 })), '運行管理者の LINE WORKS でログインし直してください'],
      [() => fetchLegacyAlcReplies.mockRejectedValueOnce(Object.assign(new Error('API エラー (403): '), { status: 403 })), '旧検知機の記録を取得できませんでした (403)'],
      [() => fetchLegacyAlcReplies.mockRejectedValueOnce(Object.assign(new Error('API エラー'), { status: 503 })), '運行管理者かどうかを確かめられませんでした。少し待ってから「更新」を押してください'],
      [() => fetchLegacyAlcReplies.mockRejectedValueOnce(null), '旧検知機の記録を取得できませんでした'],
    ] as const) {
      fail()
      await reload(w)
      expect(w.find(id('error')).text()).toBe(text)
      expect(w.findAll(id('row'))).toHaveLength(1)
    }
    w.unmount()
  })
})

describe('★ フォルダを保存した PC では、自分の拡張から直接読む', () => {
  beforeEach(() => {
    savedDirs.value = ['X:\\sample', '']
    answerLegacyAlcRead.mockResolvedValue(ok([row('10:00')]))
    fetchLegacyAlcReplies.mockRejectedValue(new Error('旧検知機の PC とつながりません'))
  })
  const title = (w: Wrapper) => w.find(id('title')).text()

  it.each([
    ['recorder が 404', new Error('旧検知機の PC とつながりません')],
    ['席の鍵が無い', new Error('この席の端末を確認できませんでした')],
    ['サーバーの失敗', Object.assign(new Error('x'), { status: 500 })],
  ])('★ %sでも自分の記録は出て、エラーは出さない', async (_name, e) => {
    fetchLegacyAlcReplies.mockRejectedValue(e)
    const w = await mount()
    expect(answerLegacyAlcRead.mock.calls).toEqual([[['X:\\sample', ''], 'direct']])
    expect(w.findAll(id('row'))).toHaveLength(1)
    expect(title(w)).toBe('この PC の記録 (直近 7 日)')
    expect(w.find(id('error')).exists()).toBe(false)
    expect(w.find(id('loading')).exists()).toBe(false)
    w.unmount()
  })

  it('★ 自分の分を先に出し、ほかの PC の分が届いたら足す。待っている間も「更新」は押せる', async () => {
    let own!: (v: unknown) => void
    let others!: (v: unknown) => void
    answerLegacyAlcRead.mockReturnValue(new Promise((r) => { own = r }))
    fetchLegacyAlcReplies.mockReturnValue(new Promise((r) => { others = r }))
    const w = await mount()
    expect(w.find(id('loading')).text()).toBe('この PC のフォルダから読み込んでいます')
    expect(fetchLegacyAlcReplies).not.toHaveBeenCalled()
    own(ok([row('10:00')]))
    await flushPromises()
    expect(w.findAll(id('row'))).toHaveLength(1)
    expect(w.find(id('loading')).exists()).toBe(false)
    expect(w.find(id('reload')).attributes('disabled')).toBeUndefined()
    others([ok([row('10:00'), row('09:00', '0.000', '試験次郎', '2002')])])
    await flushPromises()
    expect(w.findAll(id('row'))).toHaveLength(2)
    expect(title(w)).toBe('この PC とほかの旧検知機の PC の記録 (直近 7 日)')
    w.unmount()
  })

  it('★ 「更新」を押し直したら、前の回の遅れた返事は捨てる', async () => {
    let late!: (v: unknown) => void
    fetchLegacyAlcReplies.mockReturnValueOnce(new Promise((r) => { late = r }))
    const w = await mount()
    await reload(w)
    late([ok([row('01:00', '0.000', '前の回', '9')])])
    await flushPromises()
    expect(w.findAll(id('row'))).toHaveLength(1)
    expect((fetchLegacyAlcReplies.mock.calls[0]![0] as () => boolean)()).toBe(true)
    expect((fetchLegacyAlcReplies.mock.calls[1]![0] as () => boolean)()).toBe(false)
    w.unmount()
  })

  it('読んでいる間にタブを離れたら、ほかの PC には頼まない', async () => {
    let own!: (v: unknown) => void
    answerLegacyAlcRead.mockReturnValue(new Promise((r) => { own = r }))
    const w = await mount()
    w.unmount()
    own(ok([]))
    await flushPromises()
    expect(fetchLegacyAlcReplies).not.toHaveBeenCalled()
  })

  it('★ 自分の拡張が読めなければ直し方を出す。動き直したら「更新」で元どおり読める', async () => {
    extensionSendMessage.mockReturnValue(null)
    answerLegacyAlcRead.mockResolvedValueOnce({ done: true, ok: false, reason: 'この PC の拡張が動いていません' })
    const w = await mount()
    expect(w.find(id('error')).text()).toBe('記録を読めませんでした: この PC の拡張が動いていません')
    expect(w.find(id('extension-stopped')).text()).toBe('この PC の拡張が動いていません')
    expect(w.findAll(id('dir'))).toHaveLength(2)
    extensionSendMessage.mockReturnValue(() => {})
    await reload(w)
    expect(w.find(id('error')).exists()).toBe(false)
    expect(w.find(id('extension-stopped')).exists()).toBe(false)
    expect(w.findAll(id('row'))).toHaveLength(1)
    w.unmount()
  })

  it('★ 拡張が答えなくなっても設定欄は残り、案内を添える。答えれば案内は消える', async () => {
    const w = await mount()
    expect(w.find(id('setup')).exists()).toBe(true)
    expect(w.find(id('extension-stopped')).exists()).toBe(false)
    found.value = false
    await w.vm.$nextTick()
    expect(w.find(id('extension-stopped')).exists()).toBe(true)
    found.value = true
    await w.vm.$nextTick()
    expect(w.find(id('extension-stopped')).exists()).toBe(false)
    w.unmount()
  })
})

describe('この PC の旧検知機のフォルダ', () => {
  // 拡張が見つかった PC。1 つ目の欄に保存済みの場所が入っている
  const withSavedDir = () => { savedDirs.value = ['X:\\sample', ''] }

  it('★ フォルダの無い PC では、拡張が見つかったときにだけ出し、返事が 1 回途切れても消さない', async () => {
    const w = await mount()
    expect(w.find(id('setup')).exists()).toBe(false)
    found.value = false
    await w.vm.$nextTick()
    expect(w.find(id('setup')).exists()).toBe(false)
    found.value = true
    await w.vm.$nextTick()
    expect(w.findAll(id('dir')).map(d => (d.element as HTMLInputElement).value)).toEqual(['', ''])
    expect(w.find(id('setup')).text()).toContain('tdata と tdata_old が入っているフォルダ')
    expect(w.find(id('setup')).text()).toContain('20261219.dat や 20261218.datr')
    found.value = false
    await w.vm.$nextTick()
    expect(w.find(id('setup')).exists()).toBe(true)
    w.unmount()
  })

  it('★ 2 つとも渡して保存し、結果をフォルダごとに出す', async () => {
    withSavedDir()
    const w = await mount()
    found.value = true
    await w.vm.$nextTick()
    saveLegacyAlcDirs.mockImplementation(async () => {
      savedDirs.value = ['X:\\sample', 'Y:\\other']
      return { message: '保存しました', folders: [
        { label: '1 つ目のフォルダ', ok: true, message: '7 本読めました' }, { label: '2 つ目のフォルダ', ok: false, message: '拡張の更新を待ってください' },
      ] }
    })
    await w.findAll(id('dir'))[1]!.setValue('"Y:\\other"')
    await w.find(`${id('setup')} form`).trigger('submit')
    await flushPromises()
    expect(saveLegacyAlcDirs).toHaveBeenCalledWith(['X:\\sample', '"Y:\\other"'])
    // 欄には実際に保存した場所が出る
    expect((w.findAll(id('dir'))[1]!.element as HTMLInputElement).value).toBe('Y:\\other')
    expect(w.find(id('save-result')).text()).toContain('保存しました')
    expect(w.findAll(id('save-folder')).map(f => [f.text(), f.classes()[0]])).toEqual([
      ['1 つ目のフォルダ: 7 本読めました', 'text-green-700'], ['2 つ目のフォルダ: 拡張の更新を待ってください', 'text-red-600'],
    ])
    w.unmount()
  })

  describe('フォルダを選ぶ窓', () => {
    async function openSetup() {
      withSavedDir()
      const w = await mount()
      found.value = true
      await w.vm.$nextTick()
      return w
    }
    const values = (w: Wrapper) => w.findAll(id('dir')).map(d => (d.element as HTMLInputElement).value)

    it('★ 選んだ欄だけをそのまま保存して結果を出す。もう片方の、保存していない文字は残すだけで保存しない', async () => {
      const w = await openSetup()
      await w.findAll(id('dir'))[0]!.setValue('打ちかけ')
      pickLegacyAlcDir.mockResolvedValue({ ok: true, dir: 'Y:\\picked' })
      saveLegacyAlcDir.mockResolvedValue({ message: '保存しました', folders: [{ label: '2 つ目のフォルダ', ok: true, message: '7 本読めました' }] })
      await w.findAll(id('pick'))[1]!.trigger('click')
      await flushPromises()
      expect(pickLegacyAlcDir).toHaveBeenCalledWith('')
      expect(saveLegacyAlcDir.mock.calls).toEqual([[1, 'Y:\\picked']])
      expect(saveLegacyAlcDirs).not.toHaveBeenCalled()
      expect(values(w)).toEqual(['打ちかけ', 'Y:\\picked'])
      expect(w.find(id('save-folder')).text()).toBe('2 つ目のフォルダ: 7 本読めました')
      w.unmount()
    })

    it('★ 窓を出している間は全部押せず、案内を出す。取り消したら何も変えない', async () => {
      const w = await openSetup()
      let close!: (v: unknown) => void
      pickLegacyAlcDir.mockReturnValue(new Promise((r) => { close = r }))
      await w.findAll(id('pick'))[0]!.trigger('click')
      expect(pickLegacyAlcDir).toHaveBeenCalledWith('X:\\sample')
      const controls = () => [...w.findAll(id('pick')), ...w.findAll(id('dir')), w.find(id('save'))].map(c => c.attributes('disabled') !== undefined)
      expect(controls()).toEqual([true, true, true, true, true])
      expect(w.find(id('picking')).text()).toBe('フォルダを選ぶ窓を開いています。見えないときは Chrome の後ろを確かめてください')
      close({ ok: true, dir: null })
      await flushPromises()
      expect(controls()).toEqual([false, false, false, false, false])
      expect(w.find(id('picking')).exists()).toBe(false)
      expect(values(w)).toEqual(['X:\\sample', ''])
      expect(saveLegacyAlcDir).not.toHaveBeenCalled()
      expect(w.find(id('save-result')).exists()).toBe(false)
      w.unmount()
    })

    it('★ 選べなければ理由を出して何も変えない。入力して保存すれば消える', async () => {
      const w = await openSetup()
      pickLegacyAlcDir.mockResolvedValue({ ok: false, error: '拡張の更新を待ってください。場所を入力して保存することもできます' })
      await w.findAll(id('pick'))[0]!.trigger('click')
      await flushPromises()
      expect(w.find(id('pick-error')).text()).toBe('拡張の更新を待ってください。場所を入力して保存することもできます')
      expect(saveLegacyAlcDir).not.toHaveBeenCalled()
      expect(values(w)).toEqual(['X:\\sample', ''])
      saveLegacyAlcDirs.mockResolvedValue({ message: '保存しました', folders: [] })
      await w.find(`${id('setup')} form`).trigger('submit')
      await flushPromises()
      expect(w.find(id('pick-error')).exists()).toBe(false)
      w.unmount()
    })
  })
})
