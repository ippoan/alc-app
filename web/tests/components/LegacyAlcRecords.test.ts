// 運行管理者の画面の「旧検知機」タブ (Refs ippoan/alc-app#1114)
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { ref } from 'vue'
import LegacyAlcRecords from '~/components/LegacyAlcRecords.vue'

const { fetchLegacyAlcReplies, saveLegacyAlcDir } = vi.hoisted(() => ({ fetchLegacyAlcReplies: vi.fn(), saveLegacyAlcDir: vi.fn() }))
vi.mock('~/utils/legacy-alc-request', () => ({ fetchLegacyAlcReplies }))
vi.mock('~/utils/legacy-alc-source', () => ({ useLegacyAlcDir: () => ({ value: 'X:\\sample' }), saveLegacyAlcDir }))
const found = ref<boolean | null>(null)
mockNuxtImport('useCamExtension', () => () => ({ found }))

const row = (time: string, alcohol = '0.000', name = '見本太郎', code = '1001') =>
  [`2026/12/18 ${time}`, code, name, '見本営業所', '業務前', alcohol, 'OK', '08:10', '点呼花子', '安全運転']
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
})

describe('記録の表', () => {
  it('★ 列を順に出し、0 より上と値なしは赤。読み取った時刻は日本時間', async () => {
    fetchLegacyAlcReplies.mockResolvedValue([ok([row('10:00'), row('09:00', '0.120'), row('08:00', '')])])
    const w = await mount()
    expect(w.findAll('th').map(t => t.text())).toEqual([
      '測定日時', '社員コード', '氏名', '営業所', '業務前/後', 'アルコール値', '判定', '点呼時刻', '点呼者', '指示事項',
    ])
    const rows = w.findAll(id('row')).map(r => r.findAll('td'))
    expect(rows[0]!.map(t => t.text())).toEqual(row('10:00'))
    expect(rows.map(r => [r[5]!.text(), r[5]!.classes().includes('text-red-600')]))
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

  it('★ 読めなかった行・ファイル・省いた記録を知らせる', async () => {
    fetchLegacyAlcReplies.mockResolvedValue([ok([row('10:00')], { unreadable: 1, skipped: ['32KB を超えています'], dropped: 3 })])
    const w = await mount()
    expect(w.findAll(id('note')).map(n => n.text())).toEqual([
      '読めなかった行 1 件', '読めなかったファイルが 1 本あります (32KB を超えています)', '件数が多いため、古い記録 3 件を省いています',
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
      [() => fetchLegacyAlcReplies.mockResolvedValueOnce([failed]), '旧検知機の PC で記録を読めませんでした: 拡張の更新を待ってください'],
      [() => fetchLegacyAlcReplies.mockRejectedValueOnce(Object.assign(new Error('API エラー'), { status: 500 })), '旧検知機の記録を取得できませんでした (500)'],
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

describe('この PC の旧検知機のフォルダ', () => {
  it('★ 拡張が見つかった PC にだけ出し、返事が 1 回途切れても消さない', async () => {
    const w = await mount()
    expect(w.find(id('setup')).exists()).toBe(false)
    found.value = false
    await w.vm.$nextTick()
    expect(w.find(id('setup')).exists()).toBe(false)
    found.value = true
    await w.vm.$nextTick()
    expect((w.find(id('dir')).element as HTMLInputElement).value).toBe('X:\\sample')
    expect(w.find(id('setup')).text()).toContain('tdata と tdata_old が入っている、1 つ上のフォルダ')
    found.value = false
    await w.vm.$nextTick()
    expect(w.find(id('setup')).exists()).toBe(true)
    w.unmount()
  })

  it.each([
    [{ ok: true, message: '保存しました。7 本読めました' }, 'text-green-700'],
    [{ ok: false, message: '保存しました。拡張の更新を待ってください' }, 'text-red-600'],
  ])('★ 保存の結果を出す: %o', async (result, cls) => {
    const w = await mount()
    found.value = true
    await w.vm.$nextTick()
    saveLegacyAlcDir.mockResolvedValue(result)
    await w.find(id('dir')).setValue('Y:\\other')
    await w.find(`${id('setup')} form`).trigger('submit')
    await flushPromises()
    expect(saveLegacyAlcDir).toHaveBeenCalledWith('Y:\\other')
    expect(w.find(id('save-result')).text()).toBe(result.message)
    expect(w.find(id('save-result')).classes()).toContain(cls)
    w.unmount()
  })
})
