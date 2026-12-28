import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import InstructionHistory from '~/components/InstructionHistory.vue'
import type { InstructionHistoryRow } from '~/types'

// 遠隔点呼の指示事項の登録の履歴 (Refs ippoan/alc-app#1317)
vi.mock('~/utils/api', async importOriginal => ({
  apiErrorMessage: (await importOriginal<typeof import('~/utils/api')>()).apiErrorMessage,
  listInstructionHistory: vi.fn(),
}))
const recovered = ref(0)
mockNuxtImport('useManagerDeviceToken', () => () => ({ managerJwtRecoveredCount: recovered }))

import { listInstructionHistory } from '~/utils/api'
import { formatJst } from '~/utils/cam-clips'

const AT = '2026-12-28T00:00:00Z'
const END = '2026-12-28T01:00:00Z'
const row = (over: Partial<InstructionHistoryRow>): InstructionHistoryRow => ({
  id: Math.random().toString(), employee_name: null, employee_code: null, instruction: '雪道に注意', mode: null, starts_on: null, ends_on: null,
  state: 'active', created_at: AT, created_by_name: '運行 管理者', ended_at: null, ended_by_name: null, ...over,
})
const id = (name: string) => `[data-testid="instruction-history-${name}"]`
async function mount() {
  const w = await mountSuspended(InstructionHistory)
  await flushPromises()
  return w
}

describe('InstructionHistory', () => {
  beforeEach(() => { vi.mocked(listInstructionHistory).mockReset().mockResolvedValue([]) })

  it('★ 登録した日時と人・対象・文・出し方・状態 (終わった日時と人) を出す', async () => {
    vi.mocked(listInstructionHistory).mockResolvedValue([
      row({}),
      row({ state: 'changed', created_at: null, created_by_name: null, ended_at: END, ended_by_name: '別の 管理者' }),
      row({ employee_name: '架空 一郎', mode: 'period', starts_on: '2026-12-01', ends_on: '2026-12-02', state: 'expired' }),
      row({ employee_name: '架空 一郎', mode: 'once', state: 'used', ended_at: END }),
      row({ employee_name: '架空 一郎', mode: 'until_deleted', state: 'deleted', ended_at: END }),
      row({ employee_name: '架空 一郎', mode: 'period', starts_on: '2999-01-01', ends_on: '2999-01-02', state: 'scheduled' }),
    ])
    const w = await mount()
    const [at, end] = [formatJst(AT), formatJst(END)]
    expect(w.findAll(id('row')).map(r => r.findAll('td').map(c => c.text()))).toEqual([
      [`${at}運行 管理者`, '全員に共通', '雪道に注意', '変えるまで', '有効'],
      ['不明-', '全員に共通', '雪道に注意', '変えるまで', `変更${end} 別の 管理者`],
      [`${at}運行 管理者`, '架空 一郎', '雪道に注意', '2026-12-01 〜 2026-12-02', '期限切れ'],
      [`${at}運行 管理者`, '架空 一郎', '雪道に注意', '次の 1 回だけ', `使用済み${end}`],
      [`${at}運行 管理者`, '架空 一郎', '雪道に注意', '削除するまで', `削除${end}`],
      [`${at}運行 管理者`, '架空 一郎', '雪道に注意', '2999-01-01 〜 2999-01-02', '開始前'],
    ])
    w.unmount()
  })

  it('無ければ「履歴はありません」。失敗したら理由を出し、席の鍵が取れたら引き直す', async () => {
    vi.mocked(listInstructionHistory).mockRejectedValueOnce(new Error('席の鍵が取れません')).mockRejectedValueOnce('x')
    const w = await mount()
    expect(w.find(id('error')).text()).toBe('席の鍵が取れません')
    recovered.value++
    await flushPromises()
    expect(w.find(id('error')).text()).toBe('登録の履歴の取得エラー')
    recovered.value++
    await flushPromises()
    expect(w.find(id('empty')).text()).toBe('履歴はありません')
    w.unmount()
  })
})
