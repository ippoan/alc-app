import { describe, it, expect, vi, beforeEach } from 'vitest'
import { useManagerVitalsAction } from '~/composables/useManagerVitalsAction'

// 運行管理者の画面の「体温・血圧が平時の範囲外のときの動き」(Refs yhonda-ohishi-alc/alc-app#676)

const settingsMock = vi.fn()
vi.mock('~/utils/api', () => ({
  getTenkoSettings: () => settingsMock(),
}))

const flush = () => new Promise(resolve => setTimeout(resolve, 0))

describe('useManagerVitalsAction', () => {
  beforeEach(() => {
    settingsMock.mockReset()
  })

  it('最初の呼び出しで 1 回だけ席の鍵の設定を読み、全部の呼び出しで状態を 1 つにする', async () => {
    settingsMock.mockResolvedValue({ overdue_minutes: 60, vitals_out_of_range_action: 'cancel' })
    const a = useManagerVitalsAction()
    const b = useManagerVitalsAction()
    await flush()
    expect(settingsMock).toHaveBeenCalledTimes(1)
    expect(a.action.value).toBe('cancel')
    expect(b.action.value).toBe('cancel')
    expect(a.showInterrupt.value).toBe(false)
    expect(a.showResume.value).toBe(false)
  })

  it('② は中断だけ隠す。① は両方出す', async () => {
    const v = useManagerVitalsAction()
    settingsMock.mockResolvedValueOnce({ overdue_minutes: 60, vitals_out_of_range_action: 'auto_remote' })
    await v.load()
    expect(v.showInterrupt.value).toBe(false)
    expect(v.showResume.value).toBe(true)
    settingsMock.mockResolvedValueOnce({ overdue_minutes: 60, vitals_out_of_range_action: 'interrupt' })
    await v.load()
    expect(v.showInterrupt.value).toBe(true)
    expect(v.showResume.value).toBe(true)
  })

  it('読めなければ ① 中断として扱う', async () => {
    const v = useManagerVitalsAction()
    settingsMock.mockResolvedValueOnce({ overdue_minutes: 60, vitals_out_of_range_action: 'cancel' })
    await v.load()
    settingsMock.mockRejectedValueOnce(new Error('401'))
    await v.load()
    expect(v.action.value).toBe('interrupt')
  })
})
