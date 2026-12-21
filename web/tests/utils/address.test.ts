import { describe, it, expect } from 'vitest'
import { prefectureOf, splitAddress } from '~/utils/address'

describe('splitAddress', () => {
  // `場所の名前 | 住所` (場所の名前が無ければ住所だけ)。期待する形から空白と区切りを抜いたものを渡す
  it.each([
    '架空市場 | 長崎県 佐世保市 干尽町',
    '長崎県 佐世保市 干尽町',
    // 場所の名前の側に県・市が入る
    '架空県トラック協会 | 長崎県 大村市 架空町1',
    '福岡県トラック協会 | 長崎県 諫早市 架空町',
    '長崎市架空市場 | 福岡県 福岡市博多区 架空1丁目',
    // 政令市は区まで、東京は区か市町村
    '静岡県 静岡市清水区 架空町',
    '愛知県 名古屋市中村区 架空町',
    '神奈川県 横浜市保土ケ谷区 架空町',
    '東京都 千代田区 架空1',
    '東京都 町田市 原町田',
    '東京都 府中市 架空町',
    '東京都 西多摩郡瑞穂町 架空',
    '東京都 八丈町 架空',
    // 郡は町村まで
    '熊本県 球磨郡山江村 架空',
    '広島県 山県郡安芸太田町 架空',
    '福岡県 遠賀郡遠賀町 架空',
    '群馬県 佐波郡玉村町 架空',
    '佐賀県 杵島郡大町町 架空',
    '北海道 余市郡余市町 架空町',
    '奈良県 高市郡高取町 架空',
    '奈良県 高市郡明日香村 架空',
    '山形県 西村山郡河北町 架空',
    // 名前の中に市・郡・町・村を含む市
    '三重県 四日市市 架空町',
    '広島県 廿日市市 架空',
    '石川県 野々市市 架空町',
    '千葉県 市川市 架空',
    '千葉県 市原市 架空',
    '奈良県 大和郡山市 架空町',
    '福島県 郡山市 架空町',
    '愛知県 蒲郡市 架空町',
    '福岡県 小郡市 架空',
    '岐阜県 郡上市 八幡町架空',
    '新潟県 十日町市 架空町',
    '長野県 大町市 架空',
    '新潟県 村上市 架空町',
    '東京都 東村山市 架空町',
    '東京都 武蔵村山市 架空',
    '長崎県 大村市 架空町',
    // 市・郡のすぐ後ろに紛らわしい字が続く
    '徳島県 阿波市 市場町架空',
    '山口県 山口市 小郡架空町',
    '鹿児島県 いちき串木野市 架空',
    // 残りが無い・市区町村が分からない
    '長崎県 佐世保市',
    '長崎県 架空',
    '長崎県',
  ])('★ %s', (expected) => {
    const [address, place = ''] = expected.split(' | ').reverse()
    expect(splitAddress(expected.replace(/[ |]/g, ''))).toEqual({ place, address })
    // もう区切ってあるものは変えない
    expect(splitAddress(`${place} ${address}`)).toEqual({ place, address })
  })

  it('都道府県が見つからない文字は、全部を住所として返す', () => {
    expect(splitAddress('架空市1')).toEqual({ place: '', address: '架空市1' })
    expect(splitAddress('')).toEqual({ place: '', address: '' })
  })
})

describe('prefectureOf', () => {
  it.each([
    ['架空市場長崎県佐世保市干尽町', { prefecture: '長崎県', municipality: '佐世保市' }],
    ['福岡県福岡市博多区架空1丁目', { prefecture: '福岡県', municipality: '福岡市博多区' }],
    ['北海道', { prefecture: '北海道', municipality: '' }],
  ])('%j の都道府県と市区町村', (text, want) => {
    expect(prefectureOf(text)).toEqual(want)
  })
  it('都道府県が無ければ null', () => {
    expect(prefectureOf('架空市場')).toBeNull()
  })
})
