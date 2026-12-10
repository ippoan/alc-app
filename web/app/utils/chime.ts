/**
 * 画面の中だけの短い知らせの音 (2 音)。システム管理者タブに画面共有が届いたときに鳴らす。
 *
 * 音源のファイルを持たず AudioContext で作る。ブラウザが音を止めている (画面にまだ触れていない等) と
 * 鳴らないことがあるが、知らせはバッジでも出すので、鳴らなくても投げない
 */
export function playChime(): void {
  try {
    const ctx = new AudioContext()
    void ctx.resume()
    const tones = [880, 1320]
    tones.forEach((freq, i) => {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.frequency.value = freq
      osc.connect(gain)
      gain.connect(ctx.destination)
      const at = ctx.currentTime + i * 0.25
      gain.gain.setValueAtTime(0.3, at)
      gain.gain.exponentialRampToValueAtTime(0.001, at + 0.2)
      osc.start(at)
      osc.stop(at + 0.2)
    })
    setTimeout(() => void ctx.close(), 1000)
  }
  catch { /* 音が出せない環境では鳴らさない (バッジで知らせる) */ }
}
