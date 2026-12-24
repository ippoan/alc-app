<script setup lang="ts">
import type { FaceAuthResult } from '~/types'
import { faceGuide, FACE_MIN_SCORE, FACE_SIZE_MIN, FACE_SIZE_MAX } from '~/utils/face-guide'
import { overlayTransform } from '~/utils/face-overlay'
import { initialEyeChallenge, stepEyeChallenge, eyeAspectRatio, type EyePhase } from '~/utils/eye-close-challenge'
import { preloadEyeCues, playEyeCue } from '~/utils/voice-cue'
import { reportFaceEvent, type FaceLogContext } from '~/utils/face-event'
import type { FaceEventReason } from '~/utils/api'
import { getFaceDescriptor } from '~/utils/face-db'
import { FACE_MODEL_VERSION } from '~/composables/useFaceDetection'

const props = defineProps<{
  employeeId: string
  mode: 'verify' | 'register'
  demoMode?: boolean
  /**
   * 照合 (mode="verify") の結果をサーバーへ送る先の画面 (Refs ippoan/alc-app#975)。渡すと、この画面が閉じるまでの回を
   * 1 回として、通った (`match`) か通らずに終わった (`nomatch`。理由付き) を、一番近かった一致度・顔の写真と一緒に 1 回だけ送る。
   * 省くと送らない (デモ・登録)
   */
  logContext?: FaceLogContext
  /** 登録 (mode="register") でマスクありの顔として、この端末にだけ保存する (サーバーへは送らない。Refs ippoan/alc-app#1015) */
  masked?: boolean
  /** 照合 (mode="verify") でこの端末のマスクありの顔にも当てる (どちらかに合えば通す。マスクなしが無ければ今どおり止まる) */
  allowMasked?: boolean
  /** 画面の左上に 1 コマごとの値 (段・基準比・EAR・顔の数・大きさ・信頼度・処理時間) を小さく出す (顔認証の確認の画面) */
  debug?: boolean
}>()

const emit = defineEmits<{
  result: [result: FaceAuthResult]
  registered: [snapshot: Blob | null]
  /** 「× 中止」を押した (カメラと検出は止めてある)。開いた画面が直前の画面へ戻す */
  cancel: []
}>()

const { verify, register, registerMasked } = useFaceAuth()
const { isReady, isLoading, error: modelError, load, detect, latestEmbedding, refreshEmbedding, terminateAll, NORM_SIZE } = useFaceDetection()
const { videoRef, start, stop, isActive: isCameraActive, takeSnapshotAsync, permissionDenied } = useCamera()
// 顔認証を出している間の指静脈の照合の写真 (認証の履歴) はこのカメラから撮る
useVeinMatchPhotoFrom({ isActive: isCameraActive, takeSnapshotAsync })
const { deviceModel } = useFingerprint()

/** `no_template`: 端末にこの人の顔のデータが無いので照合できない (カメラを止めて案内だけ出す。Refs ippoan/alc-app#1015) */
const status = ref<'checking' | 'detecting' | 'success' | 'fail' | 'no_template'>('checking')
const similarity = ref(0)
const waitingConfirm = ref(false)
const cameraError = ref<string | null>(null)
/** 「目を閉じて → 開けて」の進み具合 (Refs ippoan/alc-app#975。以前のまばたき判定の置き換え) */
const eye = shallowRef(initialEyeChallenge())
const overlayCanvas = ref<HTMLCanvasElement | null>(null)
const lastGoodEmbedding = ref<number[] | null>(null)
/** 目を開け直したときに持っていた特徴量。これと違うものが届くまでは照合・登録に使わない */
let staleEmbedding: readonly number[] | null = null
const frameCount = ref(0)
/** 今のコマの生の値 (札の保ちに関わらず。ログ・debug の表示用) */
const raw = reactive({ faces: 0, present: false, ear: Number.NaN, r: Number.NaN, size: 0, score: 0, ms: 0 })

// --- Face detection checks ---
const checks = reactive({
  faceCount: { label: '顔検出', status: false, val: '' },
  faceConfidence: { label: '信頼度', status: false, val: '' },
  faceSize: { label: '顔サイズ', status: false, val: '' },
  facingCenter: { label: '正面向き', status: false, val: '' },
  blink: { label: '目を閉じる', status: false, val: '' },
  descriptor: { label: '特徴量', status: false, val: '' },
})

