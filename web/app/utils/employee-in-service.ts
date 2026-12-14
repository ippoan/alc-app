import type { ApiEmployee } from '~/types'

/** 退職日を過ぎた人を外す判定 (今日が退職日なら在籍とみなす)。`today` は `YYYY-MM-DD` */
export function inService(e: Pick<ApiEmployee, 'retire_date'>, today: string): boolean {
  return !e.retire_date || e.retire_date >= today
}
