// チェックボックスの一覧の絞り込み。値は架空。
import { describe, it, expect } from 'vitest'
import { filterChecklist, matchesSearch, normalizeSearchText } from '~/utils/checklist-filter'

describe('normalizeSearchText', () => {
  it('全角英数・半角カナをそろえ、小文字にし、空白 (全角を含む) を除く', () => {
    expect(normalizeSearchText('ＫＵＳＨＩＲＯ　Vein Station')).toBe('kushiroveinstation')
    expect(normalizeSearchText('ｸｼﾛ ３５４５')).toBe('クシロ3545')
  })
})

describe('matchesSearch', () => {
  it('空・空白だけの検索語は常に一致', () => {
    expect(matchesSearch('', [])).toBe(true)
    expect(matchesSearch(' 　', ['釧路'])).toBe(true)
  })

  it('どれかの文字が部分一致すれば一致。null・undefined は飛ばす', () => {
    expect(matchesSearch('kushiro', [null, undefined, 'Kushiro の Vein Station'])).toBe(true)
    expect(matchesSearch('３５４５', ['釧路', 'alarm:35450000'])).toBe(true)
    expect(matchesSearch('釧 路', ['釧路営業所'])).toBe(true)
    expect(matchesSearch('帯広', ['釧路', null])).toBe(false)
  })
})

describe('filterChecklist', () => {
  const items = [
    { id: 'a', name: '釧路の Vein Station' },
    { id: 'b', name: '長崎の点呼端末' },
    { id: 'c', name: '帯広の点呼端末' },
  ]
  const base = { query: '', selectedOnly: false, isSelected: (x: { id: string }) => x.id === 'c', texts: (x: { id: string, name: string }) => [x.name, x.id] }

  it('検索語が空なら全部 (元の順)', () => {
    expect(filterChecklist(items, base).map(x => x.id)).toEqual(['a', 'b', 'c'])
  })

  it('一致する項目と、選んである項目を残す', () => {
    expect(filterChecklist(items, { ...base, query: '釧路' }).map(x => x.id)).toEqual(['a', 'c'])
    expect(filterChecklist(items, { ...base, query: 'B' }).map(x => x.id)).toEqual(['b', 'c'])
  })

  it('「選択中だけ」なら検索語に関わらず選んである項目だけ', () => {
    expect(filterChecklist(items, { ...base, selectedOnly: true, query: '釧路' }).map(x => x.id)).toEqual(['c'])
  })
})