const allChecksPassed = computed(() =>
  Object.values(checks).every(c => c.status),
)

// --- 利用者向けの案内 (Refs ippoan/alc-app#975) ---
const seen = reactive({ faceCount: 0, score: 0, size: 0, facing: null as string | null })
const guide = computed(() => faceGuide({
  cameraReady: isCameraActive.value,
  modelLoading: isLoading.value,
  faceCount: seen.faceCount,
  score: seen.score,
  size: seen.size,
  facing: seen.facing,
  eyePhase: eye.value.phase,
  hasDescriptor: checks.descriptor.status,
}))
// 案内帯が出している項目 (最初に満たしていないもの) を右の札で目立たせる
const firstFailedCheck = computed(() =>
  (Object.keys(checks) as (keyof typeof checks)[]).find(k => !checks[k].status) ?? null,
)
// 近い・遠いの帯 (案内帯のすぐ下。顔が映っていれば案内の順番に関わらず常に出す)
const distance = computed(() => {
  if (seen.faceCount === 0) return null
  if (seen.size < FACE_SIZE_MIN) return { text: 'もっと近づいて ↑', cls: 'bg-red-600/90 text-white' }
  if (seen.size > FACE_SIZE_MAX) return { text: '少し離れて ↓', cls: 'bg-red-600/90 text-white' }
  return { text: '距離 OK', cls: 'bg-green-600 text-white' }
})
const guideBandClass = computed(() => ({
  act: 'bg-amber-500 text-black',
  ok: 'bg-green-600 text-white',
  wait: 'bg-gray-700/90 text-white',
}[guide.value.tone]))
// --- Detection loop (throttled to ~3-5fps) ---
let loopTimer: ReturnType<typeof setTimeout> | null = null
/** 「× 中止」を押した後 (検出の途中のフレームが戻ってきても次を回さない) */
let cancelled = false

// --- 照合の回の記録 (logContext を渡されたときだけ送る) ---
// 1 回 = 照合 1 回か、照合せずに閉じるまで。合わなかったらその場で送り、「やり直す」で次の回を始める
// (撮り直しも 1 回ずつ不一致メールに数える。Refs ippoan/alc-app#1015)
/** この回で送った (通った・終わった) */
let reported = false
/** 1 度でも顔が映った */
let sawFace = false
/** 「目を閉じて」の段まで進んだ */
let eyeStarted = false
/** 照合した中で一番近かった一致度 (照合していなければ null) */
let bestSimilarity: number | null = null
/** 照合が合わなかったときの写真 (終わった時点で顔が映っていないことがあるので、合わなかった瞬間を残す) */
let missSnapshot: Promise<Blob | null> | null = null

/** 通らずに終わった理由。分かっていることのうち一番具体的なもの */
function endReason(): FaceEventReason {
  if (cameraError.value) return 'camera_error'
  if (modelError.value) return 'model_error'
  if (bestSimilarity !== null) return 'low_similarity'
  if (eyeStarted && eye.value.phase !== 'done') return 'liveness_timeout'
  if (!sawFace) return 'no_face'
  return 'cancelled'
}

function report(result: 'match' | 'nomatch', photo?: Blob | null | Promise<Blob | null>) {
  const ctx = props.logContext
  if (reported || !ctx || props.mode !== 'verify' || props.demoMode) return
  reported = true
  reportFaceEvent({
    kind: 'auth',
    result,
    employee_id: props.employeeId,
    ...(result === 'nomatch' ? { reason: endReason() } : {}),
    ...(bestSimilarity !== null ? { best_similarity: bestSimilarity } : {}),
    screen: ctx.screen,
  }, ctx.scope, photo)
}

/** 次の回を始める (前の回の記録を持ち越さない) */
function resetRound() {
  reported = false
  sawFace = false
  eyeStarted = false
  bestSimilarity = null
  missSnapshot = null
}

