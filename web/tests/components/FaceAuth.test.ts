import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import FaceAuth from '~/components/FaceAuth.vue'

/**
 * 顔認証の画面の「× 中止」(Refs ippoan/alc-app#975)。カメラ・モデルは差し替え、押すと検出とカメラを止めて
 * cancel を出すこと、済んだ後は出さないことだけを見る。
 */

const cam = vi.hoisted(() => ({ start: vi.fn(), stop: vi.fn() }))
const det = vi.hoisted(() => ({ load: vi.fn(), detect: vi.fn(), terminateAll: vi.fn(), refreshEmbedding: vi.fn() }))
/** 検出のモデルが読めたか・裏で取れた特徴量 (目の段の試験だけ動かす) */
const ready = ref(false)
const emb = ref<number[] | null>(null)
vi.mock('~/utils/voice-cue', () => ({ preloadEyeCues: vi.fn(), playEyeCue: vi.fn() }))

mockNuxtImport('useCamera', () => () => ({
  videoRef: ref(null),
  start: cam.start,
  stop: cam.stop,
  isActive: ref(true),
  takeSnapshotAsync: vi.fn(async () => null),
  permissionDenied: ref(false),
}))
mockNuxtImport('useFaceDetection', () => () => ({
  isReady: ready,
  isLoading: ref(false),
  error: ref(null),
  load: det.load,
  detect: det.detect,
  latestEmbedding: emb,
  terminateAll: det.terminateAll,
  refreshEmbedding: det.refreshEmbedding,
  NORM_SIZE: 256,
}))
mockNuxtImport('useFaceAuth', () => () => ({ verify: vi.fn(), register: vi.fn() }))
mockNuxtImport('useFingerprint', () => () => ({ deviceModel: ref('') }))

async function mountFaceAuth() {
  const wrapper = await mountSuspended(FaceAuth, { props: { employeeId: 'emp-face-1', mode: 'verify' as const, demoMode: true } })
  await flushPromises()
  return wrapper
}

describe('FaceAuth の「× 中止」', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ready.value = false
    emb.value = null
    cam.start.mockResolvedValue(undefined)
  })

  it('★ 押すと検出とカメラを止めて cancel を出す', async () => {
    const wrapper = await mountFaceAuth()
    const button = wrapper.find('[data-testid="face-auth-cancel"]')
    expect(button.text()).toBe('× 中止')
    // app.vue の style が、この印のある間は右下のボタンを隠す
    expect(wrapper.find('.face-auth-checks').exists()).toBe(true)
    await button.trigger('click')
    expect(cam.stop).toHaveBeenCalled()
    expect(det.terminateAll).toHaveBeenCalled()
    expect(wrapper.emitted('cancel')).toEqual([[]])
    wrapper.unmount()
  })

  it('★ モデルが読めなければ 3 秒後に自動でやり直し、閉じたらやめる', async () => {
    det.load.mockRejectedValue(new Error('読めない'))
    const wrapper = await mountFaceAuth()
    expect(det.load).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(det.load).toHaveBeenCalledTimes(2), { timeout: 5000 })
    wrapper.unmount()
    det.load.mockClear()
    await new Promise(r => setTimeout(r, 3300))
    expect(det.load).not.toHaveBeenCalled()
    det.load.mockReset()
  }, 15000)

  it('カメラが起きなかったときも中止できる', async () => {
    cam.start.mockRejectedValue(new Error('カメラが無い'))
    const wrapper = await mountFaceAuth()
    expect(wrapper.text()).toContain('カメラが無い')
    await wrapper.find('[data-testid="face-auth-cancel"]').trigger('click')
    expect(wrapper.emitted('cancel')).toEqual([[]])
    wrapper.unmount()
  })
})

/**
 * 目を閉じて → 開けての間は、目を閉じると揺れる検出の値 (信頼度・距離・正面・特徴量) で札・距離の帯・案内帯を
 * NG にしない。顔の数だけは毎フレーム見る。目の確認以外の札が全部 OK になってから「目を閉じて」を出す (Refs ippoan/alc-app#1015)。
 * 目の段 (eye-close-challenge) は本物を使い、検出のフレームを 1 枚ずつ流す。
 */
