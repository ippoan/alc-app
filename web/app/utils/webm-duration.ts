/**
 * MediaRecorder で録った webm は長さの情報を持たず `duration === Infinity` になり、
 * シークバーが効かない。既知の回避: 一度末尾近くまで seek すると duration が確定する。
 * `<video @loadedmetadata="onWebmLoadedMetadata" @timeupdate="onWebmTimeUpdate">` の 2 つで使う
 * (測定の録画・通話の録画で共用)。
 */
export function onWebmLoadedMetadata(e: Event) {
  const video = e.target as HTMLVideoElement
  if (video.duration === Infinity) {
    video.currentTime = 1e101
  }
}

/** 末尾へ飛ばした後、長さが確定したら頭に戻す */
export function onWebmTimeUpdate(e: Event) {
  const video = e.target as HTMLVideoElement
  if (video.currentTime > 1e100) {
    video.currentTime = 0
  }
}
