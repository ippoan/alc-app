import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// 音声のスレッドで動く静的ファイル。AudioWorklet の口だけを差し替えて中身を通す
const source = readFileSync(resolve(import.meta.dirname!, '../../public/phone-bridge-worklet.js'), 'utf8')

function create() {
  const sent: Float32Array[] = []
  let Processor!: new () => { port: { onmessage: (e: { data: Float32Array }) => void }, process: (i: Float32Array[][], o: Float32Array[][]) => boolean }
  class Base { port = { onmessage: null, postMessage: (d: Float32Array) => sent.push(d) } }
  new Function('AudioWorkletProcessor', 'registerProcessor', source)(Base, (_: string, c: typeof Processor) => { Processor = c })
  const p = new Processor()
  return {
    sent,
    push: (from: number, n = 160) => p.port.onmessage({ data: Float32Array.from({ length: n }, (_, i) => from + i) }),
    run: (input?: Float32Array) => {
      const out = new Float32Array(128)
      expect(p.process([input ? [input] : []], [[out]])).toBe(true)
      return [...out]
    },
  }
}

describe('public/phone-bridge-worklet.js', () => {
  it('★ 60 ms たまるまで無音、その後は抜けも重なりもなく順に鳴らす', () => {
    const w = create()
    w.push(1)
    w.push(161)
    expect(w.run().every(v => v === 0)).toBe(true)
    w.push(321)
    const got = [...w.run(), ...w.run(), ...w.run()]
    expect(got).toEqual(Array.from({ length: 384 }, (_, i) => i + 1))
  })

  it('★ 足りなくなったら無音にして、もう一度たまるのを待つ', () => {
    const w = create()
    w.push(1, 480)
    for (let i = 0; i < 3; i++) w.run()
    const last = w.run()
    expect(last.slice(0, 96)).toEqual(Array.from({ length: 96 }, (_, i) => 385 + i))
    expect(last.slice(96).every(v => v === 0)).toBe(true)
    w.push(1000)
    expect(w.run().every(v => v === 0)).toBe(true)
  })

  it('★ 200 ms を超えてたまったら古い方から捨てる (読みかけの塊も数が合う)', () => {
    const w = create()
    for (let i = 0; i < 10; i++) w.push(i * 160 + 1)
    expect(w.run()[0]).toBe(1)
    w.push(1601) // 1472 + 160 = 1632 > 1600 → 読みかけの先頭を捨てる
    expect(w.run()[0]).toBe(161)
  })

  it('★ 入力は 160 サンプルごとに送る。つながっていない間も無音を送り続ける', () => {
    const w = create()
    const input = Float32Array.from({ length: 128 }, (_, i) => i + 1)
    w.run(input)
    expect(w.sent).toHaveLength(0)
    w.run(input)
    expect([...w.sent[0]!]).toEqual([...input, ...input.slice(0, 32)])
    for (let i = 0; i < 3; i++) w.run()
    expect(w.sent).toHaveLength(4)
    expect(w.sent[3]!.every(v => v === 0)).toBe(true)
  })
})
