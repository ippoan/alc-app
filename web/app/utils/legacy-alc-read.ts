/**
 * 旧アルコール検知機の記録の読み方 (「旧検知機」のタブと、着信履歴に混ぜる測定で同じ。Refs ippoan/alc-app#1114・#1130)。
 * 読んだ記録はどこにも保存しない。
 */
import type { LegacyAlcReply } from '~/utils/legacy-alc'
import { fetchLegacyAlcReplies } from '~/utils/legacy-alc-request'
import { answerLegacyAlcRead, hasLegacyAlcDir, type LegacyAlcDirs } from '~/utils/legacy-alc-source'

/**
 * 読めた所から `show` へ渡す (`label` は出どころ)。`isCancelled` が真になったら渡さない。
 *
 * - フォルダを保存した PC では、自分の拡張から直接読んで先に渡す。そのあと、ほかの旧検知機の PC にも頼み、届いたら合わせて渡す。
 *   つながらない・返事が無い・席の鍵が無いのは、自分の記録を見るのに関係ないので投げない
 * - ほかの PC では、旧検知機の PC の画面に読ませる。つながらなければ投げる
 */
export async function readLegacyAlc(
  dirs: LegacyAlcDirs, isCancelled: () => boolean, show: (replies: LegacyAlcReply[], label: string) => void,
): Promise<void> {
  if (!hasLegacyAlcDir(dirs)) {
    const replies = await fetchLegacyAlcReplies(isCancelled)
    if (replies && !isCancelled()) show(replies, '旧検知機の PC の記録')
    return
  }
  const own = await answerLegacyAlcRead(dirs, 'direct')
  if (isCancelled()) return
  show([own], 'この PC の記録')
  const others = await fetchLegacyAlcReplies(isCancelled).catch(() => null)
  if (others && !isCancelled()) show([own, ...others], 'この PC とほかの旧検知機の PC の記録')
}
