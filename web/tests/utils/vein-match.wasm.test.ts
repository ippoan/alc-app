import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { initSync, chara_verify_shot, enroll_planes, logic_version, shot_plane, shot_shifts, template_charas, VeinLibrary } from '~/vendor/vein-match/vein_match_wasm'

// 同梱した本物の wasm (`public/vein/`) が glue (`app/vendor/vein-match/`) で読めること
// (Refs ippoan/vein-match#20)。glue と本体の組み合わせを取り違えると、ここで初期化が落ちる。
// 版を上げたら期待値を README (`app/vendor/vein-match/README.md`) と一緒に書き換える

const WASM_PATH = resolve(import.meta.dirname, '../../public/vein/vein_match_wasm_bg.wasm')

describe('同梱の vein-match wasm', () => {
  initSync({ module: readFileSync(WASM_PATH) })

  it('logic_version() が 0.1.6', () => {
    expect(logic_version()).toBe('0.1.6')
  })

  it('空の Library で search_user_hex は外れ (-1) か形式エラー (負数) を返し、当たりは返さない', () => {
    const lib = new VeinLibrary(2)
    try {
      const result = lib.search_user_hex('BDBD', 2, undefined)
      expect(result.ret).toBeLessThan(0)
      result.free()
    }
    finally {
      lib.free()
    }
  })

  it('Library の件数は 2..=500 (範囲外は投げる)', () => {
    expect(() => new VeinLibrary(1)).toThrow()
    expect(() => new VeinLibrary(501)).toThrow()
  })

  it('shot_shifts / shot_plane / enroll_planes: 読めなければ undefined', () => {
    expect(shot_shifts(new Uint8Array([1, 2, 3]), new Uint8Array([0xBD, 0xBD]))).toBeUndefined()
    expect(shot_plane(new Uint8Array([1, 2, 3]))).toBeUndefined()
    expect(enroll_planes(new Uint8Array([1, 2, 3]))).toBeUndefined()
  })

  it('template_charas: 読めない記録は undefined (登録の採点が撮った枚を組み直すときの口)', () => {
    expect(template_charas(new Uint8Array([1, 2, 3]))).toBeUndefined()
    expect(template_charas(new Uint8Array([0xDE, 0xED, 0xDE, 0xED, 0]))).toBeUndefined()
  })

  it('chara_verify_shot: 読めない撮影は undefined、読めない登録データは不一致で info 全 0', () => {
    expect(chara_verify_shot(new Uint8Array([1, 2, 3]), new Uint8Array([0xDE, 0xED, 0xDE, 0xED, 0]))).toBeUndefined()
    const result = chara_verify_shot(new Uint8Array([1, 2, 3]), new Uint8Array([0xBD, 0xBD]))!
    expect(result.matched).toBe(false)
    expect([...result.info]).toEqual(new Array(16).fill(0))
    expect([result.score0, result.score1, result.score2]).toEqual([0, 0, 0])
    result.free()
  })
})
