import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import FaceAuth from '~/components/FaceAuth.vue'

/**
 * 顔認証の回の結果をサーバーへ送る (Refs ippoan/alc-app#975)。`logContext` を渡したときだけ、画面が閉じるまでを 1 回として
 * 通った (match) か通らずに終わった (nomatch: 理由付き) を、一番近かった一致度・写真と一緒に 1 回だけ送る。
 * カメラ・モデル・目の確認は差し替える。社員はすべて合成値
 */

const report = vi.hoisted(() => vi.fn())
vi.mock('~/utils/face-event', () => ({ reportFaceEvent: report }))

/** 目の確認の段 (差し替えた stepEyeChallenge が返す) */
const eyePhase = vi.hoisted(() => ({ value: 'done' as string }))
vi.mock('~/utils/eye-close-challenge', () => ({
  initialEyeChallenge: () => ({ phase: 'collect', ref: null, cuedAt: 0, lastRatio: null }),
  stepEyeChallenge: () => ({ state: { phase: eyePhase.value, ref: null, cuedAt: 0, lastRatio: null } }),
  eyeAspectRatio: () => Number.NaN,
}))
vi.mock('~/utils/voice-cue', () => ({ preloadEyeCues: vi.fn(), playEyeCue: vi.fn() }))

/** 端末に入っている顔 (照合する相手)。null なら端末に顔のデータが無い */
const faceDb = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('~/utils/face-db', () => ({ getFaceDescriptor: faceDb.get }))

const cam = vi.hoisted(() => ({ start: vi.fn(), stop: vi.fn(), snap: vi.fn() }))
const det = vi.hoisted(() => ({ detect: vi.fn(), error: null as unknown }))
const auth = vi.hoisted(() => ({ verify: vi.fn(), register: vi.fn(), registerMasked: vi.fn() }))

mockNuxtImport('useCamera', () => () => ({
  videoRef: ref(null),
  start: cam.start,
  stop: cam.stop,
  isActive: ref(true),
  takeSnapshotAsync: cam.snap,
  permissionDenied: ref(false),
}))
/** 取り直しを頼まれたら、次の特徴量が届いたことにする (同じ配列のままだと古いものとして待ち続ける) */
const emb = ref<number[] | null>([0.1, 0.2])
const refresh = vi.hoisted(() => ({ swap: true }))
mockNuxtImport('useFaceDetection', () => () => ({
  isReady: ref(true),
  isLoading: ref(false),
  error: det.error,
  load: vi.fn(),
  detect: det.detect,
  latestEmbedding: emb,
  terminateAll: vi.fn(),
  refreshEmbedding: () => { if (refresh.swap) emb.value = [0.1, 0.2] },
  NORM_SIZE: 256,
}))
mockNuxtImport('useFaceAuth', () => () => ({ verify: auth.verify, register: auth.register, registerMasked: auth.registerMasked }))
mockNuxtImport('useFingerprint', () => () => ({ deviceModel: ref('') }))

const FACE = { face: [{ score: 0.99, box: [0, 0, 420, 420] }], gesture: [{ gesture: 'facing center' }] }
const NO_FACE = { face: [], gesture: [] }
const BLOB = new Blob(['face'])

async function mountFaceAuth(props: Record<string, unknown> = {}) {
  const wrapper = await mountSuspended(FaceAuth, {
    props: { employeeId: 'emp-face-1', mode: 'verify' as const, logContext: { screen: 'bp', scope: 'bp-station' }, ...props },
  })
  await new Promise(r => setTimeout(r, 10))
  await flushPromises()
  return wrapper
}