/** 通らずに終わった (「× 中止」・画面が閉じた)。写真は合わなかった瞬間、無ければ今の顔。顔のデータが無い (照合していない) ときは送らない */
function reportMiss() {
  if (reported || !props.logContext || props.logContext.skipUnfinished || status.value === 'no_template') return
  report('nomatch', missSnapshot ?? takeSnapshotAsync())
}

/** 端末に顔のデータが無いときの扱い: カメラを止めて案内を出す (照合していないので記録は送らない) */
function showNoTemplate() {
  status.value = 'no_template'
  stopLoop()
  stop()
  terminateAll()
}

onMounted(async () => {
  // 照合する顔が端末に無ければ、カメラを起こさずに止める (一致度 0 で「顔が合わない」にしない。Refs ippoan/alc-app#1015)
  if (props.mode === 'verify' && !props.demoMode && !(await getFaceDescriptor(props.employeeId, FACE_MODEL_VERSION))) {
    showNoTemplate()
    return
  }
  preloadEyeCues()
  try {
    await start('user', deviceModel.value)
    void loadModel()
    startLoop()
  } catch (e) {
    cameraError.value = e instanceof Error ? e.message : 'カメラの起動に失敗しました'
    console.error('[FaceAuth] camera start failed:', e)
  }
})

// カメラを止める前 (写真を撮れるうち) に送る
onBeforeUnmount(reportMiss)

onUnmounted(() => {
  cancelled = true
  clearTimeout(modelRetryTimer)
  stopLoop()
  stop()
  terminateAll()
})

/** モデルが読めなかったときに、自動でやり直すまで */
const MODEL_RETRY_MS = 3000
let modelRetryTimer: ReturnType<typeof setTimeout> | undefined

/** モデルを読む。失敗したら、この画面を出している間は自動でやり直す (開き直させない) */
async function loadModel() {
  clearTimeout(modelRetryTimer)
  try {
    await load()
  }
  catch {
    if (!cancelled) modelRetryTimer = setTimeout(loadModel, MODEL_RETRY_MS)
  }
}

function startLoop() {
  const loop = async () => {
    if (cancelled || status.value !== 'checking') return
    if (videoRef.value && isReady.value) {
      try {
        const t0 = performance.now()
        // lite Worker で高速検出 + full Worker がバックグラウンドで embedding 取得
        const result = await detect(videoRef.value)
        const gestureNames = (result.gesture ?? []).map((g: any) => g.gesture).join(', ')
        frameCount.value++
        updateChecks(result)
        // 目を閉じたときの EAR と r (EAR / 基準) を実機で見て EYE_CLOSE_RATIO を決め直すためのログ
        const ratio = eye.value.lastRatio
        raw.ms = performance.now() - t0
        console.log(`[FaceAuth] ${raw.ms.toFixed(0)}ms [${gestureNames}] ear=${fmt(raw.ear, 3)} r=${ratio == null ? '-' : ratio.toFixed(3)} phase=${eye.value.phase} size=${seen.size.toFixed(0)} score=${seen.score.toFixed(2)} present=${raw.present ? 'y' : 'n'}`)
        tallyEyeWindow()
        drawOverlay(result)
        // full Worker がバックグラウンドで取得した embedding を使う
        if (latestEmbedding.value && latestEmbedding.value.length > 0 && latestEmbedding.value !== staleEmbedding) {
          lastGoodEmbedding.value = [...latestEmbedding.value]
        }
        // 目を開け直した後の特徴量が届くまで待つ (札は OK のまま)
        if (allChecksPassed.value && lastGoodEmbedding.value) {
          if (props.mode === 'register') {
            waitingConfirm.value = true
            stopLoop()
            return
          }
          doAuth()
          return
        }
      }
      catch { /* ignore frame errors */ }
    }
    loopTimer = setTimeout(loop, 0)
  }
  loop()
}

function stopLoop() {
  if (loopTimer != null) {
    clearTimeout(loopTimer)
    loopTimer = null
  }
}

const EYE_CHECK_TEXT: Record<EyePhase, string> = {
  collect: '準備中',
  close: '閉じてください',
  open: '開けてください',
  done: '確認済',
}

const fmt = (v: number, d: number) => Number.isFinite(v) ? v.toFixed(d) : '-'
/** [FaceAuth:eye] に出す照合中の社員 (id の先頭 8 文字。氏名は出さない) */
const empTag = () => `emp=${props.employeeId.slice(0, 8)}`

