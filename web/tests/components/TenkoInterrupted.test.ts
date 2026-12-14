import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import TenkoInterrupted from '~/components/TenkoInterrupted.vue'
import type { SafetyJudgment } from '~/types'

// 中断の画面。体温・血圧の許容幅外で中断した点呼は、運行管理者の確認を待っていることを出す (Refs ippoan/alc-app#676)

const judgment = {
  status: 'fail', failed_items: ['systolic', 'temperature'], judged_at: '2026-03-31T23:00:00Z', medical_diffs: null,
} as SafetyJudgment

describe('TenkoInterrupted', () => {
  it('★ 体温・血圧の許容幅外の中断: 引っかかった項目と「遠隔点呼へ移行」「中断」の 2 択を出す', async () => {
    const w = await mountSuspended(TenkoInterrupted, {
      props: { employeeName: '田中', safetyJudgment: judgment, awaitingManagerResume: true },
    })
    expect(w.text()).toContain('収縮期血圧')
    expect(w.text()).toContain('体温')
    expect(w.find('[data-testid="vitals-escalate-remote"]').text()).toBe('遠隔点呼へ移行')
    expect(w.find('[data-testid="vitals-wait-manager"]').text()).toBe('中断 (運行管理者の確認を待つ)')
    expect(w.find('[data-testid="vitals-awaiting-manager"]').exists()).toBe(false)
    expect(w.find('[data-testid="vitals-escalate-error"]').exists()).toBe(false)
    expect(w.text()).not.toContain('運行管理者に連絡してください')
    expect(w.text()).not.toContain('遠隔点呼で続け')
    await w.find('[data-testid="vitals-escalate-remote"]').trigger('click')
    expect(w.emitted('escalateRemote')).toHaveLength(1)
  })

  it('「中断」を選ぶと 2 択を閉じて運行管理者の確認を待つ表示にする', async () => {
    const w = await mountSuspended(TenkoInterrupted, {
      props: { employeeName: '田中', safetyJudgment: judgment, awaitingManagerResume: true },
    })
    await w.find('[data-testid="vitals-wait-manager"]').trigger('click')
    expect(w.find('[data-testid="vitals-choice"]').exists()).toBe(false)
    expect(w.find('[data-testid="vitals-awaiting-manager"]').text())
      .toContain('運行管理者の確認を待っています。再開されたら続きから点呼を続けます')
    expect(w.text()).not.toContain('遠隔点呼で続け')
  })

  it('送っている間は 2 択を押せない。送れなかったら赤字 1 行を出す', async () => {
    const w = await mountSuspended(TenkoInterrupted, {
      props: { employeeName: '田中', safetyJudgment: judgment, awaitingManagerResume: true, escalating: true, escalateError: '遠隔点呼へ移行できませんでした' },
    })
    expect(w.find('[data-testid="vitals-escalate-remote"]').attributes('disabled')).toBeDefined()
    expect(w.find('[data-testid="vitals-wait-manager"]').attributes('disabled')).toBeDefined()
    expect(w.find('[data-testid="vitals-escalate-error"]').text()).toBe('遠隔点呼へ移行できませんでした')
  })

  it('ほかの中断は今どおり「運行管理者に連絡してください」。最初に戻るを押せる', async () => {
    const w = await mountSuspended(TenkoInterrupted, { props: { employeeName: '田中', reason: '体調' } })
    expect(w.find('[data-testid="vitals-awaiting-manager"]').exists()).toBe(false)
    expect(w.find('[data-testid="vitals-choice"]').exists()).toBe(false)
    expect(w.text()).toContain('運行管理者に連絡してください')
    await w.find('button').trigger('click')
    expect(w.emitted('reset')).toHaveLength(1)
  })
})