describe('FaceAuth — 顔認証の結果を送る', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    eyePhase.value = 'done'
    refresh.swap = true
    det.error = ref(null)
    cam.start.mockResolvedValue(undefined)
    cam.snap.mockResolvedValue(BLOB)
    det.detect.mockResolvedValue(FACE)
    auth.verify.mockResolvedValue({ verified: true, similarity: 0.81 })
    faceDb.get.mockResolvedValue([0.1, 0.2])
  })

  it('★ 通ったら match を、照合のときの写真と一緒に 1 回送る。閉じてももう送らない', async () => {
    const wrapper = await mountFaceAuth()
    expect(wrapper.emitted('result')![0]![0]).toMatchObject({ verified: true, similarity: 0.81 })
    expect(report).toHaveBeenCalledTimes(1)
    const [event, scope, photo] = report.mock.calls[0]!
    expect(event).toEqual({ kind: 'auth', result: 'match', employee_id: 'emp-face-1', best_similarity: 0.81, screen: 'bp' })
    expect(scope).toBe('bp-station')
    expect(await photo).toBe(BLOB)
    wrapper.unmount()
    expect(report).toHaveBeenCalledTimes(1)
  })

  it('★ 合わなかったらその場で nomatch: 顔が合わない・その回の一致度・合わなかった瞬間の写真。「× 中止」ではもう送らない', async () => {
    auth.verify.mockResolvedValueOnce({ verified: false, similarity: 0.42 })
    const wrapper = await mountFaceAuth()
    expect(wrapper.text()).toContain('認証失敗')
    expect(report).toHaveBeenCalledTimes(1)
    const [event, scope, photo] = report.mock.calls[0]!
    expect(event).toEqual({ kind: 'auth', result: 'nomatch', employee_id: 'emp-face-1', reason: 'low_similarity', best_similarity: 0.42, screen: 'bp' })
    expect(scope).toBe('bp-station')
    expect(await photo).toBe(BLOB)
    await wrapper.find('[data-testid="face-auth-cancel"]').trigger('click')
    // 写真は合わなかった瞬間に撮ったもの (中止の時点では撮り直さない)
    expect(cam.snap).toHaveBeenCalledTimes(1)
    expect(report).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('cancel')).toEqual([[]])
    wrapper.unmount()
    expect(report).toHaveBeenCalledTimes(1)
  })

  it('★ 撮り直しも 1 回ずつ送る: 「やり直す」で 2 回合わなければ nomatch を 2 回 (一致度はそれぞれの回のもの。Refs ippoan/alc-app#1015)', async () => {
    auth.verify.mockResolvedValueOnce({ verified: false, similarity: 0.42 })
    const wrapper = await mountFaceAuth()
    auth.verify.mockResolvedValueOnce({ verified: false, similarity: 0.31 })
    await wrapper.findAll('button').find(b => b.text() === 'やり直す')!.trigger('click')
    await new Promise(r => setTimeout(r, 10))
    await flushPromises()
    expect(report).toHaveBeenCalledTimes(2)
    expect(report.mock.calls.map(c => c[0])).toEqual([
      { kind: 'auth', result: 'nomatch', employee_id: 'emp-face-1', reason: 'low_similarity', best_similarity: 0.42, screen: 'bp' },
      { kind: 'auth', result: 'nomatch', employee_id: 'emp-face-1', reason: 'low_similarity', best_similarity: 0.31, screen: 'bp' },
    ])
    wrapper.unmount()
    expect(report).toHaveBeenCalledTimes(2)
  })

  it('左上の読み込み直しでも次の回を始める (前の回の記録を持ち越さず、閉じたら今の回を送る)', async () => {
    auth.verify.mockResolvedValueOnce({ verified: false, similarity: 0.42 })
    const wrapper = await mountFaceAuth()
    expect(report).toHaveBeenCalledTimes(1)
    det.detect.mockResolvedValue(NO_FACE)
    await wrapper.find('[data-testid="face-auth-reload"]').trigger('click')
    await new Promise(r => setTimeout(r, 10))
    await flushPromises()
    wrapper.unmount()
    expect(report).toHaveBeenCalledTimes(2)
    // 前の回の一致度・顔が映った印を持ち越さない
    expect(report.mock.calls[1]![0]).toEqual({ kind: 'auth', result: 'nomatch', employee_id: 'emp-face-1', reason: 'no_face', screen: 'bp' })
  })

  it('★ 端末にこの人の顔のデータが無ければ、カメラを起こさずに案内を出して止まる。「やり直す」は出さず、記録も送らない', async () => {
    faceDb.get.mockResolvedValue(null)
    const wrapper = await mountFaceAuth()
    expect(faceDb.get).toHaveBeenCalledWith('emp-face-1', expect.any(String))
    expect(cam.start).not.toHaveBeenCalled()
    expect(det.detect).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="face-auth-no-template"]').text()).toBe('この端末に顔のデータがありません。指静脈で本人確認してください')
    expect(wrapper.findAll('button').some(b => b.text() === 'やり直す')).toBe(false)
    expect(wrapper.find('[data-testid="face-auth-reload"]').exists()).toBe(false)
    await wrapper.find('[data-testid="face-auth-cancel"]').trigger('click')
    expect(wrapper.emitted('cancel')).toEqual([[]])
    wrapper.unmount()
    expect(report).not.toHaveBeenCalled()
    expect(wrapper.emitted('result')).toBeUndefined()
  })

  it('★ 照合の間に端末の顔が消えた (noTemplate) ときは、0 を一致度に数えず同じ案内で止まる。記録も送らない', async () => {
    auth.verify.mockResolvedValueOnce({ verified: false, similarity: 0, noTemplate: true })
    const wrapper = await mountFaceAuth()
    expect(wrapper.find('[data-testid="face-auth-no-template"]').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('認証失敗')
    expect(cam.stop).toHaveBeenCalled()
    expect(wrapper.emitted('result')).toBeUndefined()
    wrapper.unmount()
    expect(report).not.toHaveBeenCalled()
  })

  it('★ 目の確認で止まったまま閉じたら nomatch: 目の確認が時間切れ (写真は閉じた時点の顔)', async () => {
    eyePhase.value = 'close'
    const wrapper = await mountFaceAuth()
    wrapper.unmount()
    expect(report).toHaveBeenCalledTimes(1)
    const [event, , photo] = report.mock.calls[0]!
    expect(event).toEqual({ kind: 'auth', result: 'nomatch', employee_id: 'emp-face-1', reason: 'liveness_timeout', screen: 'bp' })
    expect(await photo).toBe(BLOB)
  })

  it('★ skipUnfinished (着信で自動で出した顔認証) は、照合せずに閉じても送らない。顔が合わなかった回は送る', async () => {
    const logContext = { screen: 'it-tenko', scope: 'manager-device', skipUnfinished: true }
    eyePhase.value = 'close'
    ;(await mountFaceAuth({ logContext })).unmount()
    expect(report).not.toHaveBeenCalled()
    eyePhase.value = 'done'
    auth.verify.mockResolvedValueOnce({ verified: false, similarity: 0.42 })
    ;(await mountFaceAuth({ logContext })).unmount()
    expect(report).toHaveBeenCalledTimes(1)
    expect(report.mock.calls[0]![0]).toMatchObject({ result: 'nomatch', reason: 'low_similarity' })
  })

  it('顔が 1 度も映らずに中止したら no_face', async () => {
    det.detect.mockResolvedValue(NO_FACE)
    const wrapper = await mountFaceAuth()
    await wrapper.find('[data-testid="face-auth-cancel"]').trigger('click')
    expect(report.mock.calls[0]![0]).toMatchObject({ result: 'nomatch', reason: 'no_face' })
    wrapper.unmount()
  })

  it('顔は映ったが目の確認に入る前に中止したら cancelled', async () => {
    eyePhase.value = 'collect'
    const wrapper = await mountFaceAuth()
    await wrapper.find('[data-testid="face-auth-cancel"]').trigger('click')
    expect(report.mock.calls[0]![0]).toMatchObject({ result: 'nomatch', reason: 'cancelled' })
    wrapper.unmount()
  })

  it('カメラが起きなければ camera_error、モデルが読めなければ model_error', async () => {
    cam.start.mockRejectedValueOnce(new Error('カメラが無い'))
    const a = await mountFaceAuth()
    a.unmount()
    expect(report.mock.calls[0]![0]).toMatchObject({ reason: 'camera_error' })

    det.error = ref('モデルを読めません')
    det.detect.mockResolvedValue(NO_FACE)
    const b = await mountFaceAuth()
    b.unmount()
    expect(report.mock.calls[1]![0]).toMatchObject({ reason: 'model_error' })
  })

  it('目の確認が済んだ後に閉じたら時間切れにしない (cancelled)', async () => {
    const phases = ['close', 'done']
    eyePhase.value = 'close'
    det.detect.mockImplementation(async () => {
      eyePhase.value = phases.shift() ?? 'done'
      return FACE
    })
    auth.verify.mockRejectedValueOnce(new Error('boom'))
    const wrapper = await mountFaceAuth()
    wrapper.unmount()
    expect(report.mock.calls[0]![0]).toMatchObject({ result: 'nomatch', reason: 'cancelled' })
  })

  it('★ 目を開け直した後は、特徴量の札を NG にせず、新しい特徴量が届くまで照合しない', async () => {
    refresh.swap = false
    let frames = 0
    det.detect.mockImplementation(async () => {
      frames++
      // 3 枚目で新しい特徴量が届いたことにする
      if (frames === 3) emb.value = [0.3, 0.4]
      return FACE
    })
    const wrapper = await mountFaceAuth()
    await new Promise(r => setTimeout(r, 20))
    await flushPromises()
    expect(frames).toBeGreaterThanOrEqual(3)
    expect(auth.verify).toHaveBeenCalledTimes(1)
    expect(auth.verify.mock.calls[0]![2]).toEqual([0.3, 0.4])
    wrapper.unmount()
  })

  it('照合が投げたときは一致度なしで扱う', async () => {
    auth.verify.mockRejectedValueOnce(new Error('boom'))
    const wrapper = await mountFaceAuth()
    expect(wrapper.text()).toContain('認証失敗')
    wrapper.unmount()
    expect(report.mock.calls[0]![0]).toMatchObject({ result: 'nomatch', reason: 'cancelled' })
    expect(report.mock.calls[0]![0].best_similarity).toBeUndefined()
  })

  it('logContext が無い・デモ・登録の画面では送らない', async () => {
    const a = await mountFaceAuth({ logContext: undefined })
    a.unmount()
    const b = await mountFaceAuth({ demoMode: true })
    b.unmount()
    det.detect.mockResolvedValue(NO_FACE)
    const c = await mountFaceAuth({ mode: 'register' })
    await c.find('[data-testid="face-auth-cancel"]').trigger('click')
    c.unmount()
    expect(report).not.toHaveBeenCalled()
  })
})

