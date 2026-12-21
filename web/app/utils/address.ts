/** 住所の文字の見た目。デジタコの住所は「場所の名前 + 都道府県 + 市区町村 + 残り」が区切りなしでつながって届く */

const PREFECTURE = new RegExp([
  '北海道', '青森県', '岩手県', '宮城県', '秋田県', '山形県', '福島県', '茨城県', '栃木県', '群馬県', '埼玉県', '千葉県', '東京都', '神奈川県',
  '新潟県', '富山県', '石川県', '福井県', '山梨県', '長野県', '岐阜県', '静岡県', '愛知県', '三重県', '滋賀県', '京都府', '大阪府', '兵庫県',
  '奈良県', '和歌山県', '鳥取県', '島根県', '岡山県', '広島県', '山口県', '徳島県', '香川県', '愛媛県', '高知県', '福岡県', '佐賀県', '長崎県',
  '熊本県', '大分県', '宮崎県', '鹿児島県', '沖縄県',
].join('|'), 'g')

const DESIGNATED_CITIES = '札幌|仙台|さいたま|千葉|横浜|川崎|相模原|新潟|静岡|浜松|名古屋|京都|大阪|堺|神戸|岡山|広島|北九州|福岡|熊本'

/** 都道府県のすぐ後ろの市区町村。上から順に試す */
const MUNICIPALITY = new RegExp(`^(?:${[
  // 東京の区
  '[^市区町村]{1,3}区',
  // 政令市は区まで
  `(?:${DESIGNATED_CITIES})市.{1,4}?区`,
  // 郡は町村まで。名前に市が入る郡は余市郡と高市郡だけ。蒲郡市・小郡市・大和郡山市は郡ではない。玉村町と大町町は最初の村・町で切らない
  '(?:余市|高市|[^市区]{1,4}?)郡(?!市|山市)(?:玉村町|大町町|.+?[町村])',
  // 名前の途中に市が入る市は 3 つだけ (「市市」で見ると、阿波市市場町を切り間違える)
  '(?:四日市|廿日市|野々市|.{1,6}?)市',
  // 郡の無い町村 (東京の島)
  '.+?[町村]',
].join('|')})`)

/** 場所の名前・都道府県・市区町村 (分からなければ空)・残り。都道府県が見つからなければ null */
function parseAddress(text: string) {
  // 場所の名前の側にも県名が入ることがあるので、最後の都道府県で切る。重ならないように左から探す
  // (`lastIndexOf` だと「東京都府中市」の中の「京都府」に当たる)
  const prefecture = [...text.matchAll(PREFECTURE)].at(-1)
  if (!prefecture) return null
  const after = text.slice(prefecture.index + prefecture[0].length).trimStart()
  const municipality = MUNICIPALITY.exec(after)?.[0] ?? ''
  return { place: text.slice(0, prefecture.index).trim(), prefecture: prefecture[0], municipality, rest: after.slice(municipality.length).trim() }
}

/**
 * 場所の名前と住所に分け、住所は `都道府県 市区町村 残り` を半角の空白で区切る。場所の名前が無ければ空文字。
 * 都道府県が見つからなければ、全部をそのまま住所として返す。
 */
export function splitAddress(text: string): { place: string, address: string } {
  const p = parseAddress(text)
  if (!p) return { place: '', address: text }
  return { place: p.place, address: [p.prefecture, p.municipality, p.rest].filter(Boolean).join(' ') }
}

/** 住所の都道府県と市区町村 (市区町村が分からなければ空)。都道府県が見つからなければ null */
export function prefectureOf(text: string): { prefecture: string, municipality: string } | null {
  const p = parseAddress(text)
  return p && { prefecture: p.prefecture, municipality: p.municipality }
}
