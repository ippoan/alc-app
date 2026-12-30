// PC につながっている機械を拡張に聞き、診断ログの 1 行にする (Refs ippoan/alc-app#1324)
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readUsbPorts, USB_PORTS_LINE_MAX, USB_PORTS_TIMEOUT_MS, usbPortsLine, type UsbPort } from '~/utils/usb-ports'

const ext = vi.hoisted(() => ({ askExtension: vi.fn() }))
vi.mock('~/utils/alc-cam-extension', () => ext)

const VEIN: UsbPort = { port: 'COM5', vid: '303A', pid: '1001', interface: '00', name: 'USB シリアル デバイス (COM5)', problem: 0 }
const UNKNOWN: UsbPort = { port: null, vid: '0000', pid: '0000', interface: null, name: '不明なデバイス', problem: 43 }
const COM1: UsbPort = { port: 'COM1', vid: null, pid: null, interface: null, name: '通信ポート (COM1)', problem: 0 }

beforeEach(() => { ext.askExtension.mockReset() })

describe('readUsbPorts', () => {
  it('拡張に聞いて、そのまま返す (0 台も成功)', async () => {
    for (const ports of [[VEIN], []]) {
      ext.askExtension.mockResolvedValueOnce({ kind: 'reply', reply: { ok: true, ports } })
      expect(await readUsbPorts()).toEqual({ ok: true, ports })
    }
    expect(ext.askExtension).toHaveBeenCalledWith({ type: 'usb_ports' }, USB_PORTS_TIMEOUT_MS)
  })

  it('聞けなければ理由を返す (拡張が無い・返事が無い・古い・読めない)', async () => {
    for (const kind of ['absent', 'timeout']) {
      ext.askExtension.mockResolvedValueOnce({ kind })
      expect(await readUsbPorts()).toEqual({ ok: false, error: kind })
    }
    ext.askExtension.mockResolvedValueOnce({ kind: 'reply', reply: { ok: false, error: 'unknown' } })
    expect(await readUsbPorts()).toEqual({ ok: false, error: 'unknown' })
    for (const reply of [null, { ok: true }, { ok: false, error: '' }]) {
      ext.askExtension.mockResolvedValueOnce({ kind: 'reply', reply })
      expect(await readUsbPorts()).toEqual({ ok: false, error: '拡張の返事を読めませんでした' })
    }
  })
})

describe('usbPortsLine', () => {
  it('★ 席の機械 → 正常でない機械 → ほかの順に並べる。名前は入れない', () => {
    expect(usbPortsLine([COM1, UNKNOWN, VEIN])).toBe('COM5 303A:1001/00 p0, - 0000:0000 p43, COM1 -:- p0')
  })

  it('状態を取れない機械は p?。0 台は none', () => {
    expect(usbPortsLine([{ ...VEIN, problem: null }])).toBe('COM5 303A:1001/00 p?')
    expect(usbPortsLine([])).toBe('none')
  })

  it('★ 長ければ残りの数で終え、診断ログの 1 行 (300 字) に収まる', () => {
    const line = usbPortsLine([...Array.from({ length: 40 }, () => COM1), VEIN])
    expect(line.length).toBeLessThanOrEqual(USB_PORTS_LINE_MAX)
    expect(`app log [vein] usb_ports reason=connected ${line}`.length).toBeLessThanOrEqual(300)
    expect(line).toMatch(/^COM5 303A:1001\/00 p0, COM1 -:- p0, .*, \+\d+$/)
    const shown = line.split(', ').length - 1
    expect(line.endsWith(`+${41 - shown}`)).toBe(true)
  })
})