/** マスクありの顔 (端末の中だけ。Refs ippoan/alc-app#1015)。prop をそのまま useFaceAuth へ渡すことだけ見る */
describe('FaceAuth — マスクあり (allowMasked / masked)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    eyePhase.value = 'done'
    refresh.swap = true
    det.error = ref(null)
    cam.start.mockResolvedValue(undefined)
    cam.snap.mockResolvedValue(BLOB)
    det.detect.mockResolvedValue(FACE)
    auth.verify.mockResolvedValue({ verified: true, similarity: 0.81 })
    auth.register.mockResolvedValue(true)
    auth.registerMasked.mockResolvedValue(true)
    faceDb.get.mockResolvedValue([0.1, 0.2])
  })

  it('★ 既定の照合はマスクありを見ない (4 つ目を渡さない)', async () => {
    const wrapper = await mountFaceAuth()
    expect(auth.verify).toHaveBeenCalledTimes(1)
    expect(auth.verify.mock.calls[0]![3]).toBeUndefined()
    wrapper.unmount()
  })

  it('★ allowMasked なら includeMasked で照合する', async () => {
    const wrapper = await mountFaceAuth({ allowMasked: true })
    expect(auth.verify.mock.calls[0]![3]).toEqual({ includeMasked: true })
    wrapper.unmount()
  })

  async function confirmRegister(wrapper: Awaited<ReturnType<typeof mountFaceAuth>>) {
    await wrapper.findAll('button').find(b => b.text() === '登録する')!.trigger('click')
    await flushPromises()
  }

  it('★ masked の登録は registerMasked (マスクなしの register は呼ばない)', async () => {
    const wrapper = await mountFaceAuth({ mode: 'register', logContext: undefined, masked: true })
    await confirmRegister(wrapper)
    expect(auth.registerMasked).toHaveBeenCalledWith('emp-face-1', expect.anything(), [0.1, 0.2])
    expect(auth.register).not.toHaveBeenCalled()
    expect(wrapper.emitted('registered')).toEqual([[BLOB]])
    wrapper.unmount()
  })

  it('既定の登録は register (マスクなし)', async () => {
    const wrapper = await mountFaceAuth({ mode: 'register', logContext: undefined })
    await confirmRegister(wrapper)
    expect(auth.register).toHaveBeenCalledWith('emp-face-1', expect.anything(), [0.1, 0.2])
    expect(auth.registerMasked).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})