/** 目の段を 1 フレームぶん進める (このフレームの EAR は raw.ear)。合図は声で、目を開けたら特徴量を取り直す */
function advanceEye(gated: boolean, quality: boolean) {
  const before = eye.value.phase
  const ear = raw.ear
  const { state, cue } = stepEyeChallenge(eye.value, { open: ear, gated, quality, present: raw.present, t: performance.now() })
  eye.value = state
  raw.r = state.ref != null && raw.present && Number.isFinite(ear) && ear > 0 ? ear / state.ref : Number.NaN
  if (before !== state.phase) {
    console.log(`[FaceAuth:eye] phase=${before}→${state.phase} ${empTag()} ref=${fmt(state.ref ?? Number.NaN, 3)} r=${fmt(raw.r, 2)} ear=${fmt(ear, 2)}`)
  }
  if (state.phase === 'close') eyeStarted = true
  if (cue) void playEyeCue(cue)
  if (before !== 'done' && state.phase === 'done') {
    // 閉眼中・位置合わせ前の特徴量で照合しない。札は NG にせず、裏で取り直す
    staleEmbedding = latestEmbedding.value
    refreshEmbedding()
    lastGoodEmbedding.value = null
  }
  checks.blink.status = state.phase === 'done'
  checks.blink.val = EYE_CHECK_TEXT[state.phase]
}

// --- 閉じて・開けての間の 1 秒ごとの集計 ([FaceAuth:eye]。目を閉じたときに何が起きているかを後から追う。Refs ippoan/alc-app#1015) ---
interface EyeWindow {
  phase: EyePhase
  start: number
  n: number
  noface: number
  multi: number
  nan: number
  ms: number
  r: number[]
  ear: number[]
  size: number[]
  score: number[]
}
let eyeWindow: EyeWindow | null = null

/** 最小と最大 (無ければ '-') */
const minMax = (v: number[], d: number) => v.length ? [Math.min(...v).toFixed(d), Math.max(...v).toFixed(d)] : ['-', '-']

/** 今のコマを集計に足し、1 秒たっていれば 1 行出す。閉じて・開けての間だけ */
function tallyEyeWindow() {
  const phase = eye.value.phase
  if (phase !== 'close' && phase !== 'open') {
    eyeWindow = null
    return
  }
  const now = performance.now()
  if (!eyeWindow || eyeWindow.phase !== phase) {
    eyeWindow = { phase, start: now, n: 0, noface: 0, multi: 0, nan: 0, ms: 0, r: [], ear: [], size: [], score: [] }
  }
  const w = eyeWindow
  w.n++
  w.ms += raw.ms
  if (raw.faces === 0) w.noface++
  else if (raw.faces > 1) w.multi++
  else {
    if (Number.isFinite(raw.r)) w.r.push(raw.r)
    else w.nan++
    if (Number.isFinite(raw.ear)) w.ear.push(raw.ear)
    w.size.push(raw.size)
    w.score.push(raw.score)
  }
  if (now - w.start < 1000) return
  const [rMin, rMax] = minMax(w.r, 2)
  const [earMin, earMax] = minMax(w.ear, 2)
  console.log(`[FaceAuth:eye] phase=${phase} ${empTag()} ref=${fmt(eye.value.ref ?? Number.NaN, 3)} n=${w.n} noface=${w.noface} multi=${w.multi} nan=${w.nan} rMin=${rMin} rMax=${rMax} earMin=${earMin} earMax=${earMax} size=${minMax(w.size, 0).join('-')} score=${minMax(w.score, 2).join('-')} ms=${(w.ms / w.n).toFixed(0)}`)
  eyeWindow = null
}

