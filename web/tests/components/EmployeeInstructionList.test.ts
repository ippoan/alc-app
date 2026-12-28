import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import EmployeeInstructionList from '~/components/EmployeeInstructionList.vue'
import { readReloadContext } from '~/composables/useKioskScreen'
import type { EmployeeInstruction } from '~/types'

// 点呼受付の、遠隔点呼の乗務員ごとの指示事項 (Refs ippoan/alc-app#1317)
vi.mock('~/utils/api', async importOriginal => ({
  apiErrorMessage: (await importOriginal<typeof import('~/utils/api')>()).apiErrorMessage,
  listEmployeeInstructions: vi.fn(),
  saveEmployeeInstruction: vi.fn(async () => {}),
  deleteEmployeeInstruction: vi.fn(async () => {}),
  getEmployees: vi.fn(async () => [{ id: 'e1', name: '架空 一郎', code: '001' }]),
}))
const recovered = ref(0)
mockNuxtImport('useManagerDeviceToken', () => () => ({ managerJwtRecoveredCount: recovered }))

import { listEmployeeInstructions, saveEmployeeInstruction, deleteEmployeeInstruction, getEmployees } from '~/utils/api'

const entry = (over: Partial<EmployeeInstruction>): EmployeeInstruction => ({
  id: 'i1', employee_id: 'e1', employee_name: '架空 一郎', employee_code: '001', instruction: '眼鏡を着用',
  mode: 'once', starts_on: null, ends_on: null, ...over,
})
const id = (name: string) => `[data-testid="employee-instruction-${name}"]`
const stubs = {
  EmployeeSearchSelect: { name: 'EmployeeSearchSelect', props: ['modelValue', 'employees'], emits: ['update:modelValue'], template: '<div />' },
}
async function mount() {
  const w = await mountSuspended(EmployeeInstructionList, { global: { stubs } })
  await flushPromises()
  return w
}
type W = Awaited<ReturnType<typeof mount>>
async function click(w: W, name: string) {
  await w.find(id(name)).trigger('click')
  await flushPromises()
}
async function submit(w: W) {
  await w.find(id('form')).trigger('submit')
  await flushPromises()
}

