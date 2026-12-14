import { describe, it, expect, vi, beforeEach } from 'vitest'

// 「ログ送信」: 診断の送り待ちを端末の中の履歴付きで今すぐ送り、時刻と端末の 1 行を返す (BadgeDiagUpload・FaceTestPanel が共用)
const { flushDiagOutbox } = vi.hoisted(() => ({ flushDiagOutbox: vi.fn() }))
vi.mock('~/composables/useDiagUpload', () => ({ flushDiagOutbox }))

const { sendDiagNow } = await import('~/utils/diag-send')

describe('sendDiagNow', () => {
  beforeEach(() => flushDiagOutbox.mockReset())

  it('★ 履歴付きで送り、行数と名乗った端末を返す', async () => {
    flushDiagOutbox.mockResolvedValue({ deviceId: 'alarm:0123', sent: 12, failed: false })
    expect(await sendDiagNow('wss://sig.example.test')).toMatch(/^\d{2}:\d{2}:\d{2} 12 行 送信 \(alarm:0123\)$/)
    expect(flushDiagOutbox).toHaveBeenCalledWith('wss://sig.example.test', { withHistory: true })
  })

  it('送るログが無い・送れなかった', async () => {
    flushDiagOutbox.mockResolvedValue(null)
    expect(await sendDiagNow('x')).toMatch(/送るログなし$/)
    flushDiagOutbox.mockResolvedValue({ deviceId: '(none)', sent: 200, failed: true })
    expect(await sendDiagNow('x')).toMatch(/送れませんでした \(200 行は送信済み\)$/)
  })
})