// --- Check evaluation ---
/** 確認項目を更新し、目の段を進める (このフレームの EAR は raw.ear。取れなければ NaN) */
function updateChecks(result: any) {
  const faceCount = result.face?.length ?? 0
  checks.faceCount.status = faceCount === 1
  checks.faceCount.val = `${faceCount}`
  seen.faceCount = faceCount
  raw.faces = faceCount
  raw.present = faceCount === 1

  // 目を閉じて → 開けての間は、目を閉じると揺れる検出の値 (信頼度・距離・正面・特徴量) を段に入った時点の OK のまま保つ。
  // 札・距離の帯・案内帯は seen を読むので、seen も同じ間は保つ (顔の数だけは毎フレーム見る。Refs ippoan/alc-app#1015)
  // 目を開け直した後、取り直した特徴量が届くまでも同じく保つ (顔サイズの幅は 50px しかなく、開けた拍子に外れて札が NG に戻っていた)
  const holding = eye.value.phase === 'close' || eye.value.phase === 'open'
    || (eye.value.phase === 'done' && !lastGoodEmbedding.value)

  const face = result.face?.[0]
  if (face) sawFace = true
  raw.ear = eyeAspectRatio(face?.mesh)
  raw.size = face ? Math.max(face.box?.[2] ?? 0, face.box?.[3] ?? 0) : 0
  raw.score = face?.score ?? 0
  if (!face) {
    checks.faceConfidence.val = ''
    checks.faceSize.val = ''
    checks.facingCenter.val = ''
    checks.descriptor.val = ''
    if (!holding) {
      seen.score = 0
      seen.size = 0
      seen.facing = null
      checks.faceConfidence.status = false
      checks.faceSize.status = false
      checks.facingCenter.status = false
      checks.descriptor.status = false
    }
    advanceEye(false, false)
    return
  }

  const score = face.score ?? 0
  checks.faceConfidence.val = `${(score * 100).toFixed(0)}%`

  const size = Math.max(face.box?.[2] ?? 0, face.box?.[3] ?? 0)
  const sizeHint = size < FACE_SIZE_MIN ? '近づいて' : size > FACE_SIZE_MAX ? '離れて' : 'OK'
  checks.faceSize.val = `${size.toFixed(0)}px ${sizeHint}`

  const gestures: any[] = result.gesture ?? []
  const facing = gestures.find((g: any) => g.gesture?.startsWith('facing'))
  checks.facingCenter.val = facing?.gesture?.replace('facing ', '') ?? '-'

  // embedding は full Worker からバックグラウンドで取得 (latestEmbedding)
  const hasDesc = (latestEmbedding.value?.length ?? 0) > 0
  checks.descriptor.val = hasDesc ? `${latestEmbedding.value?.length ?? 0}d` : '-'

  if (!holding) {
    seen.score = score
    seen.size = size
    seen.facing = facing?.gesture ?? null
    checks.faceConfidence.status = score >= FACE_MIN_SCORE
    checks.faceSize.status = size >= FACE_SIZE_MIN && size <= FACE_SIZE_MAX
    checks.facingCenter.status = facing?.gesture === 'facing center'
    checks.descriptor.status = hasDesc
  }

  // 目の開き具合 (EAR、raw.ear) で「目を閉じて → 開けて」を進める (eye-close-challenge)。
  // 目の確認以外の札が全部 OK (特徴量まで) になってから「目を閉じて」へ進む
  const gated = checks.faceCount.status && checks.faceConfidence.status && checks.faceSize.status && checks.facingCenter.status && checks.descriptor.status
  // 基準を上げてよいのは、保っている札ではなくこのフレームの生の値で位置が合っているときだけ
  const quality = score >= FACE_MIN_SCORE && facing?.gesture === 'facing center' && size >= FACE_SIZE_MIN && size <= FACE_SIZE_MAX
  advanceEye(gated, quality)
}

// --- Canvas overlay ---
let cachedCtx: CanvasRenderingContext2D | null = null

