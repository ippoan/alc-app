// 顔検出を単一 Web Worker で実行 (OOM 対策: WASM ランタイム重複を排除)
// 全モデル (BlazeFace + FaceMesh + FaceRes) を 1 Worker にロードし、
// detect-lite / detect-full メッセージで description.enabled を切り替え
// N フレームに 1 回 detect-full を挟んで embedding をバックグラウンド取得

export const NORM_SIZE = 720
export const FACE_MODEL_VERSION = 'faceres-wasm-square720-v4'

// --- Worker ---
let worker: Worker | null = null
const workerReady = ref(false)
let pendingResolve: ((result: any) => void) | null = null
let pendingReject: ((err: Error) => void) | null = null

// embedding をバックグラウンドで蓄積
const latestEmbedding = ref<number[] | null>(null)
let frameCounter = 0
const FULL_DETECT_INTERVAL = 4 // N フレームに 1 回 full detect
/** 次の検出を必ず full にする (refreshEmbedding で立てる) */
let refreshRequested = false

const isReady = computed(() => workerReady.value)
const isLoading = ref(false)
const error = ref<string | null>(null)
/** 読み込みの世代。読み込みの途中で terminateAll されたら進める (古い読み込みの後始末に今の状態を触らせない) */
let loadGeneration = 0
/** 読み込みの途中の load を終わらせる (terminate した Worker からは ready も error も来ない) */
let abortLoad: (() => void) | null = null
/** 読み込みの途中の load。重ねて呼ばれたら同じものを待たせる (失敗も伝わる) */
let loading: Promise<void> | null = null
/** 続けて失敗した回数 (待つ上限を延ばす。遅い端末で読み終わる前に打ち切り続けないように) */
let loadFailures = 0
/**
 * モデルの読み込みを待つ上限。通信やブラウザの保存領域が応答しないと Worker から何も返らず、
 * 「モデル読み込み中」のまま止まるので、過ぎたら失敗にして Worker を作り直させる。失敗のたびに倍 (4 倍まで)
 */
export const FACE_MODEL_LOAD_TIMEOUT_MS = 30_000
/** 読み込みの成否のログの印 (端末の診断ログへ上がる。`APP_LOG_TAGS`) */
const LOG_TAG = '[FaceModel]'

function createWorker() {
  return new Worker(
    new URL('../workers/face-detect.worker.ts', import.meta.url),
    { type: 'module' },
  )
}

function handleMessage(e: MessageEvent) {
  const { type } = e.data

  if (type === 'result-lite' || type === 'result-full') {
    // full の場合は embedding を蓄積
    if (type === 'result-full') {
      const emb = e.data.face?.[0]?.embedding
      if (emb && emb.length > 0) {
        latestEmbedding.value = emb
        // 取り直しは取れるまで続ける (顔が外れたフレームで指示が消えないように)
        refreshRequested = false
      }
    }

    if (pendingResolve) {
      pendingResolve({ face: e.data.face, gesture: e.data.gesture })
      pendingResolve = null
      pendingReject = null
    }
  }
  else if (type === 'error' && pendingReject) {
    pendingReject(new Error(e.data.message))
    pendingResolve = null
    pendingReject = null
  }
}

