import { describe, it, expect } from 'vitest'
import { tenkoStatusLabel, tenkoStageLabel, isTenkoSessionFinished, isTenkoAborted } from '~/utils/tenko-status'

describe('tenkoStatusLabel', () => {
  it('既知の status を日本語にする', () => {
    expect(tenkoStatusLabel('identity_verified')).toBe('本人確認済')
    expect(tenkoStatusLabel('medical_pending')).toBe('医療測定待ち')
    expect(tenkoStatusLabel('cancelled')).toBe('キャンセル')
  })

  it('2 つの管理画面に無かった carrying_items_pending も出る', () => {
    expect(tenkoStatusLabel('carrying_items_pending')).toBe('携行品確認待ち')
  })

  it('知らない値は生のまま返す (従来の map[s] || s と同じ)', () => {
    expect(tenkoStatusLabel('who_knows')).toBe('who_knows')
    expect(tenkoStatusLabel('')).toBe('')
  })
})

describe('tenkoStageLabel (中断した段。Refs yhonda-ohishi-alc/alc-app#676)', () => {
  it('段として出す 7 つは段の名前にする (アルコールの段は identity_verified)', () => {
    expect([
      'identity_verified', 'medical_pending', 'self_declaration_pending', 'daily_inspection_pending',
      'carrying_items_pending', 'instruction_pending', 'report_pending',
    ].map(tenkoStageLabel)).toEqual([
      'アルコール測定', '体温・血圧の測定', '自己申告', '日常点検', '携行品の確認', '指示の確認', '運行の報告',
    ])
  })

  it('それ以外は status の表示名、知らない値は生のまま', () => {
    expect(tenkoStageLabel('judgment_pending')).toBe('判定待ち')
    expect(tenkoStageLabel('who_knows')).toBe('who_knows')
  })
})

describe('isTenkoSessionFinished', () => {
  it('完了・取消・中断だけが終わった点呼', () => {
    expect(['completed', 'cancelled', 'interrupted'].map(isTenkoSessionFinished)).toEqual([true, true, true])
    expect(['identity_verified', 'alcohol_testing', 'judgment_pending'].map(isTenkoSessionFinished)).toEqual([false, false, false])
  })
})

describe('isTenkoAborted', () => {
  it('取消のうち理由がアルコール検知・日常点検異常のものだけが中止', () => {
    expect(isTenkoAborted('cancelled', 'アルコール検知')).toBe(true)
    expect(isTenkoAborted('cancelled', '日常点検異常')).toBe(true)
  })

  it('他の理由・理由なし・取消以外の status は中止でない', () => {
    expect(isTenkoAborted('cancelled', '乗務員が最初からやり直した')).toBe(false)
    expect(isTenkoAborted('cancelled', null)).toBe(false)
    expect(isTenkoAborted('cancelled', undefined)).toBe(false)
    expect(isTenkoAborted('cancelled', '')).toBe(false)
    expect(isTenkoAborted('interrupted', 'アルコール検知')).toBe(false)
    expect(isTenkoAborted(null, 'アルコール検知')).toBe(false)
  })
})
