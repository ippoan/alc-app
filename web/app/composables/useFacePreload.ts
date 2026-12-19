/**
 * 顔認証の顔データとモデルを、使う前に読んでおく (`pages/index.vue` に 1 つ置く)。
 * 顔認証を押してから全員ぶんの顔データとモデルを読むと、始まるまで待たされるため。
 *
 * 部品でなくページに置くのは、通常点呼から遠隔点呼・自動点呼へ移っても (画面の部品が入れ替わっても)
 * 読んだモデルをそのまま使うため。
 *
 * - 顔データ: 対象の画面になったときと {@link FACE_PRELOAD_INTERVAL_MS} ごとに取る (取るだけ。端末の顔は上げない)。
 *   鍵は開いた直後はまだ取れていないことが多いので、失敗したら {@link FACE_PRELOAD_RETRY_MS} 後にやり直す。
 *   間に登録し直された人は、`FaceIdentityOption` が登録時刻を見て取り直す
 * - モデル: 空いている (`busy` でない) のに読まれていなければ読む。顔認証は終わるたびに Worker を捨てるので、
 *   点呼・通話が終わって空いたら読み直す。途中では読まない (メモリと CPU を測定・通話に空ける)
 */
export const FACE_PRELOAD_INTERVAL_MS = 30 * 60 * 1000
/** 顔データ・モデルが読めなかったときにやり直すまで */
export const FACE_PRELOAD_RETRY_MS = 60 * 1000
/** 空いてからモデルを読むまで (顔認証の画面が片付くのを待つ) */
export const FACE_PRELOAD_IDLE_MS = 2000

/** 先読みする画面。`seat` = 点呼受付 (席の鍵)、`kiosk` = 運行者の点呼の画面、null = 先読みしない */
export type FacePreloadMode = 'seat' | 'kiosk' | null

export function useFacePreload(mode: () => FacePreloadMode, busy: () => boolean) {
  const { sync, syncError } = useFaceSync({ auto: false })
  const { isReady, isLoading, error, load, terminateAll } = useFaceDetection()
  let dataTimer: ReturnType<typeof setTimeout> | undefined
  let modelTimer: ReturnType<typeof setTimeout> | undefined
  /** 画面が替わったら進める (待っていた古い同期に次の予約をさせない) */
  let generation = 0

  async function preloadData(gen: number) {
    await sync({ force: true, downloadOnly: true, ...(mode() === 'seat' ? { scope: 'manager-device' as const } : {}) })
    if (gen !== generation) return
    dataTimer = setTimeout(preloadData, syncError.value ? FACE_PRELOAD_RETRY_MS : FACE_PRELOAD_INTERVAL_MS, gen)
  }

  function stop() {
    generation++
    clearTimeout(dataTimer)
    clearTimeout(modelTimer)
    terminateAll()
  }

  onMounted(() => {
    watch(mode, (now, before) => {
      if (before) stop()
      if (now) void preloadData(++generation)
    }, { immediate: true })

    watch([mode, busy, isReady, isLoading], () => {
      clearTimeout(modelTimer)
      if (!mode() || busy() || isReady.value || isLoading.value) return
      modelTimer = setTimeout(() => {
        // 失敗は error に入る (isLoading が下りて、間を置いてやり直す)
        load().catch(() => {})
      }, error.value ? FACE_PRELOAD_RETRY_MS : FACE_PRELOAD_IDLE_MS)
    }, { immediate: true })
  })

  onUnmounted(() => {
    if (mode()) stop()
  })
}
