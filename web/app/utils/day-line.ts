/** 新しい順の表 (着信履歴・点呼履歴) の、日付の切り替わりに引く太い線 */
import { jstTodayDate } from '~/utils/jst'

/**
 * 上の行と日付 (日本時間) が違う行に付けるクラス。一番上の行 (`above` なし) には付けない。
 * 枠線でなく内側の影で引く — 行の高さを変えず、選んだ行の背景や左の線とも重ならない
 */
export function dayLineClass(at: string, above: string | undefined): string | undefined {
  return above !== undefined && jstTodayDate(new Date(at)) !== jstTodayDate(new Date(above))
    ? 'shadow-[inset_0_3px_0_0_theme(colors.gray.500)]'
    : undefined
}