function drawOverlay(result: any) {
  const canvas = overlayCanvas.value
  const video = videoRef.value
  if (!canvas || !video) return

  const w = video.clientWidth
  const h = video.clientHeight
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w
    canvas.height = h
    cachedCtx = null
  }

  const ctx = cachedCtx ?? (cachedCtx = canvas.getContext('2d'))
  if (!ctx) return
  ctx.clearRect(0, 0, w, h)

  const face = result.face?.[0]
  if (!face?.box) return

  // 映像は object-cover なので、窓の縦横比で切れた分を見込んで重ねる (画面の半分の縦長の窓でもずれない)
  const t = overlayTransform(w, h, video.videoWidth, video.videoHeight, NORM_SIZE)
  if (!t) return
  const [bx, by, bw, bh] = face.box
  const color = allChecksPassed.value ? '#22c55e' : '#ef4444'

  // Bounding box
  ctx.strokeStyle = color
  ctx.lineWidth = 2
  ctx.strokeRect(t.ox + bx * t.k, t.oy + by * t.k, bw * t.k, bh * t.k)

  // Mesh points (every 8th point for performance)
  if (face.mesh) {
    ctx.fillStyle = color + '50'
    for (let i = 0; i < face.mesh.length; i += 8) {
      const pt = face.mesh[i]
      ctx.beginPath()
      ctx.arc(t.ox + pt[0] * t.k, t.oy + pt[1] * t.k, 1.5, 0, Math.PI * 2)
      ctx.fill()
    }
  }
}

// --- Auth action ---
async function doAuth() {
  if (!videoRef.value) return
  status.value = 'detecting'
  stopLoop()

  if (props.demoMode) {
    terminateAll()
    const snapshot = await takeSnapshotAsync()
    status.value = 'success'
    emit('result', { verified: true, similarity: 1.0, snapshot: snapshot ?? undefined })
    return
  }

  try {
    if (props.mode === 'register') {
      const ok = await (props.masked ? registerMasked : register)(props.employeeId, videoRef.value, lastGoodEmbedding.value ?? undefined)
      terminateAll()
      status.value = ok ? 'success' : 'fail'
      if (ok) {
        const snapshot = await takeSnapshotAsync()
        emit('registered', snapshot)
      }
    }
    else {
      const result = await verify(props.employeeId, videoRef.value, lastGoodEmbedding.value ?? undefined, props.allowMasked ? { includeMasked: true } : undefined)
      terminateAll()
      // 照合の間に端末の顔が消えた (0 は一致度ではないので数えない)
      if (result.noTemplate) {
        showNoTemplate()
        return
      }
      similarity.value = result.similarity
      bestSimilarity = Math.max(bestSimilarity ?? 0, result.similarity)
      console.log('[FaceAuth] verify result: similarity=' + result.similarity.toFixed(3) + ' verified=' + result.verified)
      console.log(`[FaceAuth:eye] result ${empTag()} verified=${result.verified} sim=${result.similarity.toFixed(2)} unmasked=${fmt(result.unmasked ?? Number.NaN, 2)} masked=${fmt(result.masked ?? Number.NaN, 2)} phase=${eye.value.phase} frames=${frameCount.value}`)
      if (result.verified) {
        const snapshot = await takeSnapshotAsync()
        status.value = 'success'
        report('match', snapshot)
        emit('result', { ...result, snapshot: snapshot ?? undefined })
      }
      else {
        missSnapshot = takeSnapshotAsync()
        report('nomatch', missSnapshot)
        status.value = 'fail'
        emit('result', result)
      }
    }
  }
  catch {
    terminateAll()
    status.value = 'fail'
  }
}

function confirmRegister() {
  waitingConfirm.value = false
  doAuth()
}

function resetChecks() {
  eye.value = initialEyeChallenge()
  eyeWindow = null
  lastGoodEmbedding.value = null
  staleEmbedding = null
  frameCount.value = 0
  seen.faceCount = 0
  seen.score = 0
  seen.size = 0
  seen.facing = null
  for (const key of Object.keys(checks) as (keyof typeof checks)[]) {
    checks[key].status = false
    checks[key].val = ''
  }
}

function retryConfirm() {
  waitingConfirm.value = false
  resetRound()
  resetChecks()
  startLoop()
}

function retry() {
  status.value = 'checking'
  waitingConfirm.value = false
  resetRound()
  resetChecks()
  terminateAll()
  void loadModel()
  startLoop()
}

function fullReset() {
  status.value = 'checking'
  waitingConfirm.value = false
  resetRound()
  resetChecks()
  terminateAll()
  void loadModel()
  startLoop()
}

/** 「× 中止」: 検出とカメラを止めて、開いた画面に返す */
function cancel() {
  cancelled = true
  clearTimeout(modelRetryTimer)
  reportMiss()
  stopLoop()
  stop()
  terminateAll()
  emit('cancel')
}

