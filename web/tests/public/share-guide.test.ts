import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// 画面共有のアプリのつなぎ方の図 (public/share-guide/)。SVG 単体で完結させる (外の画像・フォントを読まない)

const dir = resolve(import.meta.dirname!, '../../public/share-guide')

describe('public/share-guide/*.svg', () => {
  it.each(['step1-alc.svg', 'step2-button.svg', 'step3-entire-screen.svg', 'step4-share.svg'])('%s は SVG 単体で完結する', (file) => {
    const svg = readFileSync(resolve(dir, file), 'utf-8')
    expect(svg).toContain('<svg')
    expect(svg).toContain('viewBox="0 0 480 270"')
    expect(svg).toMatch(/<title>[^<]+<\/title>/)
    expect(svg.replace('xmlns="http://www.w3.org/2000/svg"', '')).not.toMatch(/https?:|href=/)
  })
})
