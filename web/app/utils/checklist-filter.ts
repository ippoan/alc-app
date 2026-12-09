/**
 * チェックボックスの一覧の絞り込み (「点呼の営業所」の運行管理者・車検証の組・車両・点呼端末)。
 * 入れた文字を含む項目だけ残す。大文字小文字・全角半角を区別せず (NFKC + 小文字)、空白は無視する。
 * 選んである項目は絞り込みで隠さない (外したことに気付かないのを防ぐ)。「選択中だけ」なら選んである項目だけ
 */

/** 比べるための形。NFKC で全角英数・半角カナをそろえ、小文字にし、空白 (全角を含む) を除く */
export function normalizeSearchText(s: string): string {
  return s.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
}

/** 項目の文字のどれかが検索語を含むか。検索語が空 (空白だけを含む) なら常に一致。null・undefined の文字は飛ばす */
export function matchesSearch(query: string, texts: readonly (string | null | undefined)[]): boolean {
  const q = normalizeSearchText(query)
  if (!q) return true
  return texts.some(t => t != null && normalizeSearchText(t).includes(q))
}

export interface ChecklistFilter<T> {
  /** 検索欄の文字 */
  query: string
  /** 「選択中だけ」 */
  selectedOnly: boolean
  /** その項目が選んであるか */
  isSelected: (item: T) => boolean
  /** 検索の対象にする文字 (表示名・ID など) */
  texts: (item: T) => readonly (string | null | undefined)[]
}

/** 表示する項目 (元の順のまま)。選んである項目は常に残す */
export function filterChecklist<T>(items: readonly T[], f: ChecklistFilter<T>): T[] {
  return items.filter((item) => {
    if (f.isSelected(item)) return true
    if (f.selectedOnly) return false
    return matchesSearch(f.query, f.texts(item))
  })
}