describe('EmployeeInstructionList', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-27T15:30:00Z') })
    vi.clearAllMocks()
    vi.mocked(listEmployeeInstructions).mockReset().mockResolvedValue([])
    vi.stubGlobal('confirm', vi.fn(() => true))
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('一覧に乗務員・出し方・文を出す', async () => {
    vi.mocked(listEmployeeInstructions).mockResolvedValue([
      entry({}),
      entry({ id: 'i2', mode: 'period', starts_on: '2026-12-28', ends_on: '2027-01-05', instruction: '通院後の体調を確認' }),
      entry({ id: 'i3', mode: 'until_deleted', instruction: '左折に注意' }),
    ])
    const w = await mount()
    expect(w.findAll(id('row')).map(r => r.findAll('p').map(p => p.text()))).toEqual([
      ['架空 一郎次の 1 回だけ', '眼鏡を着用'],
      ['架空 一郎2026-12-28 〜 2027-01-05', '通院後の体調を確認'],
      ['架空 一郎削除するまで', '左折に注意'],
    ])
    w.unmount()
  })

  it('★ 追加: 出し方を選んで登録する。期間は日本時間の今日から始まり、期限が開始日より前なら保存できない。日付は期間だけ送る', async () => {
    const w = await mount()
    expect(w.find(id('empty')).exists()).toBe(true)
    const disabled = () => w.find(id('save')).attributes('disabled') !== undefined
    const fill = async (text: string) => {
      await click(w, 'add')
      expect(disabled()).toBe(true)
      w.findComponent({ name: 'EmployeeSearchSelect' }).vm.$emit('update:modelValue', 'e1')
      await w.find(id('text')).setValue(text)
    }
    await fill(' 眼鏡を着用 ')
    expect(w.find(id('from')).exists()).toBe(false)
    expect(disabled()).toBe(false)
    await submit(w)
    expect(saveEmployeeInstruction).toHaveBeenLastCalledWith({ employee_id: 'e1', instruction: '眼鏡を着用', mode: 'once', starts_on: null, ends_on: null }, undefined)
    expect(w.find(id('form')).exists()).toBe(false)

    await fill('通院後の体調を確認')
    await w.find(id('mode-period')).setValue()
    expect((w.find(id('from')).element as HTMLInputElement).value).toBe('2026-12-28')
    await w.find(id('to')).setValue('2026-12-27')
    expect(disabled()).toBe(true)
    await w.find(id('to')).setValue('')
    expect(disabled()).toBe(true)
    await w.find(id('to')).setValue('2027-01-05')
    expect(disabled()).toBe(false)
    await submit(w)
    expect(saveEmployeeInstruction).toHaveBeenLastCalledWith({ employee_id: 'e1', instruction: '通院後の体調を確認', mode: 'period', starts_on: '2026-12-28', ends_on: '2027-01-05' }, undefined)
    // 社員の一覧は 1 回だけ、席の鍵で引く。登録の一覧は保存のたびに引き直す
    expect(vi.mocked(getEmployees).mock.calls).toEqual([['manager-device']])
    expect(listEmployeeInstructions).toHaveBeenCalledTimes(3)
    expect(w.emitted('changed')).toHaveLength(2)
    w.unmount()
  })

  it('★ 変更は今の値から始めて id を渡す。削除は確かめてから。席の鍵が取れたら引き直す', async () => {
    vi.mocked(listEmployeeInstructions).mockResolvedValue([entry({ mode: 'period', starts_on: '2026-12-01', ends_on: '2026-12-31' })])
    const w = await mount()
    await click(w, 'edit')
    expect((w.find(id('to')).element as HTMLInputElement).value).toBe('2026-12-31')
    // 入力中はほかの行を触らせない
    expect(w.find(id('delete')).attributes('disabled')).toBeDefined()
    await w.find(id('mode-until_deleted')).setValue()
    await submit(w)
    expect(saveEmployeeInstruction).toHaveBeenCalledWith({ employee_id: 'e1', instruction: '眼鏡を着用', mode: 'until_deleted', starts_on: null, ends_on: null }, 'i1')

    vi.mocked(confirm).mockReturnValueOnce(false)
    await click(w, 'delete')
    expect(deleteEmployeeInstruction).not.toHaveBeenCalled()
    await click(w, 'delete')
    expect(deleteEmployeeInstruction).toHaveBeenCalledWith('i1')
    expect(w.emitted('changed')).toHaveLength(2)
    const before = vi.mocked(listEmployeeInstructions).mock.calls.length
    recovered.value++
    await flushPromises()
    expect(listEmployeeInstructions).toHaveBeenCalledTimes(before + 1)
    w.unmount()
  })

  it('★ 入力欄を開いている間だけ、新しい版への載せ替えの読み直しを止める', async () => {
    const w = await mount()
    expect(readReloadContext().blocked).toBe(0)
    await click(w, 'add')
    expect(readReloadContext().blocked).toBe(1)
    await click(w, 'cancel')
    expect(readReloadContext().blocked).toBe(0)
    w.unmount()
  })

  it('失敗したら理由を出し、入力と一覧を残す', async () => {
    vi.mocked(listEmployeeInstructions).mockRejectedValueOnce('x').mockResolvedValue([entry({})])
    const w = await mount()
    expect(w.find(id('error')).text()).toBe('乗務員ごとの指示事項の取得エラー')
    recovered.value++
    await flushPromises()
    vi.mocked(saveEmployeeInstruction).mockRejectedValueOnce(new Error('通信エラー'))
    await click(w, 'edit')
    await submit(w)
    expect(w.find(id('error')).text()).toBe('通信エラー')
    expect(w.find(id('form')).exists()).toBe(true)
    await click(w, 'cancel')
    vi.mocked(deleteEmployeeInstruction).mockRejectedValueOnce(new Error('消せません'))
    await click(w, 'delete')
    expect(w.find(id('error')).text()).toBe('消せません')
    expect(w.findAll(id('row'))).toHaveLength(1)
    expect(w.emitted('changed')).toBeUndefined()
    w.unmount()
  })
})
