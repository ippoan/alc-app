import type { SafetyJudgment } from '~/types'

/** 安全判定の不合格項目の表示名 (体温・血圧・自己申告で中断したとき) */
const FAIL_ITEM_LABELS: Record<string, string> = {
  illness: '疾病',
  fatigue: '疲労',
  sleep_deprivation: '睡眠不足',
  systolic: '収縮期血圧',
  diastolic: '拡張期血圧',
  temperature: '体温',
}

/** 安全判定の不合格項目を表示名で (知らない項目はそのまま)。判定が無ければ空 */
export function failedItemLabels(judgment: Pick<SafetyJudgment, 'failed_items'> | null | undefined): string[] {
  return (judgment?.failed_items ?? []).map(item => FAIL_ITEM_LABELS[item] ?? item)
}
