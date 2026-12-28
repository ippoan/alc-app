/** 1 音。`at` = 鳴り始め (秒、いまから)、`length` = 長さ (秒) */
interface Tone { freq: number, at: number, length: number }

function playTones(tones: Tone[]): void {
  try {
    const ctx = new AudioContext()
    void ctx.resume()
    for (const { freq, at, length } of tones) {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.frequency.value = freq
      osc.connect(gain)
      gain.connect(ctx.destination)
      const start = ctx.currentTime + at
      gain.gain.setValueAtTime(0.3, start)
      gain.gain.exponentialRampToValueAtTime(0.001, start + length)
      osc.start(start)
      osc.stop(start + length)
    }
    setTimeout(() => void ctx.close(), 1000)
  }
  catch { /* 音が出せない環境では鳴らさない (画面の表示で知らせる) */ }
}

/**
 * 画面の中だけの短い知らせの音 (2 音)。システム管理者タブに画面共有が届いたときに鳴らす。
 *
 * 音源のファイルを持たず AudioContext で作る。ブラウザが音を止めている (画面にまだ触れていない等) と
 * 鳴らないことがあるが、知らせはバッジでも出すので、鳴らなくても投げない
 */
export function playChime(): void {
  playTones([{ freq: 880, at: 0, length: 0.2 }, { freq: 1320, at: 0.25, length: 0.2 }])
}

/** カードを読めた音。スピーカーのある機体 (alc-app-s3 の `Sound::PunchOk`) と同じ高さ・長さ・間隔 */
export function playCardOk(): void {
  playTones([{ freq: 3000, at: 0, length: 0.06 }, { freq: 3000, at: 0.1, length: 0.06 }])
}

/** 手順の途中で止まってほしいときの警告音 (3 回。アルコールを体温より先に吹いたとき) */
export function playWarning(): void {
  playTones([0, 0.3, 0.6].map(at => ({ freq: 3000, at, length: 0.22 })))
}

/** カードを 2 枚重ねていて読まなかった音。機体の `Sound::PunchNg` と同じ */
export function playCardNg(): void {
  playTones([{ freq: 3000, at: 0, length: 0.4 }])
}
