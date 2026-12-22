/**
 * 着信履歴 (`PhoneCallHistory`) と点呼簿 (`TenkoSheetView`) で共通の、選んだ着信・測定に印を付けるキー。
 * `e.code` で見る (日本語入力が入っていても同じ値)。A は位置の地図 (呼ぶ側で扱う)
 */
import type { PhoneCallTenkoKind } from '~/types'

export const KIND_KEYS: Readonly<Record<string, PhoneCallTenkoKind>> = { KeyS: 'pre', KeyD: 'mid', KeyF: 'post' }
export const MOVE_KEYS: Readonly<Record<string, number>> = { ArrowUp: -1, ArrowDown: 1 }

/** 選んだ行と画面の端の間に空ける幅 (px)。右下に固定の版の表示に隠れない高さ */
const ROW_MARGIN = 32

/** 選んだ行が画面の外なら、見える所まで画面を動かす */
export function scrollToRow(row: HTMLElement) {
  row.scrollIntoView({ block: 'nearest' })
  // 端に張り付いたら余白の分だけ動かす (`scroll-margin` は、枠からはみ出す分をブラウザが切り捨てる)
  const rect = row.getBoundingClientRect()
  const over = Math.max(rect.bottom + ROW_MARGIN - window.innerHeight, 0) || Math.min(rect.top - ROW_MARGIN, 0)
  if (over) window.scrollBy(0, over)
}
