import type { EmployeeInstructionMode } from '~/types'

/** 乗務員ごとの指示事項の出し方の選択肢 (Refs ippoan/alc-app#1317) */
export const EMPLOYEE_INSTRUCTION_MODES: { value: EmployeeInstructionMode, label: string }[] = [
  { value: 'once', label: '次の 1 回だけ' },
  { value: 'period', label: '期間' },
  { value: 'until_deleted', label: '削除するまで' },
]

/** 出し方を 1 行で (期間なら日付) */
export function employeeInstructionModeText(e: { mode: EmployeeInstructionMode, starts_on: string | null, ends_on: string | null }): string {
  return e.mode === 'period' ? `${e.starts_on} 〜 ${e.ends_on}` : EMPLOYEE_INSTRUCTION_MODES.find(m => m.value === e.mode)!.label
}