export function useFaceDetection() {

  function load(): Promise<void> {
    if (worker && workerReady.value) return Promise.resolve()
    if (loading) return loading
    const started = startLoad()
    loading = started
    const clear = () => { if (loading === started) loading = null }
    started.then(clear, clear)
    return started
  }

  async function startLoad() {
    isLoading.value = true
    error.value = null
    const gen = ++loadGeneration
    const t0 = performance.now()
    let timer: ReturnType<typeof setTimeout> | undefined

    try {
      worker = createWorker()
      await new Promise<void>((resolve, reject) => {
        abortLoad = resolve
        timer = setTimeout(
          () => reject(new Error('顔認証の準備が終わりませんでした')),
          FACE_MODEL_LOAD_TIMEOUT_MS * 2 ** Math.min(loadFailures, 2),
        )
        worker!.onmessage = (e: MessageEvent) => {
          if (e.data.type === 'ready') {
            workerReady.value = true
            worker!.onmessage = handleMessage
            resolve()
          }
          else if (e.data.type === 'error') reject(new Error(e.data.message))
        }
        // Worker の script 自体が読めない (dev の依存の再最適化で古い chunk を掴んだ等) と message は来ない。
        // 受けないと「モデル読み込み中」のまま止まるので、ここで失敗にする (Refs ippoan/alc-app#975)
        worker!.onerror = (e: ErrorEvent) => {
          e.preventDefault?.()
          reject(new Error(`顔検出の読み込みに失敗しました${e.message ? ` (${e.message})` : ''}`))
        }
        worker!.postMessage({ type: 'init' })
      })
      if (gen === loadGeneration) {
        loadFailures = 0
        console.log(`${LOG_TAG} ready ${(performance.now() - t0).toFixed(0)}ms`)
      }
    }
    catch (e) {
      error.value = e instanceof Error ? e.message : '顔検出モデルの読み込みに失敗しました'
      loadFailures++
      console.warn(`${LOG_TAG} failed ${(performance.now() - t0).toFixed(0)}ms n=${loadFailures} ${error.value}`)
      // 壊れた Worker を残すと次の load が「読み込み済み」と見て何もしない
      worker?.terminate()
      worker = null
      throw e
    }
    finally {
      clearTimeout(timer)
      if (gen === loadGeneration) {
        isLoading.value = false
        abortLoad = null
      }
    }
  }

  // 検出ループから呼ばれる
  // N フレームに 1 回 detect-full で embedding 取得 (未取得時のみ)
  async function detect(video: HTMLVideoElement): Promise<any> {
    if (!worker || !workerReady.value) throw new Error('Worker not loaded')

    const bitmap = await createImageBitmap(video)
    frameCounter++

    // 取り直しの指示がある、または embedding 未取得 かつ N フレームに 1 回 → detect-full
    const useFull = refreshRequested || (!latestEmbedding.value && (frameCounter % FULL_DETECT_INTERVAL === 0))
    const messageType = useFull ? 'detect-full' : 'detect-lite'

    return new Promise((resolve, reject) => {
      pendingResolve = resolve
      pendingReject = reject
      worker!.postMessage({ type: messageType, bitmap }, [bitmap])
    })
  }

  /**
   * 次の検出から、新しい特徴量が取れるまで detect-full にする (Refs ippoan/alc-app#975)。
   * 目を閉じて開けた直後に呼び、閉眼中・位置合わせ前の顔で照合しないようにする。
   * 今の特徴量は捨てない (捨てると画面の「特徴量」の札が目を開けた途端に NG になり、やり直しに見える)。
   * 新しいものが届いたかは latestEmbedding の差し替わりで見る
   */
  function refreshEmbedding() {
    refreshRequested = true
  }

  /** Worker を terminate してメモリ解放 */
  function terminateAll() {
    // 読み込みの途中なら終わらせる。残すと isLoading が立ったままになり、次の load が何もしない
    if (isLoading.value) console.log(`${LOG_TAG} aborted`)
    loadGeneration++
    loading = null
    isLoading.value = false
    abortLoad?.()
    abortLoad = null
    if (worker) {
      worker.terminate()
      worker = null
      workerReady.value = false
      pendingResolve = null
      pendingReject = null
    }
    latestEmbedding.value = null
    frameCounter = 0
    refreshRequested = false
    console.log('[FaceDetection] worker terminated, memory released')
  }

  function getHuman() {
    return null
  }

  return {
    isReady: readonly(isReady),
    isLoading: readonly(isLoading),
    error: readonly(error),
    latestEmbedding: readonly(latestEmbedding),
    load,
    detect,
    refreshEmbedding,
    terminateAll,
    getHuman,
    NORM_SIZE,
    FACE_MODEL_VERSION,
  }
}
