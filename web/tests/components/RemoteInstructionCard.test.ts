import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import RemoteInstructionCard from '~/components/RemoteInstructionCard.vue'
import { readReloadContext } from '~/composables/useKioskScreen'
import { REMOTE_INSTRUCTION_DEFAULT } from '~/utils/remote-instruction'

// 点呼受付の「遠隔点呼の指示事項」(Refs ippoan/alc-app#1317)
vi.mock('~/utils/api', async importOriginal => ({
  apiErrorMessage: (await importOriginal<typeof import('~/utils/api')>()).apiErrorMessage,
  getTenkoSettings: vi.fn(),
  updateTenkoSettings: vi.fn(),
}))
const recovered = ref(0)
mockNuxtImport('useManagerDeviceToken', () => () => ({ managerJwtRecoveredCount: recovered }))

import { getTenkoSettings, updateTenkoSettings } from '~/utils/api'

const reloadHistory = vi.fn()
const stubs = {
  EmployeeInstructionList: { name: 'EmployeeInstructionList', emits: ['changed'], template: '<div data-testid="employee-list" />' },
  InstructionHistory: { setup: (_: unknown, { expose }: { expose: (o: object) => void }) => expose({ reload: reloadHistory }), template: '<div data-testid="history" />' },
}
async function mount(props: { history?: boolean } = {}) {
  const w = await mountSuspended(RemoteInstructionCard, { props, global: { stubs } })
  await flushPromises()
  return w
}
const id = (name: string) => `[data-testid="remote-instruction${name}"]`

describe('RemoteInstructionCard', () => {
  beforeEach(() => {
    vi.mocked(getTenkoSettings).mockReset().mockResolvedValue({ overdue_minutes: 45, remote_instruction: null })
    vi.mocked(updateTenkoSettings).mockReset().mockImplementation(async d => ({ ...d, remote_instruction: d.remote_instruction || null }))
  })

  it('★ 未登録なら既定の文を見せ、登録すると前後の空白を除いて送る (ほかの設定は送らない)。削除すると既定の文に戻る', async () => {
    const w = await mount()
    expect(w.find(id('-text')).text()).toContain(REMOTE_INSTRUCTION_DEFAULT)
    expect(w.find(id('-text')).text()).toContain('未登録')
    expect(w.find(id('-edit')).text()).toBe('登録')
    expect(w.find(id('-delete')).exists()).toBe(false)
    expect(w.find('[data-testid="employee-list"]').exists()).toBe(true)

    await w.find(id('-edit')).trigger('click')
    await w.find(id('-input')).setValue(' 雪道に注意\n車間距離を取る ')
    await w.find(id('-save')).trigger('click')
    await flushPromises()
    expect(updateTenkoSettings).toHaveBeenLastCalledWith({ overdue_minutes: 45, remote_instruction: '雪道に注意\n車間距離を取る' })
    expect(w.find(id('-text')).text()).toBe('雪道に注意\n車間距離を取る')

    // 変更は今の文から始まる。やめると変わらない
    await w.find(id('-edit')).trigger('click')
    expect((w.find(id('-input')).element as HTMLTextAreaElement).value).toBe('雪道に注意\n車間距離を取る')
    await w.find(id('-input')).setValue('捨てる文')
    await w.find(id('-cancel')).trigger('click')
    expect(w.find(id('-text')).text()).toBe('雪道に注意\n車間距離を取る')

    // 空では保存できない (消すのは「削除」)
    await w.find(id('-edit')).trigger('click')
    await w.find(id('-input')).setValue('  ')
    expect(w.find(id('-save')).attributes('disabled')).toBeDefined()
    await w.find(id('-cancel')).trigger('click')
    await w.find(id('-delete')).trigger('click')
    await flushPromises()
    expect(updateTenkoSettings).toHaveBeenLastCalledWith({ overdue_minutes: 45, remote_instruction: '' })
    expect(w.find(id('-text')).text()).toContain(REMOTE_INSTRUCTION_DEFAULT)
    w.unmount()
  })

  it('★ 履歴は頼まれたときだけ出し (点呼受付には出さない)、共通の文か乗務員ごとの登録が変わったら引き直す', async () => {
    const desk = await mount()
    expect(desk.find('[data-testid="history"]').exists()).toBe(false)
    desk.findComponent({ name: 'EmployeeInstructionList' }).vm.$emit('changed')
    desk.unmount()
    reloadHistory.mockClear()
    const w = await mount({ history: true })
    expect(w.find('[data-testid="history"]').exists()).toBe(true)
    await w.find(id('-edit')).trigger('click')
    await w.find(id('-input')).setValue('速度を守る')
    await w.find(id('-save')).trigger('click')
    await flushPromises()
    expect(reloadHistory).toHaveBeenCalledTimes(1)
    w.findComponent({ name: 'EmployeeInstructionList' }).vm.$emit('changed')
    expect(reloadHistory).toHaveBeenCalledTimes(2)
    w.unmount()
  })

  it('保存に失敗したら理由を出し、入力を残す。Error でない失敗は既定の文言', async () => {
    const w = await mount()
    await w.find(id('-edit')).trigger('click')
    await w.find(id('-input')).setValue('速度を守る')
    vi.mocked(updateTenkoSettings).mockRejectedValueOnce(new Error('通信エラー')).mockRejectedValueOnce('x')
    for (const message of ['通信エラー', '指示事項の保存エラー']) {
      await w.find(id('-save')).trigger('click')
      await flushPromises()
      expect(w.find(id('-error')).text()).toBe(message)
      expect((w.find(id('-input')).element as HTMLTextAreaElement).value).toBe('速度を守る')
    }
    w.unmount()
  })

  it('読めなければ理由だけを出して登録させず、席の鍵が取れたら読み直す', async () => {
    vi.mocked(getTenkoSettings).mockRejectedValueOnce(new Error('席の鍵が取れません'))
    const w = await mount()
    expect(w.find(id('-error')).text()).toBe('席の鍵が取れません')
    expect(w.find(id('-edit')).exists()).toBe(false)
    recovered.value++
    await flushPromises()
    expect(w.find(id('-error')).exists()).toBe(false)
    expect(w.find(id('-edit')).exists()).toBe(true)
    w.unmount()
  })

  it('★ 入力欄を開いている間だけ、新しい版への載せ替えの読み直しを止める', async () => {
    const w = await mount()
    expect(readReloadContext().blocked).toBe(0)
    await w.find(id('-edit')).trigger('click')
    expect(readReloadContext().blocked).toBe(1)
    await w.find(id('-cancel')).trigger('click')
    expect(readReloadContext().blocked).toBe(0)
    w.unmount()
  })

  it('サーバーが未対応 (応答に欄が無い) なら枠を出さない', async () => {
    vi.mocked(getTenkoSettings).mockResolvedValue({ overdue_minutes: 60 })
    const w = await mount()
    expect(w.find(id('')).exists()).toBe(false)
    w.unmount()
  })
})
