import type { TenkoSettings } from '~/types'

/**
 * 企業設定 ③ 中止 (体温・血圧が平時の範囲外) で自動で中断で終えるときに記録する理由・代替措置の既定文
 * (国交省の自動点呼機器認定要領 二十 タ。Refs yhonda-ohishi-alc/alc-app#676)。
 * 設定の文が空ならサーバーがこの文を入れる。設定画面 (TenkoScheduleManager) のプレースホルダと、
 * 「中断で終了」の欄の候補 (TenkoSessionActions。③ かどうかに関係なくいつも入れる) の両方で使う
 */
export const VITALS_CANCEL_REASON_DEFAULT = '体温・血圧が平時の値から外れたため自動で中止'
export const VITALS_CANCEL_ALTERNATIVE_DEFAULT = '点呼を中止。必要な場合は新規に点呼を行う'

/** 設定の理由・代替措置 (空・無い・読めなければ既定文) */
export function vitalsCancelTexts(settings?: Pick<TenkoSettings, 'vitals_cancel_reason' | 'vitals_cancel_alternative_measure'> | null) {
  return {
    reason: settings?.vitals_cancel_reason?.trim() || VITALS_CANCEL_REASON_DEFAULT,
    alternative: settings?.vitals_cancel_alternative_measure?.trim() || VITALS_CANCEL_ALTERNATIVE_DEFAULT,
  }
}
