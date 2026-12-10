import type { Ref } from 'vue'
import { uploadCallRecording, type CallRecordingSide, type RequestTokenScope } from '~/utils/api'

/** 1 区切りの長さ。区切りごとに録画を止めて上げ、MediaRecorder を作り直す (各ファイルが単独で再生できるように) */
export const CALL_RECORDING_SEGMENT_MS = 60_000
/** 上げるのに失敗したとき、やり直すまでの待ち (やり直しは 1 回だけ) */
export const CALL_RECORDING_RETRY_MS = 5_000
/** 音量を測り直す間隔。requestAnimationFrame は背景タブで止まるので setInterval で回す */
export const CALL_LEVEL_INTERVAL_MS = 250
/** 音量をログに 1 行出す間隔 */
export const CALL_LEVEL_LOG_MS = 5_000
/** 無音はこの値に丸める */
export const CALL_LEVEL_FLOOR_DB = -100

/** 自分のマイクと相手から届いた音の音量 (dB の整数。その音が無ければ null) */
export interface CallAudioLevels {
  mic: number | null
  remote: number | null
}

/** 時間領域の波形 (-1〜1) の RMS を dB の整数に。無音は {@link CALL_LEVEL_FLOOR_DB} に丸める */
export function rmsToDb(samples: Float32Array): number {
  let sum = 0
  for (const v of samples) sum += v * v
  const rms = Math.sqrt(sum / samples.length)
  return Math.max(CALL_LEVEL_FLOOR_DB, Math.round(20 * Math.log10(rms)))
}

export interface CallRecordingStartOptions {
  /** 点呼の記録の id (IT点呼でも部屋の id ではなく記録の id) */
  sessionId: string
  side: CallRecordingSide
  /** 自分のマイク。無ければ相手の声だけを録る */
  localAudio: MediaStream | null
  /** 相手から届いたストリーム (`useWebRtc` の `remoteStream`)。差し替わったらその場で区切る */
  remoteStream: Readonly<Ref<MediaStream | null>>
  scope: RequestTokenScope
}

/**
 * 遠隔点呼・IT点呼の通話を録り、60 秒ごとに区切って上げる (Refs ippoan/alc-app#870)。
 * 録るのは「相手から届いた映像 + 相手の声と自分の声を混ぜた音声」。運転者側の録画で運行管理者の顔と声が、
 * 運行管理者側の録画で運転者の顔と声が、実際に届いたかを後から確かめられる。
 *
 * - 相手のストリームが差し替わったらその場で区切る。`useWebRtc` は streams が空のとき届いたトラックを束ねた
 *   **新しい MediaStream** に差し替える (再接続でも差し替わる)。録画中の stream にトラックが足されると
 *   MediaRecorder が止まるので、録るのは区切りごとに組んだ自前の MediaStream にする
 * - 録画・上げるのに失敗しても通話は止めない (`console.warn('[call-rec] …')` で捨てる)
 */
