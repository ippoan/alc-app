import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import BadgeDiagUpload from '~/components/BadgeDiagUpload.vue'

// 右下の「ログ送信」: 診断の送り待ちを端末の中の履歴付きで今すぐ送り、時刻と端末を出す
const { flushDiagOutbox } = vi.hoisted(() => ({ flushDiagOutbox: vi.fn() }))
vi.mock('~/composables/useDiagUpload', () => ({ flushDiagOutbox }))

beforeEach(() => {
  vi.clearAllMocks()
})

async function press() {
  const w = await mountSuspended(BadgeDiagUpload)
  await w.find('[data-testid="badge-diag-upload-button"]').trigger('click')
  await flushPromises()
  return w
}

describe('BadgeDiagUpload', () => {
  it('★ 押すと今すぐ送り、行数と名乗った端末を出す', async () => {
    flushDiagOutbox.mockResolvedValue({ deviceId: 'alarm:0123', sent: 12, failed: false })
    const w = await press()
    expect(flushDiagOutbox).toHaveBeenCalledWith(String(useRuntimeConfig().public.signalingUrl), { withHistory: true })
    expect(w.find('[data-testid="badge-diag-upload-result"]').text()).toMatch(/12 行 送信 \(alarm:0123\)$/)
    expect(w.find('[data-testid="badge-diag-upload-button"]').text()).toBe('ログ送信')
  })

  it('送るログが無ければそう出す', async () => {
    flushDiagOutbox.mockResolvedValue(null)
    const w = await press()
    expect(w.find('[data-testid="badge-diag-upload-result"]').text()).toMatch(/送るログなし$/)
  })

  it('送れなかったらそう出す', async () => {
    flushDiagOutbox.mockResolvedValue({ deviceId: '(none)', sent: 200, failed: true })
    const w = await press()
    expect(w.find('[data-testid="badge-diag-upload-result"]').text()).toMatch(/送れませんでした \(200 行は送信済み\)$/)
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