async function retryCamera() {
  cameraError.value = null
  try {
    await start('user', deviceModel.value)
    void loadModel()
    startLoop()
  } catch (e) {
    cameraError.value = e instanceof Error ? e.message : 'カメラの起動に失敗しました'
  }
}

</script>

<template>
  <div class="fixed inset-0 z-50 bg-black flex flex-col">
    <!-- Camera fullscreen -->
    <div class="relative flex-1 min-h-0">
      <video
        ref="videoRef"
        autoplay
        playsinline
        muted
        class="w-full h-full object-cover"
      />
      <canvas
        ref="overlayCanvas"
        class="absolute inset-0 w-full h-full pointer-events-none"
      />
      <!-- 上部の帯: 何をすればよいか + 近い・遠い (顔が映っているときだけ) -->
      <div
        v-if="status === 'checking' && !cameraError"
        class="absolute top-0 inset-x-0 flex flex-col text-center text-3xl font-bold pointer-events-none"
      >
        <div class="py-4 px-3 transition-colors" :class="guideBandClass">
          {{ guide.text }}
        </div>
        <div v-if="distance" class="py-4 px-3 transition-colors" :class="distance.cls">
          {{ distance.text }}
        </div>
      </div>
      <!-- 顔認証の確認の画面だけ: 1 コマごとの生の値 -->
      <div
        v-if="debug"
        data-testid="face-auth-debug"
        class="absolute top-48 left-2 z-10 bg-black/70 text-white text-xs font-mono px-2 py-1 rounded pointer-events-none whitespace-pre leading-tight"
      >{{ `phase=${eye.phase} ref=${fmt(eye.ref ?? Number.NaN, 3)}\nr=${fmt(raw.r, 2)} ear=${fmt(raw.ear, 2)}\npresent=${raw.present ? 'y' : 'n'} faces=${raw.faces}\nsize=${raw.size.toFixed(0)} score=${raw.score.toFixed(2)}\nms=${raw.ms.toFixed(0)}` }}</div>
      <!-- やめる (上の帯の下・右上)。認証・登録が済んだ後は出さない -->
      <button
        v-if="status !== 'success'"
        data-testid="face-auth-cancel"
        class="absolute top-36 right-2 z-20 px-5 py-3 rounded-xl text-xl font-bold bg-white/90 text-gray-900 shadow-lg hover:bg-white transition-colors"
        @click="cancel"
      >
        × 中止
      </button>
      <!-- Reload button (top-left) -->
      <button
        v-if="!cameraError && status !== 'no_template'"
        data-testid="face-auth-reload"
        class="absolute top-36 left-2 z-10 bg-white/30 hover:bg-white/50 rounded-full w-10 h-10 flex items-center justify-center transition-colors"
        @click="fullReset"
      >
        <svg xmlns="http://www.w3.org/2000/svg" class="w-5 h-5 text-white" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M21 2v6h-6" /><path d="M21 8A9 9 0 0 0 5.64 5.64L3 8" /><path d="M3 22v-6h6" /><path d="M3 16a9 9 0 0 0 15.36 2.36L21 16" />
        </svg>
      </button>

      <div
        v-if="cameraError"
        class="absolute inset-0 flex flex-col items-center justify-center bg-gray-900 text-white gap-3 p-4"
      >
        <span class="text-red-400 text-sm text-center">{{ cameraError }}</span>
        <p v-if="permissionDenied" class="text-gray-300 text-xs text-center">
          設定 &gt; アプリ &gt; カメラ の権限を許可してから再試行してください
        </p>
        <button
          class="px-4 py-2 bg-blue-600 rounded-lg text-sm hover:bg-blue-700 transition-colors"
          @click="retryCamera"
        >
          再試行
        </button>
      </div>
      <div
        v-else-if="status === 'no_template'"
        data-testid="face-auth-no-template"
        class="absolute inset-0 flex items-center justify-center bg-gray-900 p-6"
      >
        <p class="text-2xl font-bold text-amber-300 text-center">この端末に顔のデータがありません。指静脈で本人確認してください</p>
      </div>
      <div
        v-else-if="!isCameraActive"
        class="absolute inset-0 flex items-center justify-center bg-gray-900 text-gray-400"
      >
        <span>カメラ待機中...</span>
      </div>
      <div
        v-if="isLoading"
        class="absolute top-36 left-14 bg-black/60 text-white text-xs px-2 py-1 rounded"
      >
        モデル読み込み中...
      </div>
      <!-- 確認項目 (押しても何も起きない表示)。横長の窓は右端に縦 1 列の大きい札、
           縦長の窓 (画面の半分に寄せたとき等) は顔にかぶらないよう下端に小さく横並び。
           `face-auth-checks` が出ている間は、重なる右下のボタンを隠す (`app.vue` の style) -->
      <div
        v-if="status !== 'no_template'"
        class="face-auth-checks absolute flex gap-2 pointer-events-none landscape:right-2 landscape:top-56 landscape:bottom-2 landscape:flex-col landscape:justify-center portrait:inset-x-2 portrait:bottom-2 portrait:flex-wrap portrait:justify-center portrait:gap-1"
      >
        <div
          v-for="(check, key) in checks"
          :key="key"
          class="min-w-[10rem] px-4 py-3 rounded-xl text-white shadow-lg portrait:min-w-[6.5rem] portrait:px-2 portrait:py-1 portrait:rounded-lg"
          :class="[
            check.status ? 'bg-green-600' : 'bg-red-600/90',
            key === firstFailedCheck ? 'ring-4 ring-amber-300 animate-pulse' : '',
          ]"
        >
          <div class="flex items-center gap-2 text-lg font-bold leading-tight portrait:text-sm portrait:gap-1">
            <span>{{ check.status ? '✓' : '✗' }}</span>
            <span>{{ check.label }}</span>
          </div>
          <div v-if="key === 'faceSize' ? seen.faceCount > 0 : check.val" class="text-xs opacity-90 mt-0.5">
            {{ key === 'faceSize' ? `${seen.size.toFixed(0)}px` : check.val }}
          </div>
        </div>
      </div>

      <!-- Status overlay (centered on camera) -->
      <div v-if="status === 'success'" class="absolute inset-0 flex items-center justify-center pointer-events-none">
        <p class="text-2xl font-bold text-green-400 bg-black/60 px-6 py-3 rounded-xl">
          {{ mode === 'register' ? '登録完了' : demoMode ? '認証完了 (デモ)' : `認証成功 (${(similarity * 100).toFixed(0)}%)` }}
        </p>
      </div>
      <div v-else-if="status === 'fail'" class="absolute inset-0 flex flex-col items-center justify-center gap-4">
        <p class="text-2xl font-bold text-red-400 bg-black/60 px-6 py-3 rounded-xl">
          {{ mode === 'register' ? '顔が検出できません' : '認証失敗' }}
        </p>
        <button
          class="px-8 py-3 bg-white/90 text-gray-800 rounded-xl font-medium text-lg hover:bg-white transition-colors"
          @click="retry"
        >
          やり直す
        </button>
      </div>
      <div v-else-if="status === 'detecting'" class="absolute inset-0 flex items-center justify-center pointer-events-none">
        <p class="text-xl font-medium text-white bg-black/60 px-6 py-3 rounded-xl">
          検出中...
        </p>
      </div>

      <!-- Register confirmation overlay -->
      <div v-if="waitingConfirm" class="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-black/40">
        <p class="text-xl font-medium text-white bg-black/60 px-6 py-3 rounded-xl">この顔で登録しますか？</p>
        <div class="flex gap-3">
          <button
            class="px-8 py-3 bg-blue-600 text-white rounded-xl font-medium text-lg hover:bg-blue-700 transition-colors"
            @click="confirmRegister"
          >
            登録する
          </button>
          <button
            class="px-8 py-3 bg-gray-200 text-gray-700 rounded-xl font-medium text-lg hover:bg-gray-300 transition-colors"
            @click="retryConfirm"
          >
            やり直す
          </button>
        </div>
      </div>
    </div>

    <p v-if="modelError" class="text-red-400 text-sm text-center p-2">
      {{ modelError }}。自動でやり直しています
    </p>
  </div>
</template>
