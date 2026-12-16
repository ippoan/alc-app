import { describe, it, expect } from 'vitest'
import {
  tenkoPhase, isTenkoPhaseFinished, isTenkoPhaseCancellable, isTenkoPhaseInterruptible, isTenkoPhaseAwaitingManager,
  isTenkoInterruptPhase, isTenkoPhaseOpenInterrupt, tenkoPhaseLabel, tenkoSessionStateLabel,
} from '~/utils/tenko-phase'
import type { TenkoPhase } from '~/types'

const ALL: TenkoPhase[] = [
  'in_progress', 'judgment_pending', 'completed', 'cancelled',
  'interrupted', 'resumed_waiting', 'continued', 'interrupt_closed',
]

describe('tenkoPhase (サーバーの phase あり)', () => {
  it('サーバーの phase をそのまま使う (status からの計算より優先)', () => {
    expect(tenkoPhase({ status: 'interrupted', phase: 'continued' })).toBe('continued')
    expect(tenkoPhase({ status: 'interrupted', phase: 'interrupted', interrupt_closed_at: '2026-12-16T00:00:00Z' })).toBe('interrupted')
  })

  it('知らない phase の値は無視して計算する', () => {
    expect(tenkoPhase({ status: 'completed', phase: 'who_knows' as TenkoPhase })).toBe('completed')
  })
})

describe('tenkoPhase (phase が無い古いサーバー)', () => {
  it('完了・取消・判定待ちは status のまま、ほかの status は進行中', () => {
    expect(tenkoPhase({ status: 'completed' })).toBe('completed')
    expect(tenkoPhase({ status: 'cancelled' })).toBe('cancelled')
    expect(tenkoPhase({ status: 'judgment_pending' })).toBe('judgment_pending')
    expect(tenkoPhase({ status: 'alcohol_testing' })).toBe('in_progress')
    expect(tenkoPhase({ status: 'identity_verified' })).toBe('in_progress')
  })

  it('中断: どれでもなければ A 中断中', () => {
    expect(tenkoPhase({ status: 'interrupted' })).toBe('interrupted')
  })

  it('中断: 運行管理者の再開 (氏名あり・本人確認の方法なし) は B 再開済み', () => {
    expect(tenkoPhase({ status: 'interrupted', resumed_by_name: '管理者' })).toBe('resumed_waiting')
    expect(tenkoPhase({ status: 'interrupted', resumed_by_name: '管理者', resume_identity_method: null })).toBe('resumed_waiting')
  })

  it('中断: 子の点呼が写した氏名と本人確認の方法を持つ中断 (子がまた中断) は A', () => {
    expect(tenkoPhase({ status: 'interrupted', resumed_by_name: '管理者', resume_identity_method: 'vein' as never })).toBe('interrupted')
  })

  it('中断: 子の点呼がある (child_session_id) は C', () => {
    expect(tenkoPhase({ status: 'interrupted', child_session_id: 'c1' })).toBe('continued')
    expect(tenkoPhase({ status: 'interrupted', child_session_id: 'c1', resumed_by_name: '管理者' })).toBe('continued')
  })

  it('中断: interrupt_closed_at があれば D (最優先)', () => {
    expect(tenkoPhase({
      status: 'interrupted', interrupt_closed_at: '2026-12-16T00:00:00Z', child_session_id: 'c1', resumed_by_name: '管理者',
    })).toBe('interrupt_closed')
  })
})

describe('段階から引く判定', () => {
  it('終わったか: 完了・取消・子で続けた親・中断で終了', () => {
    expect(ALL.filter(isTenkoPhaseFinished)).toEqual(['completed', 'cancelled', 'continued', 'interrupt_closed'])
  })

  it('取消せるか: 進行中・判定待ちだけ (中断中・再開済みも取消せない)', () => {
    expect(ALL.filter(isTenkoPhaseCancellable)).toEqual(['in_progress', 'judgment_pending'])
  })

  it('中断できるか: 進行中だけ (判定待ちはサーバーが 400 で断る = is_terminal)', () => {
    expect(ALL.filter(isTenkoPhaseInterruptible)).toEqual(['in_progress'])
  })

  it('★ status から見ても中断できるのはサーバーの is_terminal に当たらないものだけ', () => {
    const serverTerminal = ['completed', 'cancelled', 'interrupted', 'judgment_pending']
    for (const status of [...serverTerminal, 'identity_verified', 'medical_pending', 'self_declaration_pending', 'daily_inspection_pending']) {
      expect(isTenkoPhaseInterruptible(tenkoPhase({ status }))).toBe(!serverTerminal.includes(status))
    }
  })

  it('確認待ちか: 中断中だけ', () => {
    expect(ALL.filter(isTenkoPhaseAwaitingManager)).toEqual(['interrupted'])
  })

  it('終わっていない中断: 中断中・再開済み', () => {
    expect(ALL.filter(isTenkoPhaseOpenInterrupt)).toEqual(['interrupted', 'resumed_waiting'])
  })

  it('中断の段階: 4 つ', () => {
    expect(ALL.filter(isTenkoInterruptPhase)).toEqual(['interrupted', 'resumed_waiting', 'continued', 'interrupt_closed'])
  })
})

describe('表示名', () => {
  it('段階の表示名', () => {
    expect(ALL.map(tenkoPhaseLabel)).toEqual([
      '進行中', '判定待ち', '完了', 'キャンセル', '中断中', '再開済み', '再開して続けた', '中断で終了',
    ])
  })

  it('点呼の状態: 中断は段階の名前、それ以外は status の名前', () => {
    expect(tenkoSessionStateLabel({ status: 'interrupted', interrupt_closed_at: 'x' })).toBe('中断で終了')
    expect(tenkoSessionStateLabel({ status: 'interrupted' })).toBe('中断中')
    expect(tenkoSessionStateLabel({ status: 'medical_pending' })).toBe('医療測定待ち')
    expect(tenkoSessionStateLabel({ status: 'completed' })).toBe('完了')
  })
})
