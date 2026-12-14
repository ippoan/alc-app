// 顔の枠を映像の上に重ねるための座標の変換 (Refs ippoan/alc-app#975)
//
// 検出はカメラのコマの中央の正方形 (短辺) を NORM_SIZE に縮めて行う (face-detect.worker)。
// 画面の映像は object-cover なので、窓の縦横比によって左右か上下が切れる。
// 検出の座標 (正方形の中) を、窓の中の位置に直す。

export interface OverlayTransform {
  /** 検出の座標 1 あたりの窓の px */
  k: number
  /** 検出の座標 0 が来る窓の位置 */
  ox: number
  oy: number
}

/**
 * w×h の窓に vw×vh のコマを object-cover で出しているとき、norm×norm の検出座標を窓の px に直す係数。
 * コマの大きさがまだ分からなければ null。
 */
export function overlayTransform(w: number, h: number, vw: number, vh: number, norm: number): OverlayTransform | null {
  if (!(vw > 0 && vh > 0 && norm > 0)) return null
  const cover = Math.max(w / vw, h / vh)
  const square = Math.min(vw, vh) * cover
  return { k: square / norm, ox: (w - square) / 2, oy: (h - square) / 2 }
}
