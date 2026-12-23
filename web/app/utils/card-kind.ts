/**
 * かざしたカードの種別を 5 値に畳み込む 1 か所 (Refs ippoan/rust-alc-api#644)。
 *
 * サーバの `card_kind` は `'license'` / `'felica_idm'` / `'nfca_uid'` / `'manual'` (画面で社員番号を打った打刻) /
 * `'phone'` (社員証の代わりの携帯) / `null`
 * を返す (`null` はブラウザ経由の打刻や、種別が記録されていない古い行)。
 * **`null` を「その他」に倒さない** — ブラウザ経由の打刻は実態として免許証の
 * 読み取りが主なので、「その他」と表示すると嘘になる。`'unknown'` (画面では
 * 「—」) が正直。
 *
 * サーバがこのフィールドをまだ返さない間 (#c644-5 が未反映) は `undefined` に
 * なりうるので、型では表さず防御的に受け取る。
 */
export type CardKind = 'license' | 'other' | 'manual' | 'phone' | 'unknown'

/**
 * 打刻に載せるカードの種別 (サーバの `card_kind` と同じ語)。機体が自分で送る打刻は
 * 既に載せている。**画面が書く打刻もこれを載せる** — 載せないと `null` になり、
 * 打刻履歴で免許証/IC のどちらの印も出ない。
 * `manual` は画面で社員番号を打った打刻、`phone` は本人の携帯で人を決めた打刻 (どちらも名目の card_id はその人の免許証。
 * 携帯は、一緒に読めた本人の登録済みカードのこともある)。
 */
export type PunchCardKind = 'license' | 'felica_idm' | 'nfca_uid' | 'manual' | 'phone'

/** 機体の `card_kind=` の値を打刻の種別として受ける (知らない値は `undefined` = 載せない。機体は `manual`・`phone` を名乗れない) */
export function punchCardKindOf(k: string | null | undefined): PunchCardKind | undefined {
  return k === 'license' || k === 'felica_idm' || k === 'nfca_uid' ? k : undefined
}

export function cardKindOf(k: string | null | undefined): CardKind {
  if (k === 'license') return 'license'
  if (k === 'felica_idm' || k === 'nfca_uid') return 'other'
  if (k === 'manual' || k === 'phone') return k
  return 'unknown'
}
