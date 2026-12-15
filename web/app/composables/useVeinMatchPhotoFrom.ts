import { setVeinMatchPhotoSource } from '~/utils/vein-module'

/**
 * 画面で起きているカメラ (`useCamera`) を、指静脈の照合のときの写真の出どころにする (Refs yhonda-ohishi-alc/alc-app#676)。
 * カメラが起きている間だけ登録し、止まったら・画面が外れたら外す (外れている間は既定のカメラを開いて撮る)。
 * 同じカメラを 2 つ開かないため (キオスクの本人確認のカメラ・顔認証)
 */
export function useVeinMatchPhotoFrom(camera: { isActive: Readonly<Ref<boolean>>, takeSnapshotAsync: () => Promise<Blob | null> }): void {
  watch(camera.isActive, (active) => {
    setVeinMatchPhotoSource(active ? camera.takeSnapshotAsync : null)
  }, { immediate: true })
  onUnmounted(() => setVeinMatchPhotoSource(null))
}
