import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import BadgeDiagUpload from '~/components/BadgeDiagUpload.vue'

// 右下の「ログ送信」: 診断の送り待ちと端末の中の履歴を今すぐ送り、時刻と端末を出す
const { flushDiagOutbox, sendDiagHistory } = vi.hoisted(() => ({ flushDiagOutbox: vi.fn(), sendDiagHistory: vi.fn() }))
vi.mock('~/composables/useDiagUpload', () => ({ flushDiagOutbox, sendDiagHistory }))

beforeEach(() => {
  vi.clearAllMocks()
  sendDiagHistory.mockResolvedValue(null)
})

async function press() {
  const w = await mountSuspended(BadgeDiagUpload)
  await w.find('[data-testid="badge-diag-upload-button"]').trigger('click')
  await flushPromises()
  return w
}

describe('BadgeDiagUpload', () => {
  it('★ 押すと送り待ちと履歴を今すぐ送り、両方の行数と名乗った端末を出す', async () => {
    flushDiagOutbox.mockResolvedValue({ deviceId: 'alarm:0123', sent: 2, failed: false })
    sendDiagHistory.mockResolvedValue({ deviceId: 'alarm:0123', sent: 180, failed: false })
    const w = await press()
    const url = String(useRuntimeConfig().public.signalingUrl)
    expect(flushDiagOutbox).toHaveBeenCalledWith(url)
    expect(sendDiagHistory).toHaveBeenCalledWith(url)
    expect(w.find('[data-testid="badge-diag-upload-result"]').text()).toMatch(/^\d{2}:\d{2}:\d{2} 2 行 \+ 履歴 180 行 送信 \(alarm:0123\)$/)
    expect(w.find('[data-testid="badge-diag-upload-button"]').text()).toBe('ログ送信')
  })

  it('送り待ちが空でも履歴があれば送り、0 行 + 履歴の行数を出す', async () => {
    flushDiagOutbox.mockResolvedValue(null)
    sendDiagHistory.mockResolvedValue({ deviceId: 'alarm:0123', sent: 5, failed: false })
    const w = await press()
    expect(w.find('[data-testid="badge-diag-upload-result"]').text()).toMatch(/ 0 行 \+ 履歴 5 行 送信 \(alarm:0123\)$/)
  })

  it('送り待ちも履歴も空ならそう出す', async () => {
    flushDiagOutbox.mockResolvedValue(null)
    const w = await press()
    expect(w.find('[data-testid="badge-diag-upload-result"]').text()).toMatch(/送るログなし$/)
  })

  it('送り待ちが送れなかったらそう出す (送れた行数を添える)', async () => {
    flushDiagOutbox.mockResolvedValue({ deviceId: '(none)', sent: 200, failed: true })
    sendDiagHistory.mockResolvedValue({ deviceId: '(none)', sent: 30, failed: false })
    const w = await press()
    expect(w.find('[data-testid="badge-diag-upload-result"]').text()).toMatch(/送れませんでした \(200 行 \+ 履歴 30 行は送信済み\)$/)
  })

  it('履歴が送れなかったらそう出す', async () => {
    flushDiagOutbox.mockResolvedValue({ deviceId: '(none)', sent: 3, failed: false })
    sendDiagHistory.mockResolvedValue({ deviceId: '(none)', sent: 0, failed: true })
    const w = await press()
    expect(w.find('[data-testid="badge-diag-upload-result"]').text()).toMatch(/送れませんでした \(3 行 \+ 履歴 0 行は送信済み\)$/)
  })

  it('送っている間は押せない', async () => {
    let done!: (v: null) => void
    flushDiagOutbox.mockReturnValue(new Promise(r => { done = r }))
    const w = await mountSuspended(BadgeDiagUpload)
    await w.find('[data-testid="badge-diag-upload-button"]').trigger('click')
    expect(w.find('[data-testid="badge-diag-upload-button"]').text()).toBe('送信中...')
    expect(w.find('[data-testid="badge-diag-upload-button"]').attributes('disabled')).toBeDefined()
    done(null)
    await flushPromises()
  })
})
