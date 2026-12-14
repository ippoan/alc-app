import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import TenkoInterrupted from '~/components/TenkoInterrupted.vue'
import type { SafetyJudgment } from '~/types'

// 中断の画面。体温・血圧の許容幅外で中断した点呼は、運行管理者の確認を待っていることを出す (Refs ippoan/alc-app#676)

const judgment = {
  status: 'fail', failed_items: ['systolic', 'temperature'], judged_at: '2026-03-31T23:00:00Z', medical_diffs: null,
} as SafetyJudgment

describe('TenkoInterrupted', () => {
  it('★ 体温・血圧の許容幅外の中断: 引っかかった項目と、運行管理者の確認待ちを出す', async () => {
    const w = await mountSuspended(TenkoInterrupted, {
      props: { employeeName: '田中', safetyJudgment: judgment, awaitingManagerResume: true },
    })
    expect(w.text()).toContain('収縮期血圧')
    expect(w.text()).toContain('体温')
    expect(w.find('[data-testid="vitals-awaiting-manager"]').text())
      .toContain('体温・血圧が平時の範囲外のため点呼を中断しました。運行管理者の確認を待っています')
    expect(w.text()).not.toContain('運行管理者に連絡してください')
  })

  it('ほかの中断は今どおり「運行管理者に連絡してください」。最初に戻るを押せる', async () => {
    const w = await mountSuspended(TenkoInterrupted, { props: { employeeName: '田中', reason: '体調' } })
    expect(w.find('[data-testid="vitals-awaiting-manager"]').exists()).toBe(false)
    expect(w.text()).toContain('運行管理者に連絡してください')
    await w.find('button').trigger('click')
    expect(w.emitted('reset')).toHaveLength(1)
  })
})
