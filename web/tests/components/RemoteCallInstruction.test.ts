import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import RemoteCallInstruction from '~/components/RemoteCallInstruction.vue'

// 遠隔点呼の着信の確認に出す指示事項 (Refs ippoan/alc-app#1317)
const getTenkoSession = vi.hoisted(() => vi.fn())
vi.mock('~/utils/api', () => ({ getTenkoSession }))

const PREVIEW = '[data-testid="remote-call-instruction-preview"]'
const ERROR = '[data-testid="remote-call-instruction-error"]'

describe('RemoteCallInstruction', () => {
  beforeEach(() => { getTenkoSession.mockReset() })

  it('★ 点呼に写した文を席の鍵で引いて出す。文の無い点呼 (自動点呼から切り替わったもの) では何も出さない。取れなければそう出す', async () => {
    getTenkoSession.mockResolvedValueOnce({ instruction: '共通\n個別' }).mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('403'))
    const w = await mountSuspended(RemoteCallInstruction, { props: { sessionId: 's-1' } })
    await flushPromises()
    expect(getTenkoSession).toHaveBeenCalledWith('s-1', 'manager-device')
    expect(w.find(PREVIEW).text()).toContain('共通\n個別')
    await w.setProps({ sessionId: 's-2' })
    await flushPromises()
    expect(w.find(PREVIEW).exists()).toBe(false)
    expect(w.find(ERROR).exists()).toBe(false)
    await w.setProps({ sessionId: 's-3' })
    await flushPromises()
    expect(w.find(ERROR).exists()).toBe(true)
    w.unmount()
  })

  it('テスト着信は点呼の記録を引かず、見本の文を出す', async () => {
    const w = await mountSuspended(RemoteCallInstruction, { props: { sessionId: 'seat-test-alarm:x_ab12' } })
    await flushPromises()
    expect(w.find(PREVIEW).text()).toContain('見本の指示事項')
    expect(getTenkoSession).not.toHaveBeenCalled()
    w.unmount()
  })

  it('着信が変わったら、前の点呼の遅れた応答 (成功・失敗とも) を出さない', async () => {
    const late: { resolve: (v: unknown) => void, reject: (e: Error) => void }[] = []
    getTenkoSession.mockImplementation((id: string) => id === 's-3'
      ? Promise.resolve({ instruction: '三件目' })
      : new Promise((resolve, reject) => late.push({ resolve, reject })))
    const w = await mountSuspended(RemoteCallInstruction, { props: { sessionId: 's-1' } })
    await w.setProps({ sessionId: 's-2' })
    await w.setProps({ sessionId: 's-3' })
    late[0]!.resolve({ instruction: '一件目' })
    late[1]!.reject(new Error('403'))
    await flushPromises()
    expect(w.find(PREVIEW).text()).toContain('三件目')
    expect(w.find(ERROR).exists()).toBe(false)
    w.unmount()
  })
})
