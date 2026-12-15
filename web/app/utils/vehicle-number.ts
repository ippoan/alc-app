/**
 * 車番の表示用の整形 (Refs yhonda-ohishi-alc/alc-app#676)。
 *
 * 表示用。空白を詰める。保存値は変えない。
 * 車検証から来る `vehicle_number` は全角空白 (U+3000) と半角空白が先頭・間に入っている
 * (例: 「長崎　１００　か　３７２８」)。表示のときだけ空白をすべて取り除いて左に詰める。
 * 全角の数字・かなはそのまま (変換しない)。CSV・API に渡す値には使わない。
 * 空・null・undefined は ''。
 */
export function formatVehicleNumber(v: string | null | undefined): string {
  return (v ?? '').replace(/[\s　]+/g, '')
}
