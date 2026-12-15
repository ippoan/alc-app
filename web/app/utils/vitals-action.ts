import type { TenkoSettings, VitalsOutOfRangeAction } from '~/types'

/**
 * 設定の応答から「体温・血圧が平時の範囲外のときの動き」を取り出す (Refs yhonda-ohishi-alc/alc-app#676)。
 * 欄が無い (サーバーが未対応・行が無い)・知らない値・読めなかった (`null`) ときは ① `interrupt` (今までの動き) とみなす
 */
export function vitalsActionOf(settings: Pick<TenkoSettings, 'vitals_out_of_range_action'> | null | undefined): VitalsOutOfRangeAction {
  const v = settings?.vitals_out_of_range_action
  return v === 'auto_remote' || v === 'cancel' ? v : 'interrupt'
}