export function useCallRecording() {
  const recorder = useVideoRecorder()

  /** 録っている通話。止めたら null */
  let run: {
    opts: CallRecordingStartOptions
    ctx: AudioContext
    dest: MediaStreamAudioDestinationNode
    hasLocal: boolean
    remoteSource: MediaStreamAudioSourceNode | null
    micAnalyser: AnalyserNode | null
    remoteAnalyser: AnalyserNode | null
    meter: ReturnType<typeof setInterval> | undefined
    seq: number
    recording: boolean
    timer: ReturnType<typeof setTimeout> | undefined
    stopWatch: () => void
    uploads: Promise<void>[]
  } | null = null
  /**
   * 次に使う seq (点呼の記録と側ごと)。同じ点呼を録り直す (IT点呼の繋ぎ直し・運行管理者が同じ部屋に入り直す) ときは
   * 0 に戻さず続きから振る (前の区切りを上書きしないように)
   */
  const nextSeq = new Map<string, number>()
  /** 区切り・差し替え・停止を 1 本の列で順に処理する (録画の止めと始めが重ならないように) */
  let chain: Promise<void> = Promise.resolve()
  /**
   * 通話中の音量 (250ms ごと)。録っていないときは null。録画の音声は 2 人の声を 1 本に混ぜているので、
   * 「相手の声が届いたか」はこちらで別々に測る (Refs ippoan/alc-app#870)
   */
  const levels = shallowRef<CallAudioLevels | null>(null)

  function analyse(ctx: AudioContext, source: MediaStreamAudioSourceNode): AnalyserNode {
    const analyser = ctx.createAnalyser()
    analyser.fftSize = 2048
    source.connect(analyser)
    return analyser
  }

  function measure(analyser: AnalyserNode | null): number | null {
    if (!analyser) return null
    const buf = new Float32Array(analyser.fftSize)
    analyser.getFloatTimeDomainData(buf)
    return rmsToDb(buf)
  }

  /** 250ms ごとに測り、5 秒ごとに `[call-rec] level` を 1 行出す (remoteMax5s は直近 5 秒の相手の音の最大) */
  function startMeter(r: NonNullable<typeof run>) {
    const ticksPerLog = CALL_LEVEL_LOG_MS / CALL_LEVEL_INTERVAL_MS
    let ticks = 0
    let remoteMax: number | null = null
    const show = (v: number | null) => (v === null ? 'none' : String(v))
    r.meter = setInterval(() => {
      const now: CallAudioLevels = { mic: measure(r.micAnalyser), remote: measure(r.remoteAnalyser) }
      levels.value = now
      if (now.remote !== null) remoteMax = Math.max(remoteMax ?? CALL_LEVEL_FLOOR_DB, now.remote)
      if (++ticks < ticksPerLog) return
      console.log(`[call-rec] level side=${r.opts.side} mic=${show(now.mic)} remote=${show(now.remote)} remoteMax5s=${show(remoteMax)}`)
      ticks = 0
      remoteMax = null
    }, CALL_LEVEL_INTERVAL_MS)
  }

  async function upload(r: NonNullable<typeof run>, seq: number, blob: Blob): Promise<void> {
    const { sessionId, side, scope } = r.opts
    try {
      await uploadCallRecording(sessionId, side, seq, blob, scope)
      return
    }
    catch {
      await new Promise(resolve => setTimeout(resolve, CALL_RECORDING_RETRY_MS))
    }
    try {
      await uploadCallRecording(sessionId, side, seq, blob, scope)
    }
    catch (e) {
      console.warn(`[call-rec] 録画を上げられませんでした (${side} seq=${seq})`, e)
    }
  }

  function attachRemote(r: NonNullable<typeof run>, stream: MediaStream | null) {
    r.remoteSource?.disconnect()
    r.remoteSource = null
    r.remoteAnalyser = null
    if (stream && stream.getAudioTracks().length > 0) {
      r.remoteSource = r.ctx.createMediaStreamSource(stream)
      r.remoteSource.connect(r.dest)
      r.remoteAnalyser = analyse(r.ctx, r.remoteSource)
    }
  }

  function beginSegment(r: NonNullable<typeof run>) {
    const tracks: MediaStreamTrack[] = []
    const video = r.opts.remoteStream.value?.getVideoTracks()[0]
    if (video) tracks.push(video)
    if (r.hasLocal || r.remoteSource) tracks.push(...r.dest.stream.getAudioTracks())
    // 映像も音声も無い区切りは録らない (次の区切り・差し替えで録り始める)
    r.recording = tracks.length > 0
    if (r.recording) recorder.startRecording(new MediaStream(tracks))
    r.timer = setTimeout(() => enqueue(r, () => split(r)), CALL_RECORDING_SEGMENT_MS)
  }

  async function endSegment(r: NonNullable<typeof run>) {
    clearTimeout(r.timer)
    if (!r.recording) return
    r.recording = false
    const blob = await recorder.stopRecording()
    if (blob && blob.size > 0) {
      const seq = r.seq++
      nextSeq.set(seqKey(r.opts), r.seq)
      r.uploads.push(upload(r, seq, blob))
    }
  }

  async function split(r: NonNullable<typeof run>, next?: () => void) {
    await endSegment(r)
    next?.()
    beginSegment(r)
  }

  /** 止めた後に積まれた区切り・差し替えは捨てる */
  function enqueue(r: NonNullable<typeof run>, task: () => Promise<void>) {
    chain = chain.then(() => (run === r ? task() : undefined))
  }

  function seqKey(opts: CallRecordingStartOptions): string {
    return `${opts.sessionId}:${opts.side}`
  }

  function start(opts: CallRecordingStartOptions): void {
    if (run) void stop()
    try {
      const ctx = new AudioContext()
      void ctx.resume().catch(() => {})
      const dest = ctx.createMediaStreamDestination()
      const hasLocal = !!opts.localAudio && opts.localAudio.getAudioTracks().length > 0
      let micAnalyser: AnalyserNode | null = null
      if (hasLocal) {
        const local = ctx.createMediaStreamSource(opts.localAudio!)
        local.connect(dest)
        micAnalyser = analyse(ctx, local)
      }
      const r: NonNullable<typeof run> = {
        opts, ctx, dest, hasLocal, remoteSource: null, micAnalyser, remoteAnalyser: null, meter: undefined, seq: nextSeq.get(seqKey(opts)) ?? 0, recording: false, timer: undefined, uploads: [],
        stopWatch: watch(opts.remoteStream, (stream) => {
          enqueue(r, () => split(r, () => attachRemote(r, stream)))
        }),
      }
      run = r
      attachRemote(r, opts.remoteStream.value)
      startMeter(r)
      enqueue(r, async () => beginSegment(r))
    }
    catch (e) {
      console.warn('[call-rec] 録画を始められませんでした', e)
    }
  }

  /** 最後の区切りを上げてから AudioContext を閉じる */
  function stop(): Promise<void> {
    const r = run
    if (!r) return chain
    run = null
    r.stopWatch()
    clearTimeout(r.timer)
    clearInterval(r.meter)
    levels.value = null
    chain = chain.then(async () => {
      await endSegment(r)
      await Promise.all(r.uploads)
      await r.ctx.close().catch(() => {})
    })
    return chain
  }

  onUnmounted(() => {
    void stop()
  })

  return { start, stop, levels: readonly(levels) as Readonly<Ref<CallAudioLevels | null>> }
}
