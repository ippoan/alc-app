import { beforeEach, describe, expect, it } from 'vitest'
import { describeProbeLine, recordProbeFailure } from '~/utils/probe-failure-log'
import { takeDiagOutbox } from '~/utils/serialDiagLog'

describe('describeProbeLine', () => {
  it.each([
    'ESP-ROM:esp32c6-20220919',
    'waiting for download',
    'Guru Meditation Error: Core  0 panic\'ed (Load access fault)',
    'I (23) boot: ESP-IDF v5.5.3 2nd stage bootloader',
    'I (67742) alc_hub_drivers::nfc: nfc heartbeat tick=200 amp=30/30 ph=184/184 last_rc=-2',
    'EVT BOOT reset=brownout (9)',
    'DEVICE timecard VER=0.1.0 FLAVOR=timecard-c6',
  ])('起動と機体の状態の行はそのまま: %s', (line) => {
    expect(describeProbeLine(line)).toBe(line)
  })

  it('色付けの制御文字は落とす', () => {
    expect(describeProbeLine('\u001B[0;32mI (23) boot: ok\u001B[0m')).toBe('I (23) boot: ok')
  })

  it.each([
    ['EVT NFC_LICENSE issue=20240101 expiry=20290101', 'EVT NFC_LICENSE <46 文字>'],
    ['EVT TIMECARD 0123456789ABCDEF', 'EVT TIMECARD <29 文字>'],
    ['I (99) alc_hub_drivers::nfc: NFC IDm=0123456789ABCDEF', 'I (99) alc_hub_drivers::nfc: <53 文字>'],
    ['{"type":"blood_pressure","systolic":120}', '<40 文字>'],
    ['AUTH SIG abc def', '<16 文字>'],
  ])('カードの番号・測定値・署名は出さない: %s', (line, expected) => {
    expect(describeProbeLine(line)).toBe(expected)
  })
})

describe('recordProbeFailure', () => {
  beforeEach(() => localStorage.clear())

  it('長いときは頭の 12 行と終わりの 12 行だけ残す', () => {
    recordProbeFailure('reason=timeout', Array.from({ length: 30 }, (_, i) => `I (${i}) boot: x`))
    const logs = takeDiagOutbox()
    expect(logs).toHaveLength(25)
    expect(logs[0]).toContain('app [PROBE] reason=timeout lines=30')
    expect(logs[12]).toContain('12: I (11) boot: x')
    expect(logs[13]).toContain('19: I (18) boot: x')
  })
})