/** 顔認証の確認の画面の値 (debug・照合の結果の行。Refs ippoan/alc-app#1015) */
describe('FaceAuth — debug の表示と照合の結果の行', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    eyePhase.value = 'done'
    refresh.swap = true
    det.error = ref(null)
    cam.start.mockResolvedValue(undefined)
    cam.snap.mockResolvedValue(BLOB)
    det.detect.mockResolvedValue(FACE)
    faceDb.get.mockResolvedValue([0.1, 0.2])
  })

  const eyeLines = (log: ReturnType<typeof vi.spyOn>) => log.mock.calls.map(c => c[0]).filter((l): l is string => typeof l === 'string' && l.startsWith('[FaceAuth:eye] result'))

  it('★ 照合が終わったら [FaceAuth:eye] result を 1 行 (マスクなし・マスクありの一致度)', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    auth.verify.mockResolvedValue({ verified: true, similarity: 0.81, unmasked: 0.81, masked: 0.52 })
    const wrapper = await mountFaceAuth({ allowMasked: true })
    expect(eyeLines(log)).toEqual([expect.stringMatching(/^\[FaceAuth:eye\] result emp=emp-face verified=true sim=0\.81 unmasked=0\.81 masked=0\.52 phase=done frames=\d+$/)])
    wrapper.unmount()
  })

  it('マスクありを見ない照合では unmasked・masked は -', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    auth.verify.mockResolvedValue({ verified: false, similarity: 0.42 })
    const wrapper = await mountFaceAuth()
    expect(eyeLines(log)).toEqual([expect.stringMatching(/^\[FaceAuth:eye\] result emp=emp-face verified=false sim=0\.42 unmasked=- masked=- phase=done frames=\d+$/)])
    wrapper.unmount()
  })

  it('★ debug なら左上に 1 コマごとの値を出す。既定では出さない', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    eyePhase.value = 'collect'
    const plain = await mountFaceAuth({ logContext: undefined })
    expect(plain.find('[data-testid="face-auth-debug"]').exists()).toBe(false)
    plain.unmount()
    const wrapper = await mountFaceAuth({ logContext: undefined, debug: true })
    const text = wrapper.find('[data-testid="face-auth-debug"]').text()
    expect(text).toContain('phase=collect ref=-')
    expect(text).toContain('present=y faces=1')
    expect(text).toContain('size=420 score=0.99')
    expect(text).toMatch(/ms=\d+/)
    wrapper.unmount()
  })
})
