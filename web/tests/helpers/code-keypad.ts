import type { VueWrapper } from '@vue/test-utils'

/** 社員番号のキーパッド (`EmployeeCodeKeypad`) で番号を打つ */
export async function pressCode(wrapper: Pick<VueWrapper, 'find'>, code: string) {
  for (const ch of code) await wrapper.find(`[data-key="${ch}"]`).trigger('click')
}

/** キーパッドの「全部消す」 */
export async function clearCode(wrapper: Pick<VueWrapper, 'find'>) {
  await wrapper.find('[data-key="clear"]').trigger('click')
}

/** キーパッドの「決定」 */
export async function submitCode(wrapper: Pick<VueWrapper, 'find'>) {
  await wrapper.find('[data-key="submit"]').trigger('click')
}
