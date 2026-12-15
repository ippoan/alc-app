/**
 * カメラの映像から写真を 1 枚撮る (Refs yhonda-ohishi-alc/alc-app#676)。
 * `useCamera` の `takeSnapshotAsync` と、指静脈の照合のときの写真 ({@link captureCameraPhoto}) が使う。
 */

/** 映っている video の今の 1 コマを JPEG にする。描けなければ null */
export function snapshotVideo(video: HTMLVideoElement): Promise<Blob | null> {
  const canvas = document.createElement('canvas')
  canvas.width = video.videoWidth
  canvas.height = video.videoHeight
  const ctx = canvas.getContext('2d')
  if (!ctx) return Promise.resolve(null)
  ctx.drawImage(video, 0, 0)
  return new Promise(resolve => canvas.toBlob(b => resolve(b), 'image/jpeg', 0.85))
}

/** 撮れなかった理由のコンソールの warn は 1 回だけ (毎回の照合で積もらせない) */
let warned = false

/**
 * 既定のカメラ (前面) を開いて 1 枚撮って閉じる。写真が撮れるまで `settleMs` だけ待つ (開いた直後は暗い・ぼやけるため)。
 * カメラが他で使用中 (NotReadableError)・無い・拒否・失敗は null (warn は 1 回だけ)。**投げない**
 */
export async function captureCameraPhoto(settleMs = 500): Promise<Blob | null> {
  let stream: MediaStream | null = null
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false })
    const video = document.createElement('video')
    video.muted = true
    video.playsInline = true
    video.srcObject = stream
    await video.play()
    await new Promise(resolve => setTimeout(resolve, settleMs))
    return await snapshotVideo(video)
  }
  catch (e) {
    if (!warned) {
      warned = true
      console.warn('[camera-snapshot] 写真を撮れませんでした', e)
    }
    return null
  }
  finally {
    stream?.getTracks().forEach(t => t.stop())
  }
}

/** テスト用: warn を 1 回だけにする覚えを戻す */
export function resetCameraPhotoWarning(): void {
  warned = false
}
