import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import EmployeeCodePicker from '~/components/EmployeeCodePicker.vue'
import { pressCode, submitCode } from '../helpers/code-keypad'

const getEmployeesMock = vi.fn()
vi.mock('~/utils/api', () => ({
  getEmployees: () => getEmployeesMock(),
}))

const emp = (id: string, code: string | null, name: string, retire_date: string | null = null) =>
  ({ id, code, name, retire_date, tenant_id: 't', role: ['driver'], created_at: '', updated_at: '' })

async function mountPicker() {
  const wrapper = await mountSuspended({
    components: { EmployeeCodePicker },
    data: () => ({ code: '' }),
    template: '<EmployeeCodePicker v-model="code" @pick="$emit(\'pick\', $event)" @submit="$emit(\'submit\', $event)" />',
  })
  await new Promise(resolve => setTimeout(resolve, 0))
  return wrapper
}

const names = (wrapper: Awaited<ReturnType<typeof mountPicker>>) =>
  wrapper.findAll('[data-testid="employee-candidate"]').map(b => b.find('span').text())

beforeEach(() => {
  vi.clearAllMocks()
})

describe('EmployeeCodePicker', () => {
  it('打った番号で始まる在籍の人を番号順に出す (退職日を過ぎた人・番号の無い人は出さない)', async () => {
    getEmployeesMock.mockResolvedValue([
      emp('a', '0012', '鈴木'),
      emp('b', '0002', '佐藤'),
      emp('c', '0003', '退職者', '2000-01-01'),
      emp('d', null, '番号なし'),
      emp('e', '1001', '別の番号'),
      emp('f', '0004', '今後退職', '2999-12-31'),
    ])
    const wrapper = await mountPicker()
    expect(wrapper.text()).toContain('社員番号を打つと氏名が出ます')

    await pressCode(wrapper, '00')
    expect(names(wrapper)).toEqual(['佐藤', '今後退職', '鈴木'])

    await pressCode(wrapper, '9')
    expect(names(wrapper)).toEqual([])
    expect(wrapper.find('[data-testid="employee-candidates-empty"]').exists()).toBe(true)
  })

  it('氏名を押すとその人で pick、「決定」は打った番号で submit', async () => {
    const sato = emp('b', '0002', '佐藤')
    getEmployeesMock.mockResolvedValue([sato])
    const wrapper = await mountPicker()

    await pressCode(wrapper, '0002')
    await wrapper.find('[data-testid="employee-candidate"]').trigger('click')
    expect(wrapper.emitted('pick')![0]).toEqual([sato])

    await submitCode(wrapper)
    expect(wrapper.emitted('submit')![0]).toEqual(['0002'])
  })

  it('一覧が読めないときは「決定」で進む案内を出す', async () => {
    getEmployeesMock.mockRejectedValue(new Error('403'))
    const wrapper = await mountPicker()

    await pressCode(wrapper, '1')
    expect(wrapper.find('[data-testid="employee-candidates-error"]').text()).toContain('「決定」を押してください')
    expect(names(wrapper)).toEqual([])
  })
})
