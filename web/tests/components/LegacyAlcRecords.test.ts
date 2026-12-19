// 運行管理者の画面の「旧検知機」タブ (Refs ippoan/alc-app#1114)
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { ref } from 'vue'
import LegacyAlcRecords from '~/components/LegacyAlcRecords.vue'
import { datFile, datLine } from '../helpers/legacy-alc'

const { listLegacyAlcFiles, saveDir } = vi.hoisted(() => ({ listLegacyAlcFiles: vi.fn(), saveDir: vi.fn() }))
vi.mock('~/utils/api', () => ({ listLegacyAlcFiles }))
vi.mock('~/composables/useLegacyAlcSync', () => ({ loadLegacyAlcDir: () => 'X:\\sample', useLegacyAlcSync: () => ({ saveDir }) }))
const found = ref<boolean | null>(null)
mockNuxtImport('useCamExtension', () => () => ({ found }))

const stored = (data: string, uploaded_at = '2026-12-18T23:10:00Z') =>
  ({ device_id: 'd1', folder: 'tdata', date: '20261218', uploaded_at, data })

async function mount() {
  const w = await mountSuspended(LegacyAlcRecords)
  await flushPromises()
  return w
}
const id = (name: string) => `[data-testid="legacy-alc-${name}"]`

beforeEach(() => {
  vi.clearAllMocks()
  found.value = null
  listLegacyAlcFiles.mockResolvedValue({ files: [] })
})

describe('記録の表', () => {
  it('★ 列を順に出し、0 より上と値なしは赤。最後に届いた時刻は日本時間', async () => {
    listLegacyAlcFiles.mockResolvedValue({ files: [stored(datFile(
      datLine({ 6: '10:00' }), datLine({ 6: '09:00', 4: '0.120' }), datLine({ 6: '08:00', 4: '' }),
    ))] })
    const w = await mount()
    expect(w.findAll('th').map(t => t.text())).toEqual([
      '測定日時', '社員コード', '氏名', '営業所', '業務前/後', 'アルコール値', '判定', '点呼時刻', '点呼者', '指示事項',
    ])
    expect(w.findAll(id('row'))[0]!.findAll('td').map(t => t.text())).toEqual([
      '2026/12/18 10:00', '1001', '見本太郎', '見本営業所', '業務前', '0.000', 'OK', '08:10', '点呼花子', '安全運転',
    ])
    expect(w.findAll(id('value')).map(v => [v.text(), v.classes().includes('text-red-600')]))
      .toEqual([['0.000', false], ['0.120', true], ['値なし', true]])
    expect(w.find(id('last')).text()).toBe('最後に届いた時刻: 2026-12-19 08:10:00')
    expect(w.find(id('unreadable')).exists()).toBe(false)
    w.unmount()
  })

  it('氏名・社員コードで絞り込む', async () => {
    listLegacyAlcFiles.mockResolvedValue({ files: [stored(datFile(datLine(), datLine({ 1: '2002', 2: '試験次郎' })))] })
    const w = await mount()
    await w.find(id('query')).setValue('次郎')
    expect(w.findAll(id('row'))).toHaveLength(1)
    await w.find(id('query')).setValue('居ない')
    expect(w.find(id('empty')).text()).toBe('あてはまる記録はありません')
    w.unmount()
  })

  it('0 件なら「まだ届いていません」', async () => {
    const w = await mount()
    expect(w.find(id('empty')).text()).toBe('まだ届いていません')
    expect(w.find(id('last')).exists()).toBe(false)
    w.unmount()
  })

  it('読めない行の件数を出す', async () => {
    listLegacyAlcFiles.mockResolvedValue({ files: [stored(datFile('途中まで', datLine()))] })
    const w = await mount()
    expect(w.find(id('unreadable')).text()).toBe('読めなかった行 1 件')
    expect(w.findAll(id('row'))).toHaveLength(1)
    w.unmount()
  })

  it('★ 取得の失敗は空表示にせずエラーを出す。「更新」で取り直し、次の失敗では前の表を残す', async () => {
    listLegacyAlcFiles.mockRejectedValueOnce(new Error('この席の端末を確認できませんでした'))
    const w = await mount()
    expect(w.find(id('error')).text()).toBe('この席の端末を確認できませんでした')
    expect(w.find(id('empty')).exists()).toBe(false)

    listLegacyAlcFiles.mockResolvedValueOnce({ files: [stored(datFile(datLine()))] })
    await w.find(id('reload')).trigger('click')
    await flushPromises()
    expect(w.find(id('error')).exists()).toBe(false)
    expect(w.findAll(id('row'))).toHaveLength(1)

    listLegacyAlcFiles.mockRejectedValueOnce(null)
    await w.find(id('reload')).trigger('click')
    await flushPromises()
    expect(w.find(id('error')).text()).toBe('旧検知機の記録を取得できませんでした')
    expect(w.findAll(id('row'))).toHaveLength(1)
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
    saveDir.mockResolvedValue(result)
    await w.find(id('dir')).setValue('Y:\\other')
    await w.find(`${id('setup')} form`).trigger('submit')
    await flushPromises()
    expect(saveDir).toHaveBeenCalledWith('Y:\\other')
    expect(w.find(id('save-result')).text()).toBe(result.message)
    expect(w.find(id('save-result')).classes()).toContain(cls)
    w.unmount()
  })
})
