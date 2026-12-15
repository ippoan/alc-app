import { describe, it, expect, vi, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import TenkoInterrupted from '~/components/TenkoInterrupted.vue'
import type { SafetyJudgment } from '~/types'

// 中断の画面。体温・血圧の許容幅外で中断した点呼は 2 択を出し、「中断」を選んだらキオスクはそこで終わる
// (運行管理者の再開は待たず、もう一度免許証から始める案内と 15 秒で最初の画面へ戻る。Refs yhonda-ohishi-alc/alc-app#676)

const judgment = {
  status: 'fail', failed_items: ['systolic', 'temperature'], judged_at: '2026-03-31T23:00:00Z', medical_diffs: null,
} as SafetyJudgment

describe('TenkoInterrupted', () => {
  afterEach(() => { vi.useRealTimers() })

  it('★ 体温・血圧の許容幅外の中断: 引っかかった項目と「遠隔点呼へ移行」「中断」の 2 択を出す', async () => {
    const w = await mountSuspended(TenkoInterrupted, {
      props: { employeeName: '田中', safetyJudgment: judgment, awaitingManagerResume: true },
    })
    expect(w.text()).toContain('収縮期血圧')
    expect(w.text()).toContain('体温')
    expect(w.find('[data-testid="vitals-escalate-remote"]').text()).toBe('遠隔点呼へ移行')
    expect(w.find('[data-testid="vitals-wait-manager"]').text()).toBe('中断 (運行管理者の確認を待つ)')
    expect(w.find('[data-testid="interrupt-ended"]').exists()).toBe(false)
    expect(w.find('[data-testid="vitals-escalate-error"]').exists()).toBe(false)
    expect(w.text()).not.toContain('運行管理者に連絡してください')
    expect(w.text()).not.toContain('遠隔点呼で続け')
    await w.find('[data-testid="vitals-escalate-remote"]').trigger('click')
    expect(w.emitted('escalateRemote')).toHaveLength(1)
  })

  it('★ 「中断」を選ぶと 2 択を閉じ、もう一度免許証から始める案内と「最初の画面に戻る」を出す。15 秒で最初の画面へ戻る', async () => {
    vi.useFakeTimers()
    const w = await mountSuspended(TenkoInterrupted, {
      props: { employeeName: '田中', safetyJudgment: judgment, awaitingManagerResume: true },
    })
    // 2 択の間は数えない
    await vi.advanceTimersByTimeAsync(30_000)
    expect(w.emitted('reset')).toBeUndefined()
    await w.find('[data-testid="vitals-wait-manager"]').trigger('click')
    expect(w.find('[data-testid="vitals-choice"]').exists()).toBe(false)
    expect(w.find('[data-testid="interrupt-ended"]').text())
      .toContain('点呼を中断しました。運行管理者が再開したら、もう一度免許証から始めて『続きから再開』を選んでください')
    expect(w.text()).not.toContain('この画面のままお待ちください')
    expect(w.find('[data-testid="interrupt-reset"]').text()).toBe('最初の画面に戻る')
    expect(w.find('[data-testid="interrupt-ended-countdown"]').text()).toBe('15 秒後に最初の画面に戻ります')
    await vi.advanceTimersByTimeAsync(1000)
    expect(w.find('[data-testid="interrupt-ended-countdown"]').text()).toBe('14 秒後に最初の画面に戻ります')
    await vi.advanceTimersByTimeAsync(13_000)
    expect(w.emitted('reset')).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1000)
    expect(w.emitted('reset')).toHaveLength(1)
    expect(w.find('[data-testid="interrupt-ended-countdown"]').exists()).toBe(false)
    // 戻した後は数え直さない
    await vi.advanceTimersByTimeAsync(30_000)
    expect(w.emitted('reset')).toHaveLength(1)
  })

  it('★ キオスクの「点呼を中断する」で中断した (ended): 最初から案内を出し、押せばすぐ戻る。画面を離れたらタイマーを止める', async () => {
    vi.useFakeTimers()
    const onReset = vi.fn()
    const w = await mountSuspended(TenkoInterrupted, {
      props: { employeeName: '田中', reason: '乗務員が健康状態の確認の途中で中断した', ended: true, onReset },
    })
    expect(w.find('[data-testid="interrupt-ended"]').exists()).toBe(true)
    expect(w.text()).not.toContain('運行管理者に連絡してください')
    await w.find('[data-testid="interrupt-reset"]').trigger('click')
    expect(onReset).toHaveBeenCalledTimes(1)
    w.unmount()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(onReset).toHaveBeenCalledTimes(1)
  })

  it('送っている間は 2 択を押せない。送れなかったら赤字 1 行を出す', async () => {
    const w = await mountSuspended(TenkoInterrupted, {
      props: { employeeName: '田中', safetyJudgment: judgment, awaitingManagerResume: true, escalating: true, escalateError: '遠隔点呼へ移行できませんでした' },
    })
    expect(w.find('[data-testid="vitals-escalate-remote"]').attributes('disabled')).toBeDefined()
    expect(w.find('[data-testid="vitals-wait-manager"]').attributes('disabled')).toBeDefined()
    expect(w.find('[data-testid="vitals-escalate-error"]').text()).toBe('遠隔点呼へ移行できませんでした')
  })

  it('ほかの中断は今どおり「運行管理者に連絡してください」。最初に戻るを押せる (自動では戻らない)', async () => {
    vi.useFakeTimers()
    const w = await mountSuspended(TenkoInterrupted, { props: { employeeName: '田中', reason: '体調' } })
    expect(w.find('[data-testid="interrupt-ended"]').exists()).toBe(false)
    expect(w.find('button').text()).toBe('最初に戻る')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(w.emitted('reset')).toBeUndefined()
    expect(w.find('[data-testid="vitals-choice"]').exists()).toBe(false)
    expect(w.text()).toContain('運行管理者に連絡してください')
    await w.find('button').trigger('click')
    expect(w.emitted('reset')).toHaveLength(1)
  })

  it('★ 再開しない中断 (noResume。企業設定が ③ 中止) は終わりの案内を「中止しました」にし、『続きから再開』を案内しない', async () => {
    const w = await mountSuspended(TenkoInterrupted, { props: { employeeName: '山田', ended: true, noResume: true } })
    expect(w.find('[data-testid="interrupt-ended-no-resume"]').text()).toBe('点呼を中止しました。運行管理者に連絡してください')
    expect(w.find('[data-testid="interrupt-ended"]').text()).not.toContain('続きから再開')
    expect(w.find('[data-testid="vitals-choice"]').exists()).toBe(false)
    w.unmount()
  })
})
