// 管理画面「プリンター」(Refs ippoan/alc-app#1191): 点呼端末ごとのプリンターの IP アドレスの入力と保存
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import DevicePrinterManager from '~/components/DevicePrinterManager.vue'
import { INVALID_PRINTER_MESSAGE } from '~/utils/print-docs'

const api = vi.hoisted(() => ({ listDevicePrinters: vi.fn(), saveDevicePrinter: vi.fn() }))
vi.mock('~/utils/api', async importOriginal => ({
  ...(await importOriginal<typeof import('~/utils/api')>()),
  ...api,
}))

const t = (id: string) => `[data-testid="device-printers-${id}"]`
const DEVICES = [
  { device_id: 'alarm:abcdef0123456789', label: '本社の機体', printer: '192.168.1.20:631', sides: 'two-sided-short-edge', fit: false },
  { device_id: 'alarm:9876543210fedcba', label: null, printer: null, sides: 'one-sided', fit: true },
]

async function mountIt() {
  const w = await mountSuspended(DevicePrinterManager)
  await flushPromises()
  return w
}

beforeEach(() => {
  vi.clearAllMocks()
  api.listDevicePrinters.mockResolvedValue(DEVICES.map(d => ({ ...d })))
  api.saveDevicePrinter.mockResolvedValue(undefined)
})

describe('DevicePrinterManager', () => {
  it('★ 端末の名前 (名前 + 指紋の頭 8 桁) と保存済みの宛先を出す', async () => {
    const w = await mountIt()
    expect(w.findAll(t('name')).map(n => n.text())).toEqual(['本社の機体 abcdef01', '名前の無い機体 98765432'])
    const inputs = w.findAll(t('input'))
    expect((inputs[0]!.element as HTMLInputElement).value).toBe('192.168.1.20:631')
    expect((inputs[1]!.element as HTMLInputElement).value).toBe('')
    const sides = w.findAll(t('sides'))
    expect((sides[0]!.element as HTMLSelectElement).value).toBe('two-sided-short-edge')
    expect(sides[1]!.findAll('option').map(o => o.text())).toEqual(['片面', '両面 (長辺とじ)', '両面 (短辺とじ)'])
    expect(w.findAll(t('fit')).map(c => (c.element as HTMLInputElement).checked)).toEqual([false, true])
  })

  it('★ 入れた宛先を正規形で保存し、欄も正規形にする。送信中はボタンを止める', async () => {
    let done!: () => void
    api.saveDevicePrinter.mockReturnValueOnce(new Promise<void>(r => { done = r }))
    const w = await mountIt()
    await w.findAll(t('input'))[1]!.setValue(' 10.0.0.5 ')
    await w.findAll(t('sides'))[1]!.setValue('two-sided-long-edge')
    await w.findAll(t('fit'))[1]!.setValue(false)
    await w.findAll(t('save'))[1]!.trigger('click')
    expect(api.saveDevicePrinter).toHaveBeenCalledWith('alarm:9876543210fedcba', '10.0.0.5:631', 'two-sided-long-edge', false)
    expect(w.findAll(t('save')).every(b => b.attributes('disabled') !== undefined)).toBe(true)
    done()
    await flushPromises()
    expect((w.findAll(t('input'))[1]!.element as HTMLInputElement).value).toBe('10.0.0.5:631')
    expect(w.find(t('message')).text()).toBe('保存しました')
  })

  it('空にして保存すると外す (Enter でも保存)', async () => {
    const w = await mountIt()
    await w.findAll(t('input'))[0]!.setValue('')
    await w.findAll(t('input'))[0]!.trigger('keydown.enter')
    await flushPromises()
    expect(api.saveDevicePrinter).toHaveBeenCalledWith('alarm:abcdef0123456789', null, 'two-sided-short-edge', false)
    expect(w.find(t('message')).text()).toBe('プリンターを外しました')
  })

  it('規則に合わない宛先は保存せずに弾く', async () => {
    const w = await mountIt()
    await w.findAll(t('input'))[0]!.setValue('printer.local')
    await w.findAll(t('save'))[0]!.trigger('click')
    await flushPromises()
    expect(api.saveDevicePrinter).not.toHaveBeenCalled()
    expect(w.find(t('message')).text()).toBe(INVALID_PRINTER_MESSAGE)
    expect(w.find(t('message')).classes()).toContain('text-red-600')
  })

  it('サーバーの 400 invalid_printer は同じ文言、ほかの失敗は理由を添える', async () => {
    api.saveDevicePrinter
      .mockRejectedValueOnce(new Error('API エラー (400): {"error":"invalid_printer"}'))
      .mockRejectedValueOnce(new Error('API エラー (403): forbidden'))
    const w = await mountIt()
    await w.findAll(t('save'))[0]!.trigger('click')
    await flushPromises()
    expect(w.find(t('message')).text()).toBe(INVALID_PRINTER_MESSAGE)
    await w.findAll(t('save'))[0]!.trigger('click')
    await flushPromises()
    expect(w.find(t('message')).text()).toBe('保存できませんでした: API エラー (403): forbidden')
  })

  it('一覧の失敗・0 件・再読み込み', async () => {
    api.listDevicePrinters.mockRejectedValueOnce(new Error('ログインが必要です'))
    const w = await mountIt()
    expect(w.find(t('error')).text()).toBe('端末の一覧を取得できませんでした: ログインが必要です')
    api.listDevicePrinters.mockResolvedValueOnce([])
    await w.find(t('reload')).trigger('click')
    await flushPromises()
    expect(w.find(t('empty')).exists()).toBe(true)
  })

  it('読み込み中の表示', async () => {
    api.listDevicePrinters.mockReturnValueOnce(new Promise(() => {}))
    const w = await mountSuspended(DevicePrinterManager)
    expect(w.find(t('loading')).exists()).toBe(true)
  })
})
