/**
 * 点呼の実施場所の表示 (Refs yhonda-ohishi-alc/alc-app#676)。
 *
 * 実施場所は端末が所属する営業所の「名称 (所在地)」を「、」でつないだ値 (alc-measurements-worker の
 * `device_office_location`)。1 か所が 2 社の本社営業所を兼ねると同じ名前が 2 回並ぶ
 * (「本社営業所 (長崎)、本社営業所 (長崎)」) ので、表示の前に同じ名前を 1 つにまとめる。並びは最初に出た順
 */
export function uniqueTenkoLocation(location: string | null | undefined): string | null {
  if (!location) return null
  return [...new Set(location.split('、').map(s => s.trim()).filter(Boolean))].join('、') || null
}
