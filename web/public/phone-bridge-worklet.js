// 携帯の橋渡し (composables/usePhoneBridgeAudio.ts) の音声の出し入れ。8 kHz の AudioContext で動かす。
//
//   port.postMessage(Float32Array) で受けた携帯の音 → 出力 (WebRTC へ)
//   入力 (WebRTC で届いたこちらの声) → 160 サンプル (20 ms) ごとに port へ

const CHUNK = 160
// 届く間隔の揺れを吸うため、これだけたまってから鳴らし始める (60 ms)
const START = 480
// 遅れがたまらないよう、これを超えたら古い方から捨てる (200 ms)
const MAX = 1600

class PhoneBridgeProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.queue = []
    this.offset = 0
    this.size = 0
    this.playing = false
    this.chunk = new Float32Array(CHUNK)
    this.filled = 0
    this.port.onmessage = (e) => {
      this.queue.push(e.data)
      this.size += e.data.length
      while (this.size > MAX) {
        this.size -= this.queue.shift().length - this.offset
        this.offset = 0
      }
    }
  }

  process(inputs, outputs) {
    const out = outputs[0][0]
    if (!this.playing && this.size >= START) this.playing = true
    for (let i = 0; this.playing && i < out.length; i++) {
      if (this.size === 0) {
        this.playing = false
        break
      }
      out[i] = this.queue[0][this.offset++]
      this.size -= 1
      if (this.offset === this.queue[0].length) {
        this.queue.shift()
        this.offset = 0
      }
    }

    // 入力がつながっていない間も無音を送り続ける (ESP32 は 20 ms ごとに届く前提)
    const input = inputs[0][0]
    for (let i = 0; i < out.length; i++) {
      this.chunk[this.filled++] = input ? input[i] : 0
      if (this.filled === CHUNK) {
        this.port.postMessage(this.chunk.slice())
        this.filled = 0
      }
    }
    return true
  }
}

registerProcessor('phone-bridge', PhoneBridgeProcessor)
