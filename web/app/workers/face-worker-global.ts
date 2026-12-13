// face-detect.worker.ts の先頭で Human より前に import する (順番が要る)。
//
// tfjs (Human に同梱) は global オブジェクトを window → global → process → self の順で探し、
// 最初に見つかったものの atob で base64 を解く。nuxt dev では Vite が Worker の先頭に
// define (process.client / process.env.NODE_ENV 等) を実体化するコードを差し込むため
// `globalThis.process = { client, … }` ができ、tfjs がそれを global と誤認して
// 「Missing built-in atob()」でモデルの読み込みが全部落ちる (Refs #975)。
// build では define が静的に置き換わり process は作られないので本番では起きないが、
// global を self に向けておけば dev・本番とも同じ物 (atob を持つ self) を拾う。
const g = globalThis as typeof globalThis & { global?: typeof globalThis }
g.global ??= globalThis

export {}