describe('FaceAuth — 目を閉じても札を NG にしない', () => {
  /** EAR が ear になる顔のメッシュ (左右とも幅 30・高さ ear×30 の目) */
  function mesh(ear: number) {
    const m: number[][] = Array.from({ length: 468 }, () => [0, 0])
    const w = 30
    const h = ear * w
    for (const [p1, p2, p3, p4, p5, p6] of [[33, 160, 158, 133, 153, 144], [362, 385, 387, 263, 373, 380]] as const) {
      m[p1] = [0, 0]
      m[p4] = [w, 0]
      m[p2] = [w / 3, -h / 2]
      m[p3] = [(2 * w) / 3, -h / 2]
      m[p5] = [(2 * w) / 3, h / 2]
      m[p6] = [w / 3, h / 2]
    }
    return m
  }
  function frame(o: { ear?: number, size?: number, score?: number, facing?: string, faces?: number } = {}) {
    const face = { score: o.score ?? 0.99, box: [0, 0, o.size ?? 420, o.size ?? 420], mesh: mesh(o.ear ?? 0.3) }
    return {
      face: Array.from({ length: o.faces ?? 1 }, () => face),
      gesture: [{ gesture: o.facing ?? 'facing center' }],
    }
  }

  let queue: unknown[] = []
  let wake: (() => void) | null = null
  /** フレームを流し、全部が処理されるまで待つ */
  async function feed(...frames: unknown[]) {
    queue.push(...frames)
    for (let i = 0; i < 200 && (queue.length > 0 || !wake); i++) {
      wake?.()
      await new Promise(r => setTimeout(r, 0))
    }
    await flushPromises()
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    cam.start.mockResolvedValue(undefined)
    ready.value = true
    // 目を開けた後の取り直しは届かないことにする (照合へ進まず札を見られる)
    emb.value = [0.1, 0.2]
    queue = []
    wake = null
    det.detect.mockImplementation(async () => {
      while (queue.length === 0) await new Promise<void>((r) => { wake = () => { wake = null; r() } })
      return queue.shift()
    })
  })

  async function mountLive() {
    const wrapper = await mountSuspended(FaceAuth, { props: { employeeId: 'emp-face-1', mode: 'verify' as const, demoMode: true } })
    await flushPromises()
    return wrapper
  }
  /** 札が OK (緑) か */
  function ok(wrapper: Awaited<ReturnType<typeof mountLive>>, label: string) {
    const card = wrapper.findAll('.min-w-\\[10rem\\]').find(c => c.text().includes(label))!
    return card.classes().includes('bg-green-600')
  }
  const guideText = (wrapper: Awaited<ReturnType<typeof mountLive>>) => wrapper.findAll('.text-3xl > div').map(d => d.text())
  /** 基準をとる 1 枚 (位置・特徴量とも OK) */
  const collect = () => [frame()]

  it('★ 特徴量の札が NG の間は「目を閉じて」に進まない。届いたら進む', async () => {
    emb.value = null
    const wrapper = await mountLive()
    await feed(...collect(), ...collect())
    expect(ok(wrapper, '特徴量')).toBe(false)
    expect(ok(wrapper, '目を閉じる')).toBe(false)
    expect(guideText(wrapper)[0]).toBe('そのまま正面を見ていてください')
    emb.value = [0.1, 0.2]
    await feed(...collect())
    expect(guideText(wrapper)[0]).toBe('目を閉じてください')
    wrapper.unmount()
  })

  it('★ 閉じて・開けての間は、範囲外・信頼度が低い・正面でなくても札は OK・距離 OK のまま。目の段は done まで進む', async () => {
    const wrapper = await mountLive()
    await feed(...collect())
    expect(guideText(wrapper)[0]).toBe('目を閉じてください')
    const shaky = { size: 300, score: 0.2, facing: 'facing left' }
    await feed(frame({ ...shaky, ear: 0.27 }))
    for (const label of ['顔検出', '信頼度', '顔サイズ', '正面向き', '特徴量']) expect(ok(wrapper, label)).toBe(true)
    expect(guideText(wrapper)).toEqual(['目を閉じてください', '距離 OK'])
    // 閉じた目 1 枚で「開けて」へ
    await feed(frame({ ...shaky, ear: 0.15 }))
    expect(guideText(wrapper)).toEqual(['目を開けてください', '距離 OK'])
    // 顔が消えても札は保ち、やり直さない
    await feed({ face: [], gesture: [] })
    expect(ok(wrapper, '顔検出')).toBe(false)
    expect(ok(wrapper, '信頼度')).toBe(true)
    expect(guideText(wrapper)[0]).not.toBe('目を閉じてください')
    await feed(frame({ size: 460 }))
    expect(ok(wrapper, '目を閉じる')).toBe(true)
    expect(ok(wrapper, '顔サイズ')).toBe(true)
    wrapper.unmount()
  })

  it('★ 閉じての段で顔が 2 つ映ると顔の数は NG (保たない)', async () => {
    const wrapper = await mountLive()
    await feed(...collect())
    await feed(frame({ ear: 0.15, faces: 2 }))
    expect(ok(wrapper, '顔検出')).toBe(false)
    expect(ok(wrapper, '信頼度')).toBe(true)
    expect(guideText(wrapper)[0]).toBe('1 人だけ映ってください')
    wrapper.unmount()
  })

  it('★ [FaceAuth:eye] は段が変わったときと、閉じて・開けての間の 1 秒ごとの集計だけ出す', async () => {
    let clock = 0
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
    const log = vi.mocked(console.log)
    const eyeLines = () => log.mock.calls.map(c => c[0]).filter((l): l is string => typeof l === 'string' && l.startsWith('[FaceAuth:eye]'))
    const wrapper = await mountLive()
    // 位置が合わない間は段を進めず、何も出さない
    await feed(frame({ size: 300 }))
    expect(eyeLines()).toEqual([])
    await feed(...collect())
    expect(eyeLines()).toEqual(['[FaceAuth:eye] phase=collect→close emp=emp-face ref=0.300 r=1.00 ear=0.30'])
    // 顔なし・顔 2 つ・目が取れない・開いた目。1 秒たつまでは出さない
    const noMesh = { face: [{ score: 0.99, box: [0, 0, 420, 420] }], gesture: [{ gesture: 'facing center' }] }
    await feed({ face: [], gesture: [] }, frame({ faces: 2, ear: 0.27 }), noMesh, frame({ ear: 0.27, size: 410, score: 0.5 }))
    expect(eyeLines()).toHaveLength(1)
    clock = 1000
    await feed(frame({ ear: 0.285 }))
    expect(eyeLines()[1]).toBe('[FaceAuth:eye] phase=close emp=emp-face ref=0.300 n=6 noface=1 multi=1 nan=1 rMin=0.90 rMax=1.00 earMin=0.27 earMax=0.30 size=410-420 score=0.50-0.99 ms=167')
    // ms は 1 コマの平均 (検出を待つ間に時計を進めたので、そのコマが 1000ms)
    // 閉じた目 1 枚で open へ。段が変わったら集計は数え直す
    await feed(frame({ ear: 0.15 }))
    expect(eyeLines()[2]).toBe('[FaceAuth:eye] phase=close→open emp=emp-face ref=0.300 r=0.50 ear=0.15')
    clock = 2000
    await feed(frame({ ear: 0.18 }))
    expect(eyeLines()[3]).toBe('[FaceAuth:eye] phase=open emp=emp-face ref=0.300 n=2 noface=0 multi=0 nan=0 rMin=0.50 rMax=0.60 earMin=0.15 earMax=0.18 size=420-420 score=0.99-0.99 ms=500')
    await feed(frame())
    expect(eyeLines()[4]).toBe('[FaceAuth:eye] phase=open→done emp=emp-face ref=0.300 r=1.00 ear=0.30')
    // done の後は集計を出さない
    clock = 5000
    await feed(frame(), frame())
    expect(eyeLines()).toHaveLength(5)
    wrapper.unmount()
  })

  it('★ 閉じての段は、その場の位置が合ったフレームの EAR でだけ基準を上げる (保っている札では上げない)', async () => {
    const log = vi.mocked(console.log)
    const eyeLines = () => log.mock.calls.map(c => c[0]).filter((l): l is string => typeof l === 'string' && l.startsWith('[FaceAuth:eye] phase=close→'))
    const wrapper = await mountLive()
    await feed(...collect())
    // 札は OK のまま保たれるが、生の値は範囲外・信頼度不足・横向き → 上げない
    await feed(frame({ ear: 0.4, size: 300 }), frame({ ear: 0.4, score: 0.2 }), frame({ ear: 0.4, facing: 'facing left' }), frame({ ear: 0.4, size: 460 }))
    // 位置の合った 0.4 で上げる → 0.26 は 0.26 / 0.4 = 0.65 で閉じた
    await feed(frame({ ear: 0.4 }), frame({ ear: 0.26 }))
    expect(eyeLines()).toEqual(['[FaceAuth:eye] phase=close→open emp=emp-face ref=0.400 r=0.65 ear=0.26'])
    wrapper.unmount()
  })

  it('★ 範囲外のフレームの大きな EAR では基準が上がらない (0.2 / 0.3 で閉じる)', async () => {
    const log = vi.mocked(console.log)
    const wrapper = await mountLive()
    await feed(...collect(), frame({ ear: 0.4, size: 300 }), frame({ ear: 0.2 }))
    expect(log.mock.calls.map(c => c[0])).toContain('[FaceAuth:eye] phase=close→open emp=emp-face ref=0.300 r=0.67 ear=0.20')
    wrapper.unmount()
  })

  it('★ done の後も、取り直した特徴量が届くまでは範囲外でも札は OK のまま (顔の数だけは毎フレーム見る)', async () => {
    const wrapper = await mountLive()
    await feed(...collect(), frame({ ear: 0.15 }), frame())
    expect(ok(wrapper, '目を閉じる')).toBe(true)
    await feed(frame({ size: 470, score: 0.2, facing: 'facing left' }))
    for (const label of ['顔検出', '信頼度', '顔サイズ', '正面向き', '特徴量']) expect(ok(wrapper, label)).toBe(true)
    expect(guideText(wrapper)).toEqual(['OK そのままで', '距離 OK'])
    // 顔が消えれば顔検出だけ NG (位置の札は保つ)
    await feed({ face: [], gesture: [] })
    expect(ok(wrapper, '顔検出')).toBe(false)
    expect(ok(wrapper, '顔サイズ')).toBe(true)
    wrapper.unmount()
  })
})
